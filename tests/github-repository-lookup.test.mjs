import assert from "node:assert/strict";
import test from "node:test";

import {
  buildGitHubRepositoryApiUrl,
  getGitHubRepositoryMetadata,
  GitHubApiError,
  GitHubNetworkError,
  GitHubRateLimitError,
} from "../src/services/repository/github.ts";

function repositoryResponse(status = 200, headers = {}) {
  return new Response(JSON.stringify({
    name: "wp_assignment",
    html_url: "https://github.com/mdsiddiqjuber/wp_assignment",
    default_branch: "main",
    owner: { login: "mdsiddiqjuber" },
  }), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

test("GitHub repository lookup builds an encoded API URL and makes an authenticated GET", async () => {
  assert.equal(
    buildGitHubRepositoryApiUrl("mdsiddiqjuber", "wp_assignment"),
    "https://api.github.com/repos/mdsiddiqjuber/wp_assignment"
  );
  const previousToken = process.env.GITHUB_TOKEN;
  process.env.GITHUB_TOKEN = "test-token-not-a-real-credential";
  let requestUrl;
  let requestOptions;
  try {
    const metadata = await getGitHubRepositoryMetadata(
      "mdsiddiqjuber",
      "wp_assignment",
      async (url, options) => {
        requestUrl = url;
        requestOptions = options;
        return repositoryResponse();
      }
    );
    assert.equal(metadata.owner.login, "mdsiddiqjuber");
    assert.equal(requestUrl, "https://api.github.com/repos/mdsiddiqjuber/wp_assignment");
    assert.equal(requestOptions.method, "GET");
    assert.equal(requestOptions.headers.Accept, "application/vnd.github+json");
    assert.equal(requestOptions.headers.Authorization, "Bearer test-token-not-a-real-credential");
    assert.equal(requestOptions.headers["X-GitHub-Api-Version"], "2022-11-28");
  } finally {
    if (previousToken === undefined) delete process.env.GITHUB_TOKEN;
    else process.env.GITHUB_TOKEN = previousToken;
  }
});

test("GitHub repository lookup preserves 404, authentication, and permission statuses", async () => {
  for (const status of [404, 401, 403]) {
    await assert.rejects(
      getGitHubRepositoryMetadata("owner", "repo", async () => repositoryResponse(status)),
      (error) => error instanceof GitHubApiError && error.status === status
    );
  }
});

test("GitHub rate-limit responses are distinct from permission failures", async () => {
  await assert.rejects(
    getGitHubRepositoryMetadata("owner", "repo", async () =>
      repositoryResponse(429, { "retry-after": "120" })
    ),
    (error) => error instanceof GitHubRateLimitError && error.retryAfterMs === 120_000
  );
  await assert.rejects(
    getGitHubRepositoryMetadata("owner", "repo", async () =>
      repositoryResponse(403, { "x-ratelimit-remaining": "0", "retry-after": "120" })
    ),
    (error) => error instanceof GitHubRateLimitError
  );
});

test("GitHub 5xx responses retry boundedly and remain service errors", async () => {
  let attempts = 0;
  await assert.rejects(
    getGitHubRepositoryMetadata("owner", "repo", async () => {
      attempts++;
      return new Response("{}", { status: 503, statusText: "Service Unavailable" });
    }),
    (error) => error instanceof GitHubApiError && error.status === 503
  );
  assert.equal(attempts, 3);
});

test("GitHub network failures are classified separately from HTTP errors", async () => {
  let attempts = 0;
  await assert.rejects(
    getGitHubRepositoryMetadata("owner", "repo", async () => {
      attempts++;
      throw new TypeError("simulated network failure");
    }),
    (error) => error instanceof GitHubNetworkError
  );
  assert.equal(attempts, 3);
});
