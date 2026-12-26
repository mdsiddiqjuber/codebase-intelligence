const GITHUB_API = "https://api.github.com";
const MAX_GITHUB_ATTEMPTS = 3;
const BASE_RETRY_DELAY_MS = 1_000;
const MAX_AUTOMATIC_RETRY_WAIT_MS = 60_000;

export class GitHubApiError extends Error {
  readonly status: number;

  constructor(status: number, statusText: string) {
    super(`GitHub API error: ${status}${statusText ? ` ${statusText}` : ""}`);
    this.name = "GitHubApiError";
    this.status = status;
  }
}

export class GitHubNetworkError extends Error {
  constructor(cause?: unknown) {
    super("GitHub request failed after bounded retries", { cause });
    this.name = "GitHubNetworkError";
  }
}

export class GitHubResponseError extends Error {
  constructor() {
    super("GitHub returned an invalid repository response");
    this.name = "GitHubResponseError";
  }
}

export class GitHubRateLimitError extends Error {
  readonly retryAfterMs: number | undefined;
  readonly attempts: number;

  constructor(
    retryAfterMs: number | undefined,
    attempts: number
  ) {
    super(
      retryAfterMs === undefined
        ? `GitHub API rate limit exceeded after ${attempts} attempts.`
        : `GitHub API rate limit exceeded. Retry after ${Math.ceil(retryAfterMs / 1_000)} seconds.`
    );
    this.name = "GitHubRateLimitError";
    this.retryAfterMs = retryAfterMs;
    this.attempts = attempts;
  }
}

async function githubFetch(url: string, fetchImplementation: typeof fetch = fetch) {
  const token = process.env.GITHUB_TOKEN?.trim();
  const headers: HeadersInit = {
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
  let totalRetryWaitMs = 0;

  for (let attempt = 1; attempt <= MAX_GITHUB_ATTEMPTS; attempt++) {
    let response: Response;
    try {
      response = await fetchImplementation(url, { method: "GET", headers });
    } catch (error) {
      if (!(error instanceof TypeError) || attempt === MAX_GITHUB_ATTEMPTS) {
        throw new GitHubNetworkError(error);
      }

      const retryDelay = getBackoffDelay(attempt);
      if (totalRetryWaitMs + retryDelay > MAX_AUTOMATIC_RETRY_WAIT_MS) {
        throw new GitHubNetworkError(error);
      }

      totalRetryWaitMs += retryDelay;
      await wait(retryDelay);
      continue;
    }

    if (response.ok) {
      try {
        return await response.json();
      } catch (error) {
        if (!(error instanceof TypeError)) {
          throw new GitHubResponseError();
        }
        if (attempt === MAX_GITHUB_ATTEMPTS) {
          throw new GitHubResponseError();
        }

        const retryDelay = getBackoffDelay(attempt);
        if (totalRetryWaitMs + retryDelay > MAX_AUTOMATIC_RETRY_WAIT_MS) {
          throw error;
        }

        totalRetryWaitMs += retryDelay;
        await wait(retryDelay);
        continue;
      }
    }

    if (await isRateLimitResponse(response)) {
      const serverRetryDelay = getRateLimitRetryDelay(response.headers);
      if (attempt === MAX_GITHUB_ATTEMPTS) {
        throw new GitHubRateLimitError(serverRetryDelay, attempt);
      }

      const retryDelay = serverRetryDelay ?? BASE_RETRY_DELAY_MS * 2 ** (attempt - 1);
      if (totalRetryWaitMs + retryDelay > MAX_AUTOMATIC_RETRY_WAIT_MS) {
        throw new GitHubRateLimitError(serverRetryDelay ?? retryDelay, attempt);
      }

      totalRetryWaitMs += retryDelay;
      await wait(retryDelay);
      continue;
    }

    if (response.status >= 500 && response.status <= 599) {
      if (attempt < MAX_GITHUB_ATTEMPTS) {
        const retryDelay = getBackoffDelay(attempt);
        if (totalRetryWaitMs + retryDelay <= MAX_AUTOMATIC_RETRY_WAIT_MS) {
          totalRetryWaitMs += retryDelay;
          await wait(retryDelay);
          continue;
        }
      }

      throw new GitHubApiError(response.status, response.statusText);
    }

    throw new GitHubApiError(response.status, response.statusText);
  }

  throw new Error("GitHub request ended without a response");
}

function getBackoffDelay(attempt: number): number {
  const maximumDelay = BASE_RETRY_DELAY_MS * 2 ** (attempt - 1);
  const minimumDelay = Math.floor(maximumDelay / 2);
  return minimumDelay + Math.floor(
    Math.random() * (maximumDelay - minimumDelay + 1)
  );
}

async function isRateLimitResponse(response: Response): Promise<boolean> {
  if (response.status === 429) {
    return true;
  }

  if (response.status !== 403) {
    return false;
  }

  if (
    response.headers.get("x-ratelimit-remaining") === "0" ||
    response.headers.has("retry-after")
  ) {
    return true;
  }

  const body = await response.clone().json().catch(() => null) as
    | { message?: unknown }
    | null;

  return typeof body?.message === "string" &&
    body.message.toLowerCase().includes("rate limit");
}

function getRateLimitRetryDelay(headers: Headers): number | undefined {
  const retryAfter = headers.get("retry-after");
  if (retryAfter) {
    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds)) {
      return Math.max(0, seconds * 1_000);
    }

    const retryDate = Date.parse(retryAfter);
    if (Number.isFinite(retryDate)) {
      return Math.max(0, retryDate - Date.now());
    }
  }

  const reset = headers.get("x-ratelimit-reset");
  if (reset) {
    const resetSeconds = Number(reset);
    if (Number.isFinite(resetSeconds)) {
      return Math.max(0, resetSeconds * 1_000 - Date.now());
    }
  }

  return undefined;
}

