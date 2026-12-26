import assert from "node:assert/strict";
import { test } from "node:test";
import { embedAndIndexBatch } from "../src/services/ingestion/embed-index-batch.ts";
import {
  RepositoryVectorWriteBlockedError,
  withRegisteredRepositoryVectorWrite,
} from "../src/services/vector/repository-vector-write.ts";
import { isRepositoryDeletionAuthorized } from "../src/services/repository/repository-deletion-auth.ts";

const repositoryId = "35c28559-d826-4003-8b60-2ff973345207";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function fakeFence() {
  let deleting = false;
  const writes = new Set();
  return {
    writes,
    startDeletion: () => { deleting = true; },
    canFinalize: () => deleting && writes.size === 0,
    deps: {
      register: async (_repositoryId, writeId) => {
        if (deleting) return false;
        writes.add(writeId);
        return true;
      },
      settle: async (_repositoryId, writeId) => { writes.delete(writeId); },
    },
  };
}

test("lease loss during embedding prevents registration and Qdrant upsert", async () => {
  const embeddingStarted = deferred();
  const finishEmbedding = deferred();
  let leaseLost = false;
  let indexCalls = 0;
  const task = embedAndIndexBatch(
    [{ content: "source" }],
    () => leaseLost,
    async () => { embeddingStarted.resolve(); await finishEmbedding.promise; return [[0.1]]; },
    (chunks) => chunks.map((chunk) => chunk.content),
    async () => { indexCalls += 1; }
  );
  await embeddingStarted.promise;
  leaseLost = true;
  finishEmbedding.resolve();
  await assert.rejects(task, /lease was lost/);
  assert.equal(indexCalls, 0);
});

test("deletion waits for an already registered in-flight Qdrant upsert", async () => {
  const fence = fakeFence();
  const qdrantStarted = deferred();
  const finishQdrant = deferred();
  const write = withRegisteredRepositoryVectorWrite(
    repositoryId,
    async () => { qdrantStarted.resolve(); await finishQdrant.promise; },
    fence.deps
  );
  await qdrantStarted.promise;
  fence.startDeletion();
  assert.equal(fence.canFinalize(), false);
  await assert.rejects(
    withRegisteredRepositoryVectorWrite(repositoryId, async () => {}, fence.deps),
    RepositoryVectorWriteBlockedError
  );
  finishQdrant.resolve();
  await write;
  assert.equal(fence.canFinalize(), true);
});

test("a registered write that errors ambiguously remains as a deletion blocker", async () => {
  const fence = fakeFence();
  await assert.rejects(
    withRegisteredRepositoryVectorWrite(repositoryId, async () => { throw new Error("simulated transport timeout"); }, fence.deps),
    /simulated transport timeout/
  );
  fence.startDeletion();
  assert.equal(fence.writes.size, 1);
  assert.equal(fence.canFinalize(), false);
});

test("the durable registration model fails closed for a worker abandoned after registration", async () => {
  const fence = fakeFence();
  assert.equal(await fence.deps.register(repositoryId, "write-id"), true);
  fence.startDeletion();
  assert.equal(fence.canFinalize(), false);
  assert.equal(await fence.deps.register(repositoryId, "later-write"), false);
});

test("deletion authorization requires the configured request token", () => {
  const request = (token) => new Request("https://example.test/api/repositories/id", {
    method: "DELETE",
    headers: token ? { "x-repository-deletion-token": token } : {},
  });
  assert.equal(isRepositoryDeletionAuthorized(request("configured-secret"), "configured-secret"), true);
  assert.equal(isRepositoryDeletionAuthorized(request("wrong"), "configured-secret"), false);
  assert.equal(isRepositoryDeletionAuthorized(request("configured-secret"), undefined), false);
  assert.equal(isRepositoryDeletionAuthorized(request(null), "configured-secret"), false);
});
