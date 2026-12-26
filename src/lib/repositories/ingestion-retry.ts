import type { RepositorySummary } from "./types";

export type RepositoryIngestionRetryAction =
  | { action: "start" }
  | { action: "resume"; jobId: string }
  | null;

/**
 * Mirrors the existing ingestion API's start/resume contract while hiding
 * retries for jobs whose lease is still active.
 */
export function getRepositoryIngestionRetryAction(
  repository: Pick<RepositorySummary, "status" | "latestIngestion">,
  now = Date.now()
): RepositoryIngestionRetryAction {
  const ingestion = repository.latestIngestion;
  if (!ingestion) {
    return repository.status.toLowerCase() === "pending" ? { action: "start" } : null;
  }

  const leaseExpiry = ingestion.leaseExpiresAt
    ? Date.parse(ingestion.leaseExpiresAt)
    : Number.NaN;
  if (ingestion.leaseExpiresAt !== null && !Number.isFinite(leaseExpiry)) return null;
  const leaseIsActive = Number.isFinite(leaseExpiry) && leaseExpiry > now;
  if (leaseIsActive || !ingestion.jobId) return null;

  switch (ingestion.jobStatus) {
    case "pending":
    case "paused":
    case "failed":
      return { action: "resume", jobId: ingestion.jobId };
    case "processing":
      // The API's claim RPC can reclaim a processing job only after its lease
      // expires. Keep the UI conservative while the lease is still valid.
      return { action: "resume", jobId: ingestion.jobId };
    case "completed":
      return null;
    default:
      return null;
  }
}
