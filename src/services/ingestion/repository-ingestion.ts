import { createHash, randomUUID } from "node:crypto";

import {
  getRepositoryRevision,
  getRepositoryTree,
  GitHubRateLimitError,
} from "@/services/repository/github";
import { fetchSourceFile, SourceFetchError } from "@/services/repository/source-fetcher";
import { isProcessableFile } from "@/services/repository/file-filter";
import { detectLanguage } from "@/services/parser/language-detector";
import { SourceParseError, processRepositorySourceFileWithStructure } from "./file-processor";
import {
  buildAndPersistRepositoryGraphEdges,
  deleteRepositoryGraphGeneration,
  upsertFileStructuralNodes,
} from "@/services/graph/graph-store";
import { TreeSitterRuntimeError } from "@/services/parser/tree-sitter";
import {
  findInvalidRepositoryPointIds,
  deleteRepositoryGeneration,
  upsertCodeChunkBatch,
} from "@/services/vector/batch-indexer";
import { generateEmbeddings } from "@/services/vector/embedding";
import { embedAndIndexBatch } from "@/services/ingestion/embed-index-batch";
import { ensureCodeCollection } from "@/services/vector/collection";
import { getActiveRepositoryGeneration } from "@/services/repository/active-generation";
import type { IngestionResult } from "@/types/ingestion";
import {
  claimIngestionJob,
  claimNextIngestionFile,
  completeIngestionFile,
  createIngestionJob,
  failIngestionFile,
  failIngestionJob,
  activateIngestionGeneration,
  getIngestionCheckpoints,
  getIngestionJob,
  getLatestIngestionJob,
  getIngestionCheckpointSummary,
  getPendingGenerationCleanups,
  completeGenerationCleanup,
  failGenerationCleanup,
  getOpenIngestionJob,
  renewIngestionJobLease,
  resetIngestionFileCheckpoint,
} from "./checkpoint-store";
import type {
  IngestionFailureStage,
  IngestionFileCheckpoint,
  IngestionJob,
} from "./checkpoint-store";

interface Repository {
  id: string;
  name: string;
  owner: string;
  default_branch: string;
}

interface RepositoryFile {
  path: string;
  sha: string;
  type: string;
}

const INGESTION_CONCURRENCY = 5;
const INDEX_BATCH_SIZE = 32;
const LEASE_HEARTBEAT_MS = 45_000;

export class ActiveIngestionJobError extends Error {
  constructor(readonly activeJobId?: string) {
    super("An ingestion job is already active for this repository");
    this.name = "ActiveIngestionJobError";
  }
}

export async function startRepositoryIngestion(
  repository: Repository
): Promise<IngestionResult> {
  await runPendingGenerationCleanups(repository.id);
  const openJob = await getOpenIngestionJob(repository.id);
  if (openJob) {
    throw new ActiveIngestionJobError(openJob.id);
  }

  const revision = await getRepositoryRevision(
    repository.owner,
    repository.name,
    repository.default_branch
  );
  const tree = await getRepositoryTree(
    repository.owner,
    repository.name,
    revision.treeSha
  );

  if (tree.truncated) {
    throw new Error(
      "GitHub returned an incomplete repository tree; no ingestion job was created."
    );
  }

  const allFiles = (tree.tree as RepositoryFile[]).filter(
    (item) => item.type === "blob"
  );
  const eligibleFiles = allFiles.filter(
    (file) => isProcessableFile(file.path) && detectLanguage(file.path) !== null
  );
  const manifest = eligibleFiles.map((file) => {
    if (!file.sha) {
      throw new Error(`GitHub tree entry is missing a blob SHA: ${file.path}`);
    }
    return { file_path: file.path, blob_sha: file.sha };
  });

  let jobId: string;
  try {
    const generationId = randomUUID();
    jobId = await createIngestionJob(
      repository.id,
      revision.commitSha,
      generationId,
      allFiles.length,
      manifest
    );
  } catch (error) {
    const competingJob = await getOpenIngestionJob(repository.id).catch(() => null);
    if (competingJob) {
      throw new ActiveIngestionJobError(competingJob.id);
    }
    throw error;
  }

  return runIngestionJob(repository, jobId);
}

