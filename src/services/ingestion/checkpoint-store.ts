import { getSupabaseAdmin } from "@/lib/supabase/admin";

export type IngestionJobStatus =
  | "pending"
  | "processing"
  | "paused"
  | "failed"
  | "completed";

export type IngestionFailureStage =
  | "fetch"
  | "parser"
  | "processing"
  | "embedding"
  | "indexing";

export interface IngestionJob {
  id: string;
  repository_id: string;
  generation_id: string;
  status: IngestionJobStatus;
  commit_sha: string;
  discovered_files: number;
  total_files: number;
  completed_files: number;
  failed_files: number;
  extracted_chunks: number;
  indexed_chunks: number;
  last_error: string | null;
  started_at: string | null;
  updated_at: string;
  completed_at: string | null;
  lease_token?: string | null;
  lease_expires_at?: string | null;
}

export interface IngestionFileCheckpoint {
  id: string;
  job_id: string;
  file_path: string;
  blob_sha: string;
  file_hash: string | null;
  status: "pending" | "processing" | "completed" | "failed";
  extracted_chunks: number;
  indexed_chunks: number;
  indexed_point_ids: unknown;
  error_stage: IngestionFailureStage | null;
  error_message: string | null;
  attempts: number;
  updated_at: string;
  completed_at: string | null;
}

export class IngestionJobNotFoundError extends Error {
  constructor() {
    super("The requested ingestion job was not found for this repository");
    this.name = "IngestionJobNotFoundError";
  }
}

async function callRpc<T>(
  name: string,
  args: Record<string, unknown>
): Promise<T> {
  const { data, error } = await getSupabaseAdmin().rpc(name, args as never);
  if (error) {
    throw new Error(`Ingestion database operation ${name} failed`, {
      cause: error,
    });
  }
  return data as T;
}

export async function createIngestionJob(
  repositoryId: string,
  commitSha: string,
  generationId: string,
  discoveredFiles: number,
  files: { file_path: string; blob_sha: string }[]
): Promise<string> {
  return callRpc<string>("create_ingestion_job", {
    p_repository_id: repositoryId,
    p_commit_sha: commitSha,
    p_generation_id: generationId,
    p_discovered_files: discoveredFiles,
    p_files: files,
  });
}

export async function getIngestionJob(
  jobId: string,
  repositoryId?: string
): Promise<IngestionJob> {
  let query = getSupabaseAdmin().from("ingestion_jobs").select("*").eq("id", jobId);
  if (repositoryId) query = query.eq("repository_id", repositoryId);
  const { data, error } = await query.single();
  if (error?.code === "PGRST116") {
    throw new IngestionJobNotFoundError();
  }
  if (error) {
    throw new Error("Failed to read ingestion job", { cause: error });
  }
  if (!data) throw new IngestionJobNotFoundError();
  return data as IngestionJob;
}

export async function getLatestIngestionJob(
  repositoryId: string
): Promise<IngestionJob | null> {
  const { data, error } = await getSupabaseAdmin()
    .from("ingestion_jobs")
    .select("*")
    .eq("repository_id", repositoryId)
    .order("updated_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) {
    throw new Error("Failed to read repository ingestion status", {
      cause: error,
    });
  }
  return data as IngestionJob | null;
}

export async function getOpenIngestionJob(
  repositoryId: string
): Promise<IngestionJob | null> {
  const { data, error } = await getSupabaseAdmin()
    .from("ingestion_jobs")
    .select("*")
    .eq("repository_id", repositoryId)
    .in("status", ["pending", "processing", "paused"])
    .order("updated_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) {
    throw new Error("Failed to check for an active ingestion job", {
      cause: error,
    });
  }
  return data as IngestionJob | null;
}

export async function getIngestionCheckpoints(
  jobId: string
): Promise<IngestionFileCheckpoint[]> {
  const { data, error } = await getSupabaseAdmin()
    .from("ingestion_file_checkpoints")
    .select("*")
    .eq("job_id", jobId)
    .order("file_path", { ascending: true });
  if (error) {
    throw new Error("Failed to read ingestion file checkpoints", {
      cause: error,
    });
  }
  return (data ?? []) as IngestionFileCheckpoint[];
}

export async function getIngestionCheckpointSummary(jobId: string): Promise<{
  attemptedFiles: number;
  failures: { filePath: string; stage: IngestionFailureStage; error: string }[];
}> {
  const { data, error } = await getSupabaseAdmin()
    .from("ingestion_file_checkpoints")
    .select("attempts,status,file_path,error_stage,error_message")
    .eq("job_id", jobId);
  if (error) {
    throw new Error("Failed to read ingestion checkpoint summary", { cause: error });
  }
  const rows = (data ?? []) as unknown as {
    attempts: number;
    status: string;
    file_path: string;
    error_stage: IngestionFailureStage | null;
    error_message: string | null;
  }[];
  return {
    attemptedFiles: rows.reduce((sum, row) => sum + row.attempts, 0),
    failures: rows
      .filter((row) => row.status === "failed")
      .map((row) => ({
        filePath: row.file_path,
        stage: row.error_stage ?? "processing",
        error: row.error_message ?? "File processing failed",
      })),
  };
}

