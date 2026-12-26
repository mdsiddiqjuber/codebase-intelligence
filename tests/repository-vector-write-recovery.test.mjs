import assert from "node:assert/strict";
import { test } from "node:test";
import {
  recoverStrandedRepositoryVectorWrites,
  RepositoryVectorWriteRecoveryFailure,
  RepositoryVectorWriteRecoveryRejectedError,
} from "../src/services/repository/repository-vector-write-recovery.ts";

const repositoryId = "35c28559-d826-4003-8b60-2ff973345207";
const confirmation = { workersStopped: true, qdrantRequestsDrained: true };

function harness(overrides = {}) {
  const calls = [];
  const deps = {
    assertQuiescent: async (id) => { calls.push(["assert", id]); },
    deleteVectors: async (id) => { calls.push(["delete", id]); },
    hasVectors: async (id) => { calls.push(["verify", id]); return false; },
    clearRegistrations: async (id) => { calls.push(["clear", id]); },
    ...overrides,
  };
  return { calls, deps };
}

test("recovery refuses to run without both explicit operator confirmations", async () => {
  const { calls, deps } = harness();
  await assert.rejects(
    recoverStrandedRepositoryVectorWrites(repositoryId, {
      workersStopped: true,
      qdrantRequestsDrained: false,
    }, deps),
    RepositoryVectorWriteRecoveryRejectedError
  );
  assert.deepEqual(calls, []);
});

test("recovery stops before cleanup when database quiescence checks fail", async () => {
  const { calls, deps } = harness({
    assertQuiescent: async (id) => {
      calls.push(["assert", id]);
      throw new RepositoryVectorWriteRecoveryRejectedError("active lease");
    },
  });
  await assert.rejects(
    recoverStrandedRepositoryVectorWrites(repositoryId, confirmation, deps),
    RepositoryVectorWriteRecoveryRejectedError
  );
  assert.deepEqual(calls, [["assert", repositoryId]]);
});

test("Qdrant cleanup failure leaves registrations intact", async () => {
  const { calls, deps } = harness({
    deleteVectors: async (id) => { calls.push(["delete", id]); throw new Error("timeout"); },
  });
  await assert.rejects(
    recoverStrandedRepositoryVectorWrites(repositoryId, confirmation, deps),
    (error) => error instanceof RepositoryVectorWriteRecoveryFailure && error.stage === "vectors"
  );
  assert.deepEqual(calls, [["assert", repositoryId], ["delete", repositoryId]]);
});

test("failed or non-empty Qdrant verification leaves registrations intact", async () => {
  for (const hasVectors of [async () => true, async () => { throw new Error("scroll failed"); }]) {
    const { calls, deps } = harness({ hasVectors: async (id) => { calls.push(["verify", id]); return hasVectors(); } });
    await assert.rejects(
      recoverStrandedRepositoryVectorWrites(repositoryId, confirmation, deps),
      (error) => error instanceof RepositoryVectorWriteRecoveryFailure && error.stage === "verification"
    );
    assert.equal(calls.some(([stage]) => stage === "clear"), false);
  }
});

test("successful recovery verifies cleanup before clearing only the requested repository registrations", async () => {
  const { calls, deps } = harness();
  await recoverStrandedRepositoryVectorWrites(repositoryId, confirmation, deps);
  assert.deepEqual(calls, [
    ["assert", repositoryId],
    ["delete", repositoryId],
    ["verify", repositoryId],
    ["clear", repositoryId],
  ]);
});

test("repeated recovery is safe and repeats repository-scoped cleanup and verification", async () => {
  const { calls, deps } = harness();
  await recoverStrandedRepositoryVectorWrites(repositoryId, confirmation, deps);
  await recoverStrandedRepositoryVectorWrites(repositoryId, confirmation, deps);
  assert.deepEqual(calls.map(([stage]) => stage), [
    "assert", "delete", "verify", "clear",
    "assert", "delete", "verify", "clear",
  ]);
  assert.ok(calls.every(([, id]) => id === repositoryId));
});

test("recovery refuses invalid repository IDs before external operations", async () => {
  const { calls, deps } = harness();
  await assert.rejects(
    recoverStrandedRepositoryVectorWrites("invalid", confirmation, deps),
    TypeError
  );
  assert.deepEqual(calls, []);
});
