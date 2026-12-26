import "server-only";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import type {
  RepositoryIngestionInfo,
  RepositorySummary,
} from "./types";

export type { RepositoryIngestionInfo, RepositorySummary } from "./types";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface RepositoryRow {
  id: string;
  name: string;
  owner: string;
  github_url: string;
  default_branch: string;
  status: string;
  created_at: string;
}

interface IngestionJobRow {
  id: string;
  repository_id: string;
  status: RepositoryIngestionInfo["jobStatus"];
  lease_expires_at: string | null;
  total_files: number;
  completed_files: number;
  failed_files: number;
  indexed_chunks: number;
  completed_at: string | null;
  updated_at: string;
}

interface ActiveGenerationRow {
  repository_id: string;
  activated_at: string;
}

function mapRepository(
  row: RepositoryRow,
  latestJob: IngestionJobRow | undefined,
  activatedAt: string | undefined
): RepositorySummary {
  return {
    id: row.id,
    name: row.name,
    owner: row.owner,
    githubUrl: row.github_url,
    defaultBranch: row.default_branch,
    status: row.status,
    createdAt: row.created_at,
    lastIndexedAt: activatedAt ?? latestJob?.completed_at ?? null,
    latestIngestion: latestJob
      ? {
          jobId: latestJob.id,
          jobStatus: latestJob.status,
          leaseExpiresAt: latestJob.lease_expires_at,
          totalFiles: latestJob.total_files,
          completedFiles: latestJob.completed_files,
          failedFiles: latestJob.failed_files,
          indexedChunks: latestJob.indexed_chunks,
          completedAt: latestJob.completed_at,
          updatedAt: latestJob.updated_at,
        }
      : null,
  };
}

export async function listRepositories(): Promise<RepositorySummary[]> {
  const supabase = getSupabaseAdmin();

  const { data: repoRows, error: repoError } = await supabase
    .from("repositories")
    .select("id, name, owner, github_url, default_branch, status, created_at")
    .order("created_at", { ascending: false });

  if (repoError) {
    throw new Error("Failed to load repositories", { cause: repoError });
  }

  const repositories = (repoRows ?? []) as RepositoryRow[];
  if (repositories.length === 0) {
    return [];
  }

  const repoIds = repositories.map((repo) => repo.id);

  const [jobsResult, activeGenResult] = await Promise.all([
    supabase
      .from("ingestion_jobs")
      .select(
        "id, repository_id, status, lease_expires_at, total_files, completed_files, failed_files, indexed_chunks, completed_at, updated_at"
      )
      .in("repository_id", repoIds)
      .order("updated_at", { ascending: false }),
    supabase
      .from("repository_active_generations")
      .select("repository_id, activated_at")
      .in("repository_id", repoIds),
  ]);

  const latestJobByRepo = new Map<string, IngestionJobRow>();
  if (!jobsResult.error && jobsResult.data) {
    for (const job of jobsResult.data as IngestionJobRow[]) {
      if (!latestJobByRepo.has(job.repository_id)) {
        latestJobByRepo.set(job.repository_id, job);
      }
    }
  }

  const activatedAtByRepo = new Map<string, string>();
  if (!activeGenResult.error && activeGenResult.data) {
    for (const row of activeGenResult.data as ActiveGenerationRow[]) {
      activatedAtByRepo.set(row.repository_id, row.activated_at);
    }
  }

  return repositories.map((repo) =>
    mapRepository(
      repo,
      latestJobByRepo.get(repo.id),
      activatedAtByRepo.get(repo.id)
    )
  );
}

export async function getRepositoryById(
  id: string
): Promise<RepositorySummary | null> {
  const normalizedId = id.trim();
  if (!UUID_PATTERN.test(normalizedId)) {
    return null;
  }

  const supabase = getSupabaseAdmin();

  const { data: repoData, error: repoError } = await supabase
    .from("repositories")
    .select("id, name, owner, github_url, default_branch, status, created_at")
    .eq("id", normalizedId)
    .maybeSingle();

  if (repoError) {
    throw new Error("Failed to load repository", { cause: repoError });
  }

  if (!repoData) {
    return null;
  }

  const [jobsResult, activeGenResult] = await Promise.all([
    supabase
      .from("ingestion_jobs")
      .select(
        "id, repository_id, status, lease_expires_at, total_files, completed_files, failed_files, indexed_chunks, completed_at, updated_at"
      )
      .eq("repository_id", normalizedId)
      .order("updated_at", { ascending: false })
      .limit(1),
    supabase
      .from("repository_active_generations")
      .select("repository_id, activated_at")
      .eq("repository_id", normalizedId)
      .maybeSingle(),
  ]);

  const latestJob =
    !jobsResult.error && jobsResult.data && jobsResult.data.length > 0
      ? (jobsResult.data[0] as IngestionJobRow)
      : undefined;

  const activatedAt =
    !activeGenResult.error && activeGenResult.data
      ? (activeGenResult.data as ActiveGenerationRow).activated_at
      : undefined;

  return mapRepository(repoData as RepositoryRow, latestJob, activatedAt);
}