export async function claimIngestionJob(
  jobId: string,
  leaseToken: string
): Promise<boolean> {
  return callRpc<boolean>("claim_ingestion_job", {
    p_job_id: jobId,
    p_lease_token: leaseToken,
    p_lease_seconds: 180,
  });
}

export async function renewIngestionJobLease(
  jobId: string,
  leaseToken: string
): Promise<boolean> {
  return callRpc<boolean>("renew_ingestion_job_lease", {
    p_job_id: jobId,
    p_lease_token: leaseToken,
    p_lease_seconds: 180,
  });
}

export async function claimNextIngestionFile(
  jobId: string,
  leaseToken: string
): Promise<IngestionFileCheckpoint | null> {
  const result = await callRpc<IngestionFileCheckpoint[]>(
    "claim_next_ingestion_file",
    { p_job_id: jobId, p_lease_token: leaseToken }
  );
  return result[0] ?? null;
}

export async function completeIngestionFile(input: {
  jobId: string;
  checkpointId: string;
  leaseToken: string;
  fileHash: string;
  pointIds: string[];
}): Promise<boolean> {
  return callRpc<boolean>("complete_ingestion_file", {
    p_job_id: input.jobId,
    p_checkpoint_id: input.checkpointId,
    p_lease_token: input.leaseToken,
    p_file_hash: input.fileHash,
    p_extracted_chunks: input.pointIds.length,
    p_indexed_chunks: input.pointIds.length,
    p_indexed_point_ids: input.pointIds,
  });
}

export async function failIngestionFile(input: {
  jobId: string;
  checkpointId: string;
  leaseToken: string;
  stage: IngestionFailureStage;
  message: string;
  fileHash: string | null;
  extractedChunks: number;
  indexedPointIds: string[];
}): Promise<boolean> {
  return callRpc<boolean>("fail_ingestion_file", {
    p_job_id: input.jobId,
    p_checkpoint_id: input.checkpointId,
    p_lease_token: input.leaseToken,
    p_error_stage: input.stage,
    p_error_message: input.message,
    p_file_hash: input.fileHash,
    p_extracted_chunks: input.extractedChunks,
    p_indexed_chunks: input.indexedPointIds.length,
    p_indexed_point_ids: input.indexedPointIds,
  });
}

export async function resetIngestionFileCheckpoint(
  jobId: string,
  checkpointId: string,
  leaseToken: string
): Promise<boolean> {
  return callRpc<boolean>("reset_ingestion_file_checkpoint", {
    p_job_id: jobId,
    p_checkpoint_id: checkpointId,
    p_lease_token: leaseToken,
  });
}

export async function activateIngestionGeneration(
  jobId: string,
  leaseToken: string
): Promise<boolean> {
  return callRpc<boolean>("activate_ingestion_generation", {
    p_job_id: jobId,
    p_lease_token: leaseToken,
  });
}

export async function getPendingGenerationCleanups(repositoryId: string): Promise<{
  id: string;
  generation_id: string | null;
}[]> {
  const { data, error } = await getSupabaseAdmin()
    .from("ingestion_generation_cleanup")
    .select("id,generation_id")
    .eq("repository_id", repositoryId)
    .neq("status", "completed");
  if (error) throw new Error("Failed to read generation cleanup tasks", { cause: error });
  return (data ?? []) as unknown as { id: string; generation_id: string | null }[];
}

export async function completeGenerationCleanup(cleanupId: string): Promise<void> {
  const { error } = await getSupabaseAdmin()
    .from("ingestion_generation_cleanup")
    .update({ status: "completed", last_error: null, updated_at: new Date().toISOString() } as never)
    .eq("id", cleanupId)
    .neq("status", "completed");
  if (error) throw new Error("Failed to complete generation cleanup task", { cause: error });
}

export async function failGenerationCleanup(cleanupId: string, message: string): Promise<void> {
  const { error } = await getSupabaseAdmin()
    .from("ingestion_generation_cleanup")
    .update({ status: "failed", last_error: message.slice(0, 2000), updated_at: new Date().toISOString() } as never)
    .eq("id", cleanupId)
    .neq("status", "completed");
  if (error) throw new Error("Failed to persist generation cleanup failure", { cause: error });
}

export async function failIngestionJob(
  jobId: string,
  leaseToken: string,
  message: string
): Promise<boolean> {
  return callRpc<boolean>("fail_ingestion_job", {
    p_job_id: jobId,
    p_lease_token: leaseToken,
    p_error_message: message,
  });
}
