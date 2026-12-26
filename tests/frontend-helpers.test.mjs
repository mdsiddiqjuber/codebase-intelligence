import assert from "node:assert/strict";
import test from "node:test";

import { parseAnswerSegments } from "../src/lib/chat/citations.ts";
import {
  formatIsoDate,
  getRepositoryStatusInfo,
} from "../src/lib/repositories/types.ts";
import {
  isGitHubRepositoryRegistered,
  normalizeGitHubRepositoryUrl,
  parseGitHubRepositoryUrl,
} from "../src/lib/repositories/github-url.ts";
import { getRepositoryIngestionRetryAction } from "../src/lib/repositories/ingestion-retry.ts";
import { closeNativeDialog, openNativeDialog } from "../src/lib/ui/native-dialog.ts";
import { readFile } from "node:fs/promises";

test("parseAnswerSegments splits text and resolves matching citation sources", () => {
  const sources = [
    {
      index: 1,
      filePath: "src/app/page.tsx",
      startLine: 1,
      endLine: 5,
      symbolName: "HomePage",
      symbolType: "function",
      score: 0.91,
    },
    {
      index: 2,
      filePath: "src/lib/repositories/queries.ts",
      startLine: 67,
      endLine: 123,
      symbolName: "listRepositories",
      symbolType: "function",
      score: 0.85,
    },
  ];

  const segments = parseAnswerSegments(
    "The entry point redirects to the dashboard [Source 1] and loads repos via listRepositories [Source 2]. Missing [Source 9].",
    sources
  );

  assert.equal(segments.length, 7);
  assert.deepEqual(segments[0], {
    type: "text",
    text: "The entry point redirects to the dashboard ",
  });
  assert.equal(segments[1].type, "citation");
  assert.equal(segments[1].label, "[Source 1]");
  assert.equal(segments[1].index, 1);
  assert.equal(segments[1].source?.filePath, "src/app/page.tsx");

  assert.equal(segments[3].type, "citation");
  assert.equal(segments[3].index, 2);
  assert.equal(segments[3].source?.symbolName, "listRepositories");

  assert.equal(segments[5].type, "citation");
  assert.equal(segments[5].index, 9);
  assert.equal(segments[5].source, null);

  assert.deepEqual(segments[6], { type: "text", text: "." });
});

test("parseAnswerSegments returns single text segment when no citations exist", () => {
  const segments = parseAnswerSegments("Insufficient evidence.", []);
  assert.deepEqual(segments, [
    { type: "text", text: "Insufficient evidence." },
  ]);
});

test("getRepositoryStatusInfo shows Indexed only when completed jobs have indexed content", () => {
  assert.deepEqual(
    getRepositoryStatusInfo({
      status: "pending",
      latestIngestion: {
        jobStatus: "completed",
        totalFiles: 10,
        completedFiles: 10,
        failedFiles: 0,
        indexedChunks: 42,
        completedAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
      },
    }),
    { label: "Indexed", tone: "emerald" }
  );

  const completedNoOp = {
    status: "completed",
    latestIngestion: {
      jobStatus: "completed",
      totalFiles: 0,
      completedFiles: 0,
      failedFiles: 0,
      indexedChunks: 0,
      completedAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
    },
  };
  assert.deepEqual(getRepositoryStatusInfo(completedNoOp), {
    label: "No indexable files",
    tone: "amber",
  });

  assert.deepEqual(getRepositoryStatusInfo({
    ...completedNoOp,
    latestIngestion: { ...completedNoOp.latestIngestion, completedFiles: 4, indexedChunks: 0 },
  }), { label: "No indexable files", tone: "amber" });
  assert.deepEqual(getRepositoryStatusInfo({
    ...completedNoOp,
    latestIngestion: { ...completedNoOp.latestIngestion, completedFiles: 0, indexedChunks: 4 },
  }), { label: "No indexable files", tone: "amber" });

  assert.deepEqual(getRepositoryStatusInfo({ status: "failed", latestIngestion: {
    jobStatus: "failed",
    totalFiles: 4,
    completedFiles: 1,
    failedFiles: 3,
    indexedChunks: 2,
    completedAt: null,
    updatedAt: "2026-12-01T00:00:00.000Z",
  } }), { label: "Failed", tone: "red" });

  assert.deepEqual(
    getRepositoryStatusInfo({ status: "processing", latestIngestion: null }),
    { label: "Indexing", tone: "blue" }
  );
  assert.deepEqual(
    getRepositoryStatusInfo({ status: "paused", latestIngestion: null }),
    { label: "Pending", tone: "amber" }
  );
  assert.deepEqual(
    getRepositoryStatusInfo({ status: "failed", latestIngestion: null }),
    { label: "Failed", tone: "red" }
  );
  assert.deepEqual(getRepositoryStatusInfo({ status: "processing", latestIngestion: {
    jobStatus: "processing",
    totalFiles: 4,
    completedFiles: 1,
    failedFiles: 0,
    indexedChunks: 2,
    completedAt: null,
    updatedAt: "2026-12-01T00:00:00.000Z",
  } }), { label: "Indexing", tone: "blue" });

  assert.deepEqual(getRepositoryStatusInfo({ status: "completed", latestIngestion: null }), {
    label: "Completed",
    tone: "slate",
  });
  assert.deepEqual(getRepositoryStatusInfo({ status: "completed", latestIngestion: {
    jobStatus: "completed",
    totalFiles: 4,
    completedFiles: undefined,
    failedFiles: 0,
    indexedChunks: undefined,
    completedAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
  } }), { label: "Completed", tone: "slate" });
  assert.deepEqual(
    getRepositoryStatusInfo({ status: "custom", latestIngestion: null }),
    { label: "custom", tone: "slate" }
  );
});

