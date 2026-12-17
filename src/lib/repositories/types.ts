export interface RepositoryIngestionInfo {
  jobStatus: "pending" | "processing" | "paused" | "failed" | "completed";
  totalFiles: number;
  completedFiles: number;
  failedFiles: number;
  indexedChunks: number;
  completedAt: string | null;
  updatedAt: string;
}

export interface RepositorySummary {
  id: string;
  name: string;
  owner: string;
  githubUrl: string;
  defaultBranch: string;
  status: string;
  createdAt: string;
  lastIndexedAt: string | null;
  latestIngestion: RepositoryIngestionInfo | null;
}

export interface StatusBadgeInfo {
  label: string;
  tone: "emerald" | "blue" | "amber" | "red" | "slate";
}

export function getRepositoryStatusInfo(
  repo: Pick<RepositorySummary, "status" | "latestIngestion">
): StatusBadgeInfo {
  const effective = repo.latestIngestion?.jobStatus ?? repo.status;

  switch (effective.toLowerCase()) {
    case "completed":
    case "indexed":
    case "ready":
      return { label: "Indexed", tone: "emerald" };
    case "processing":
    case "indexing":
      return { label: "Indexing", tone: "blue" };
    case "paused":
    case "pending":
      return { label: "Pending", tone: "amber" };
    case "failed":
    case "error":
      return { label: "Failed", tone: "red" };
    default:
      return { label: effective || "Unknown", tone: "slate" };
  }
}

export function formatIsoDate(value: string | null): string | null {
  if (!value) {
    return null;
  }

  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    return null;
  }

  return parsed.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}