function wait(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

export async function getRepositoryTree(
  owner: string,
  repo: string,
  branch: string
) {
  return githubFetch(
    `${GITHUB_API}/repos/${owner}/${repo}/git/trees/${branch}?recursive=1`
  );
}

export async function getRepositoryRevision(
  owner: string,
  repo: string,
  ref: string
): Promise<{ commitSha: string; treeSha: string }> {
  const commit = await githubFetch(
    `${GITHUB_API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/commits/${encodeURIComponent(ref)}`
  ) as { sha?: unknown; commit?: { tree?: { sha?: unknown } } };

  if (
    typeof commit.sha !== "string" ||
    typeof commit.commit?.tree?.sha !== "string"
  ) {
    throw new Error("GitHub returned an invalid repository revision response");
  }

  return { commitSha: commit.sha, treeSha: commit.commit.tree.sha };
}

export async function getBlob(
  owner: string,
  repo: string,
  sha: string
) {
  return githubFetch(
    `${GITHUB_API}/repos/${owner}/${repo}/git/blobs/${sha}`
  );
}

export interface GitHubRepositoryMetadata {
  name: string;
  html_url: string;
  default_branch: string;
  owner: { login: string };
}

export function buildGitHubRepositoryApiUrl(owner: string, repository: string): string {
  return `${GITHUB_API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repository)}`;
}

export async function getGitHubRepositoryMetadata(
  owner: string,
  repository: string,
  fetchImplementation: typeof fetch = fetch
): Promise<GitHubRepositoryMetadata> {
  const payload = await githubFetch(
    buildGitHubRepositoryApiUrl(owner, repository),
    fetchImplementation
  ) as Partial<GitHubRepositoryMetadata>;

  if (
    typeof payload?.name !== "string" ||
    typeof payload.html_url !== "string" ||
    typeof payload.default_branch !== "string" ||
    typeof payload.owner?.login !== "string"
  ) {
    throw new GitHubResponseError();
  }

  return payload as GitHubRepositoryMetadata;
}