export async function resumeRepositoryIngestion(
  repository: Repository,
  jobId: string
): Promise<IngestionResult> {
  const job = await getIngestionJob(jobId, repository.id);
  await runPendingGenerationCleanups(repository.id);

  if (job.status === "completed") {
    return toResult(job, [], await getIngestionCheckpoints(job.id));
  }

  return runIngestionJob(repository, jobId);
}

export async function getRepositoryIngestionStatus(
  repositoryId: string,
  jobId?: string
): Promise<{
  job: IngestionJob | null;
  attemptedFiles: number;
  failures: IngestionResult["failures"];
}> {
  const job = jobId
    ? await getIngestionJob(jobId, repositoryId)
    : (await getOpenIngestionJob(repositoryId)) ??
      (await getLatestIngestionJob(repositoryId));
  if (!job) return { job: null, attemptedFiles: 0, failures: [] };

  const summary = await getIngestionCheckpointSummary(job.id);
  return {
    job,
    attemptedFiles: summary.attemptedFiles,
    failures: summary.failures,
  };
}

async function runIngestionJob(
  repository: Repository,
  jobId: string
): Promise<IngestionResult> {
  const leaseToken = randomUUID();
  let claimed: boolean;
  try {
    claimed = await claimIngestionJob(jobId, leaseToken);
  } catch (error) {
    const competingJob = await getOpenIngestionJob(repository.id).catch(() => null);
    if (competingJob && competingJob.id !== jobId) {
      throw new ActiveIngestionJobError(competingJob.id);
    }
    throw error;
  }
  if (!claimed) throw new ActiveIngestionJobError(jobId);

  let leaseLost = false;
  let renewing = false;
  const heartbeat = setInterval(() => {
    if (renewing || leaseLost) return;
    renewing = true;
    void renewIngestionJobLease(jobId, leaseToken)
      .then((renewed) => {
        if (!renewed) leaseLost = true;
      })
      .catch((error: unknown) => {
        leaseLost = true;
        console.error("Ingestion lease renewal failed", { jobId, error });
      })
      .finally(() => {
        renewing = false;
      });
  }, LEASE_HEARTBEAT_MS);
  heartbeat.unref?.();

  try {
    const generationId = (await getIngestionJob(jobId)).generation_id;
    await ensureCodeCollection();
    await resetInvalidCompletedFiles(repository.id, jobId, leaseToken, generationId);
    await processPendingFiles(repository, jobId, leaseToken, generationId, () => leaseLost);

    if (leaseLost) throw new Error("Ingestion job lease was lost");

    let checkpoints = await getIngestionCheckpoints(jobId);
    const failed = checkpoints.filter((checkpoint) => checkpoint.status === "failed");
    if (failed.length > 0) {
      const message = `${failed.length} file(s) failed; resume this job to retry them.`;
      await failIngestionJob(jobId, leaseToken, message);
      const job = await getIngestionJob(jobId);
      return toResult(job, failed, checkpoints);
    }

    for (let pass = 0; pass < 2; pass++) {
      checkpoints = await getIngestionCheckpoints(jobId);
      const invalidIds = await findInvalidRepositoryPointIds(
        repository.id,
        checkpoints.flatMap((checkpoint) => getCheckpointPointEntries(checkpoint, generationId))
      );
      const invalid = checkpoints.filter((checkpoint) =>
        checkpoint.status !== "completed" ||
        !checkpoint.file_hash ||
        checkpoint.extracted_chunks !== checkpoint.indexed_chunks ||
        getCheckpointPointIds(checkpoint).length !== checkpoint.indexed_chunks ||
        getCheckpointPointIds(checkpoint).some((id) => invalidIds.has(id))
      );

      if (invalid.length === 0) break;
      for (const checkpoint of invalid) {
        if (checkpoint.status === "completed") {
          await resetIngestionFileCheckpoint(jobId, checkpoint.id, leaseToken);
        }
      }
      await processPendingFiles(repository, jobId, leaseToken, generationId, () => leaseLost);
    }

    if (leaseLost) throw new Error("Ingestion job lease was lost");

    checkpoints = await getIngestionCheckpoints(jobId);
    const totalExtracted = checkpoints.reduce(
      (sum, checkpoint) => sum + checkpoint.extracted_chunks,
      0
    );
    const totalIndexed = checkpoints.reduce(
      (sum, checkpoint) => sum + checkpoint.indexed_chunks,
      0
    );
    const expectedPointIds = checkpoints.flatMap(getCheckpointPointIds);
    if (
      checkpoints.length !== (await getIngestionJob(jobId)).total_files ||
      checkpoints.some((checkpoint) => checkpoint.status !== "completed") ||
      totalExtracted !== totalIndexed ||
      expectedPointIds.length !== totalIndexed ||
      (await findInvalidRepositoryPointIds(
        repository.id,
        checkpoints.flatMap((checkpoint) => getCheckpointPointEntries(checkpoint, generationId))
      )).size > 0
    ) {
      throw new Error("Ingestion finalization checks did not pass");
    }

    await buildAndPersistRepositoryGraphEdges(repository.id, generationId);

    const finished = await activateIngestionGeneration(jobId, leaseToken);
    if (!finished) {
      throw new Error("Ingestion generation could not be activated under its lease");
    }

    await runPendingGenerationCleanups(repository.id);

    const job = await getIngestionJob(jobId);
    return toResult(job, [], checkpoints);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown ingestion error";
    const failed = await failIngestionJob(jobId, leaseToken, message).catch(
      (dbError: unknown) => {
        console.error("Failed to persist ingestion job failure", { jobId, dbError });
        return false;
      }
    );
    if (failed) {
      const job = await getIngestionJob(jobId);
      const checkpoints = await getIngestionCheckpoints(jobId);
      return toResult(
        job,
        checkpoints.filter((checkpoint) => checkpoint.status === "failed"),
        checkpoints
      );
    }
    throw error;
  } finally {
    clearInterval(heartbeat);
  }
}