test("formatIsoDate handles null, invalid, and valid ISO dates", () => {
  assert.equal(formatIsoDate(null), null);
  assert.equal(formatIsoDate("not-a-date"), null);
  const formatted = formatIsoDate("2026-01-15T12:00:00.000Z");
  assert.ok(typeof formatted === "string" && formatted.includes("2026"));
});

test("normalizeGitHubRepositoryUrl accepts repository URLs and rejects invalid targets", () => {
  assert.equal(
    normalizeGitHubRepositoryUrl(" https://github.com/acme/widget.git/ "),
    "https://github.com/acme/widget"
  );
  assert.equal(
    normalizeGitHubRepositoryUrl("https://github.com/acme/widget/"),
    "https://github.com/acme/widget"
  );
  assert.equal(normalizeGitHubRepositoryUrl(""), null);
  assert.equal(normalizeGitHubRepositoryUrl("not a URL"), null);
  assert.equal(normalizeGitHubRepositoryUrl("https://github.com/acme"), null);
  assert.equal(normalizeGitHubRepositoryUrl("https://github.com/acme/widget/issues"), null);
  assert.equal(normalizeGitHubRepositoryUrl("https://github.com.evil.test/acme/widget"), null);
  assert.equal(normalizeGitHubRepositoryUrl("https://user@github.com/acme/widget"), null);
  assert.equal(normalizeGitHubRepositoryUrl("https://github.com/acme/widget?tab=readme"), null);
  assert.deepEqual(parseGitHubRepositoryUrl("https://github.com/mdsiddiqjuber/wp_assignment.git"), {
    owner: "mdsiddiqjuber",
    repository: "wp_assignment",
    url: "https://github.com/mdsiddiqjuber/wp_assignment",
  });
});

test("repository URL matching prevents a duplicate registration before submission", () => {
  const repositories = [{ githubUrl: "https://github.com/Acme/Widget" }];
  assert.equal(
    isGitHubRepositoryRegistered("https://github.com/acme/widget.git", repositories),
    true
  );
  assert.equal(
    isGitHubRepositoryRegistered("https://github.com/acme/other", repositories),
    false
  );
});

test("retry eligibility uses start for an unstarted pending registration and resume for resumable jobs", () => {
  assert.deepEqual(
    getRepositoryIngestionRetryAction({ status: "pending", latestIngestion: null }),
    { action: "start" }
  );

  const job = (jobStatus, leaseExpiresAt = null) => ({
    status: "pending",
    latestIngestion: {
      jobId: "job-1",
      jobStatus,
      leaseExpiresAt,
      totalFiles: 4,
      completedFiles: 1,
      failedFiles: 1,
      indexedChunks: 2,
      completedAt: null,
      updatedAt: "2026-12-22T00:00:00.000Z",
    },
  });

  assert.deepEqual(getRepositoryIngestionRetryAction(job("failed")), {
    action: "resume",
    jobId: "job-1",
  });
  assert.deepEqual(getRepositoryIngestionRetryAction(job("paused")), {
    action: "resume",
    jobId: "job-1",
  });
  assert.deepEqual(getRepositoryIngestionRetryAction(job("pending")), {
    action: "resume",
    jobId: "job-1",
  });
});

test("retry is hidden during an active lease and completed jobs are not retryable", () => {
  const activeJob = {
    status: "processing",
    latestIngestion: {
      jobId: "job-2",
      jobStatus: "processing",
      leaseExpiresAt: "2026-12-22T00:02:00.000Z",
      totalFiles: 10,
      completedFiles: 4,
      failedFiles: 0,
      indexedChunks: 8,
      completedAt: null,
      updatedAt: "2026-12-22T00:00:00.000Z",
    },
  };
  assert.equal(getRepositoryIngestionRetryAction(activeJob, Date.parse("2026-12-22T00:01:00.000Z")), null);
  assert.equal(
    getRepositoryIngestionRetryAction({
      ...activeJob,
      latestIngestion: { ...activeJob.latestIngestion, leaseExpiresAt: "invalid" },
    }, Date.parse("2026-12-22T00:03:00.000Z")),
    null
  );
  assert.deepEqual(
    getRepositoryIngestionRetryAction(activeJob, Date.parse("2026-12-22T00:03:00.000Z")),
    { action: "resume", jobId: "job-2" }
  );
  assert.equal(
    getRepositoryIngestionRetryAction({
      status: "completed",
      latestIngestion: { ...activeJob.latestIngestion, jobStatus: "completed" },
    }, Date.parse("2026-12-22T00:03:00.000Z")),
    null
  );
});

