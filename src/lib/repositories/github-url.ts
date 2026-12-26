import type { RepositorySummary } from "./types";

export interface GitHubRepositoryCoordinates {
  owner: string;
  repository: string;
  url: string;
}

/** Return a canonical GitHub repository URL, or null for non-repository URLs. */
export function parseGitHubRepositoryUrl(value: string): GitHubRepositoryCoordinates | null {
  const trimmed = value.trim();
  if (!trimmed) return null;

  try {
    const url = new URL(trimmed);
    if (
      url.protocol !== "https:" ||
      url.hostname.toLowerCase() !== "github.com" ||
      url.port ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    ) {
      return null;
    }

    const parts = url.pathname.split("/").filter(Boolean);
    if (parts.length !== 2) return null;

    const owner = decodeURIComponent(parts[0]);
    const repository = decodeURIComponent(parts[1]).replace(/\.git$/i, "");
    if (
      !/^[A-Za-z0-9-]+$/.test(owner) ||
      !/^[A-Za-z0-9._-]+$/.test(repository) ||
      repository === "." ||
      repository === ".."
    ) {
      return null;
    }

    return {
      owner,
      repository,
      url: `https://github.com/${owner}/${repository}`,
    };
  } catch {
    return null;
  }
}

export function normalizeGitHubRepositoryUrl(value: string): string | null {
  return parseGitHubRepositoryUrl(value)?.url ?? null;
}

export function isGitHubRepositoryRegistered(
  url: string,
  repositories: Pick<RepositorySummary, "githubUrl">[]
): boolean {
  const normalized = normalizeGitHubRepositoryUrl(url);
  if (!normalized) return false;
  const comparison = normalized.toLowerCase();

  return repositories.some(
    (repository) =>
      normalizeGitHubRepositoryUrl(repository.githubUrl)?.toLowerCase() === comparison
  );
}