async function processPendingFiles(
  repository: Repository,
  jobId: string,
  leaseToken: string,
  generationId: string,
  isLeaseLost: () => boolean
): Promise<void> {
  let fatalError: unknown;
  const workers = Array.from({ length: INGESTION_CONCURRENCY }, async () => {
    while (!fatalError && !isLeaseLost()) {
      try {
        const checkpoint = await claimNextIngestionFile(jobId, leaseToken);
        if (!checkpoint) return;
        await processCheckpoint(repository, checkpoint, leaseToken, generationId, isLeaseLost);
      } catch (error) {
        fatalError ??= error;
        return;
      }
    }
  });

  await Promise.all(workers);
  if (fatalError) throw fatalError;
  if (isLeaseLost()) throw new Error("Ingestion job lease was lost while processing files");
}

async function processCheckpoint(
  repository: Repository,
  checkpoint: IngestionFileCheckpoint,
  leaseToken: string,
  generationId: string,
  isLeaseLost: () => boolean
): Promise<void> {
  let stage: IngestionFailureStage = "fetch";
  let fileHash: string | null = null;
  let extractedChunks = 0;
  const indexedPointIds: string[] = [];
  try {
    if (isLeaseLost()) throw new Error("Ingestion lease was lost before processing the file");
    const sourceCode = await fetchSourceFile(
      repository.owner,
      repository.name,
      checkpoint.blob_sha,
      checkpoint.file_path
    );
    fileHash = createHash("sha256").update(sourceCode).digest("hex");

    stage = "parser";
    const { chunks, structure } = await processRepositorySourceFileWithStructure(
      sourceCode,
      { path: checkpoint.file_path, sha: checkpoint.blob_sha },
      { repositoryId: repository.id, generationId, owner: repository.owner, repo: repository.name }
    );
    extractedChunks = chunks.length;

    for (let i = 0; i < chunks.length; i += INDEX_BATCH_SIZE) {
      if (isLeaseLost()) throw new Error("Ingestion lease was lost before indexing a file batch");
      const batch = chunks.slice(i, i + INDEX_BATCH_SIZE);
      stage = "embedding";
      await embedAndIndexBatch(
        batch,
        isLeaseLost,
        async (contents) => generateEmbeddings(contents),
        (items) => items.map((chunk) => chunk.content),
        (items, embeddings, beforeRegister) => {
          stage = "indexing";
          return upsertCodeChunkBatch(items, embeddings, { beforeRegister });
        }
      );
      indexedPointIds.push(...batch.map((chunk) => chunk.id));
    }

    if (isLeaseLost()) throw new Error("Ingestion lease was lost before persisting file structure");
    stage = "processing";
    await upsertFileStructuralNodes(repository.id, generationId, structure);
    const saved = await completeIngestionFile({
      jobId: checkpoint.job_id,
      checkpointId: checkpoint.id,
      leaseToken,
      fileHash,
      pointIds: chunks.map((chunk) => chunk.id),
    });
    if (!saved) throw new Error("File checkpoint could not be completed under the active lease");
  } catch (error) {
    const failureStage = getFailureStage(error, stage);
    const message = error instanceof Error ? error.message : "Unknown file ingestion error";
    const saved = await failIngestionFile({
      jobId: checkpoint.job_id,
      checkpointId: checkpoint.id,
      leaseToken,
      stage: failureStage,
      message,
      fileHash,
      extractedChunks,
      indexedPointIds,
    });
    if (!saved) throw new Error("File failure could not be recorded under the active lease", { cause: error });

    console.error("Repository file ingestion failed", {
      jobId: checkpoint.job_id,
      filePath: checkpoint.file_path,
      stage: failureStage,
      attempts: checkpoint.attempts,
      error,
    });

    if (
      error instanceof GitHubRateLimitError ||
      error instanceof TreeSitterRuntimeError ||
      failureStage === "embedding" ||
      failureStage === "indexing"
    ) {
      throw error;
    }
  }
}

