import assert from "node:assert/strict";
import test from "node:test";

import { parseAnswerSegments } from "../src/lib/chat/citations.ts";
import {
  formatIsoDate,
  getRepositoryStatusInfo,
} from "../src/lib/repositories/types.ts";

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

test("getRepositoryStatusInfo prefers latestIngestion jobStatus and maps tones", () => {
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