test("dashboard add flow uses existing registration and ingestion APIs with guarded UI states", async () => {
  const component = await readFile(
    new URL("../src/components/dashboard/repository-list.tsx", import.meta.url),
    "utf8"
  );
  assert.match(component, /Add Repository/);
  assert.match(component, /\/api\/repositories\/import/);
  assert.match(component, /\/api\/repositories\/\$\{repositoryId\}\/ingest/);
  assert.match(component, /addInFlight\.current/);
  assert.match(component, /Starting indexing/);
  assert.match(component, /router\.refresh\(\)/);
  assert.match(component, /onCancel=/);
  assert.match(component, /Repository was added, but ingestion could not be started or confirmed/);
  assert.match(component, /closeNativeDialog\(addDialogRef\.current, true\)/);
});

test("retry submits the existing repository ID and refreshes after success or failure", async () => {
  const component = await readFile(
    new URL("../src/components/dashboard/repository-list.tsx", import.meta.url),
    "utf8"
  );
  assert.match(component, /fetch\(`\/api\/repositories\/\$\{repository\.id\}\/ingest`/);
  assert.match(component, /JSON\.stringify\(\{ action: "resume", jobId: retryAction\.jobId \}\)/);
  assert.match(component, /retryInFlight\.current\.has\(repository\.id\)/);
  assert.match(component, /finally \{[\s\S]*router\.refresh\(\)/);
  assert.match(component, /The ingestion request failed/);
  assert.match(component, /Retry Ingestion/);
});

test("repository import maps malformed JSON and duplicate repositories to client errors", async () => {
  const route = await readFile(
    new URL("../src/app/api/repositories/import/route.ts", import.meta.url),
    "utf8"
  );
  assert.match(route, /Request body must be valid JSON/);
  assert.match(route, /status: 400/);
  assert.match(route, /already registered/);
  assert.match(route, /status: 409/);
  assert.match(route, /GitHub API rate limit reached/);
  assert.match(route, /GitHub authentication failed/);
  assert.match(route, /GitHub denied access/);
  assert.match(route, /GitHub is temporarily unavailable/);
  assert.doesNotMatch(route, /fetch\(`https:\/\/api\.github\.com\/repos/);
});

test("Add Repository dialog uses fixed viewport centering and a scroll-bounded panel", async () => {
  const component = await readFile(
    new URL("../src/components/dashboard/repository-list.tsx", import.meta.url),
    "utf8"
  );
  const dialogMarkup = component.match(/<dialog\s+ref=\{addDialogRef\}[\s\S]*?<\/dialog>/)?.[0];
  assert.ok(dialogMarkup);
  assert.match(dialogMarkup, /fixed inset-0/);
  assert.match(dialogMarkup, /grid h-dvh w-screen[^\"]*place-items-center/);
  assert.match(dialogMarkup, /max-h-\[calc\(100dvh-2rem\)\]/);
  assert.match(dialogMarkup, /overflow-y-auto/);
  assert.match(dialogMarkup, /onCancel=/);
  assert.match(dialogMarkup, /aria-label="Close add repository dialog"/);
  assert.match(dialogMarkup, /type="button"[\s\S]*?onClick=\{closeAddDialog\}/);
  assert.match(dialogMarkup, /event\.target === event\.currentTarget/);
  assert.match(dialogMarkup, /onClick=\{\(event\) => \{[\s\S]*?event\.target === event\.currentTarget[\s\S]*?closeAddDialog\(\)/);
  assert.match(dialogMarkup, /onCancel=\{\(event\) => \{\s*event\.preventDefault\(\);\s*closeAddDialog\(\);/);
  assert.match(dialogMarkup, /disabled=\{addPhase !== "idle"\}/);
});

test("native Add Repository dialog opens, closes, blocks dismissal while busy, and reopens", () => {
  const dialog = {
    open: false,
    showModal() {
      if (this.open) throw new Error("dialog is already open");
      this.open = true;
    },
    close() {
      this.open = false;
    },
  };

  assert.equal(openNativeDialog(dialog), true);
  assert.equal(dialog.open, true);
  assert.equal(closeNativeDialog(dialog, false), false);
  assert.equal(dialog.open, true);
  assert.equal(closeNativeDialog(dialog, true), true);
  assert.equal(dialog.open, false);
  assert.equal(openNativeDialog(dialog), true);
  assert.equal(dialog.open, true);
  assert.equal(closeNativeDialog(dialog, true), true);
  assert.equal(dialog.open, false);
});