async function resetInvalidCompletedFiles(
  repositoryId: string,
  jobId: string,
  leaseToken: string,
  generationId: string
): Promise<void> {
  const checkpoints = await getIngestionCheckpoints(jobId);
  const completed = checkpoints.filter((checkpoint) => checkpoint.status === "completed");
  const invalidIds = await findInvalidRepositoryPointIds(
    repositoryId,
    completed.flatMap((checkpoint) => getCheckpointPointEntries(checkpoint, generationId))
  );

  for (const checkpoint of completed) {
    const ids = getCheckpointPointIds(checkpoint);
    const valid =
      typeof checkpoint.file_hash === "string" &&
      checkpoint.file_hash.length > 0 &&
      checkpoint.extracted_chunks === checkpoint.indexed_chunks &&
      ids.length === checkpoint.indexed_chunks &&
      ids.every((id) => !invalidIds.has(id));

    if (!valid) {
      await resetIngestionFileCheckpoint(jobId, checkpoint.id, leaseToken);
    }
  }
}

function getCheckpointPointIds(checkpoint: IngestionFileCheckpoint): string[] {
  if (!Array.isArray(checkpoint.indexed_point_ids)) return [];
  return checkpoint.indexed_point_ids.filter(
    (pointId): pointId is string => typeof pointId === "string"
  );
}

function getCheckpointPointEntries(
  checkpoint: IngestionFileCheckpoint,
  generationId: string
): { id: string; filePath: string; generationId: string }[] {
  return getCheckpointPointIds(checkpoint).map((id) => ({
    id,
    filePath: checkpoint.file_path,
    generationId,
  }));
}

async function runPendingGenerationCleanups(repositoryId: string): Promise<void> {
  let cleanups: Awaited<ReturnType<typeof getPendingGenerationCleanups>>;
  try {
    cleanups = await getPendingGenerationCleanups(repositoryId);
  } catch (error) {
    console.error("Failed to read retired generation cleanup tasks", { repositoryId, error });
    return;
  }
  let activeGenerationId: string | null;
  try {
    activeGenerationId = await getActiveRepositoryGeneration(repositoryId);
  } catch (error) {
    console.error("Failed to check active generation before cleanup", { repositoryId, error });
    return;
  }
  for (const cleanup of cleanups) {
    if (cleanup.generation_id === activeGenerationId) {
      console.error("Skipped cleanup task targeting the active Qdrant generation", {
        cleanupId: cleanup.id,
        repositoryId,
      });
      continue;
    }
    try {
      await deleteRepositoryGeneration(repositoryId, cleanup.generation_id);
      await deleteRepositoryGraphGeneration(
        repositoryId,
        cleanup.generation_id,
        activeGenerationId
      );
      await completeGenerationCleanup(cleanup.id);
    } catch (error) {
      console.error("Retired Qdrant generation cleanup failed", {
        cleanupId: cleanup.id,
        repositoryId,
        error,
      });
      await failGenerationCleanup(
        cleanup.id,
        error instanceof Error ? error.message : "Unknown Qdrant cleanup error"
      ).catch((persistError: unknown) => {
        console.error("Failed to persist generation cleanup error", { cleanupId: cleanup.id, persistError });
      });
    }
  }
}

function getFailureStage(
  error: unknown,
  currentStage?: IngestionFailureStage
): IngestionFailureStage {
  if (error instanceof GitHubRateLimitError || error instanceof SourceFetchError) {
    return "fetch";
  }
  if (error instanceof SourceParseError || error instanceof TreeSitterRuntimeError) {
    return "parser";
  }
  return currentStage ?? "processing";
}

function toResult(
  job: IngestionJob,
  failedCheckpoints: IngestionFileCheckpoint[],
  checkpoints: IngestionFileCheckpoint[] = []
): IngestionResult {
  const failures = failedCheckpoints.map((checkpoint) => ({
    filePath: checkpoint.file_path,
    stage: checkpoint.error_stage ?? "processing" as const,
    error: checkpoint.error_message ?? "File processing failed",
  }));
  const fetchFailures = failures.filter((failure) => failure.stage === "fetch").length;
  const parserFailures = failures.filter((failure) => failure.stage === "parser").length;
  const processingFailures = failures.filter(
    (failure) => failure.stage === "processing" || failure.stage === "embedding" || failure.stage === "indexing"
  ).length;

  return {
    jobId: job.id,
    repositoryId: job.repository_id,
    commitSha: job.commit_sha,
    generationId: job.generation_id,
    status: job.status,
    lastError: job.last_error,
    discoveredFiles: job.discovered_files,
    eligibleFiles: job.total_files,
    totalFiles: job.discovered_files,
    processableFiles: job.total_files,
    attemptedFiles: checkpoints.length > 0
      ? checkpoints.reduce((sum, checkpoint) => sum + checkpoint.attempts, 0)
      : job.completed_files + job.failed_files,
    processedFiles: job.completed_files,
    failedFiles: job.failed_files,
    extractedChunks: job.extracted_chunks,
    indexedChunks: job.indexed_chunks,
    totalChunks: job.extracted_chunks,
    fetchFailures,
    parserFailures,
    processingFailures,
    failures,
  };
}
