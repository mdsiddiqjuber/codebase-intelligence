import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import {
  deleteRepositoryData,
  RepositoryDeletionFailure,
  RepositoryDeletionNotFoundError,
  RepositoryDeletionPendingError,
} from "../src/services/repository/repository-deletion.ts";

const repositoryId = "35c28559-d826-4003-8b60-2ff973345207";
const readyAt = "2026-12-22T00:00:00.000Z";
const now = Date.parse("2026-12-22T00:01:00.000Z");

function dependencies(overrides = {}) {
  const calls = [];
  return {
    calls,
    deps: {
      begin: async (id) => { calls.push(["begin", id]); return readyAt; },
      deleteVectors: async (id) => { calls.push(["vectors", id]); },
      finalize: async (id) => { calls.push(["finalize", id]); return true; },
      now: () => now,
      ...overrides,
    },
  };
}

test("rejects invalid repository IDs before any cleanup dependency is called", async () => {
  const { deps, calls } = dependencies();
  await assert.rejects(deleteRepositoryData("not-a-uuid", deps), TypeError);
  assert.deepEqual(calls, []);
});

test("maps a missing repository and leaves cleanup untouched", async () => {
  const { deps, calls } = dependencies({
    begin: async () => { throw new RepositoryDeletionNotFoundError(); },
  });
  await assert.rejects(deleteRepositoryData(repositoryId, deps), RepositoryDeletionNotFoundError);
  assert.deepEqual(calls, []);
});

test("deletes repository vectors before final database cascade and passes only the requested repository ID", async () => {
  const { deps, calls } = dependencies();
  await deleteRepositoryData(repositoryId, deps);
  assert.deepEqual(calls, [
    ["begin", repositoryId],
    ["vectors", repositoryId],
    ["finalize", repositoryId],
  ]);
});

test("normal repository deletion explicitly uses strong Qdrant ordering", async () => {
  const deletionService = await readFile(
    new URL("../src/services/repository/repository-deletion.ts", import.meta.url),
    "utf8"
  );
  const indexer = await readFile(
    new URL("../src/services/vector/batch-indexer.ts", import.meta.url),
    "utf8"
  );
  assert.match(deletionService, /deleteAllRepositoryCodeChunks\(repositoryId, "strong"\)/);
  assert.match(indexer, /filter: buildRepositoryDeletionFilter\(repositoryId\),\s*wait: true,\s*\.\.\.\(ordering \? \{ ordering \} : \{\}\)/);
});

test("preserves the deletion marker and supports retry after Qdrant cleanup failure", async () => {
  let vectorAttempts = 0;
  let finalizations = 0;
  const { deps } = dependencies({
    deleteVectors: async () => {
      vectorAttempts += 1;
      if (vectorAttempts === 1) throw new Error("private provider detail");
    },
    finalize: async () => { finalizations += 1; return true; },
  });
  await assert.rejects(deleteRepositoryData(repositoryId, deps), (error) =>
    error instanceof RepositoryDeletionFailure && error.stage === "vectors" && !error.message.includes("private provider detail")
  );
  assert.equal(finalizations, 0);
  await deleteRepositoryData(repositoryId, deps);
  assert.equal(vectorAttempts, 2);
  assert.equal(finalizations, 1);
});

test("retries scoped cleanup after vector cleanup succeeded but finalization failed", async () => {
  let vectorCalls = 0;
  let finalizeCalls = 0;
  const { deps } = dependencies({
    deleteVectors: async () => { vectorCalls += 1; },
    finalize: async () => { finalizeCalls += 1; return finalizeCalls > 1; },
  });
  await assert.rejects(deleteRepositoryData(repositoryId, deps), RepositoryDeletionPendingError);
  await deleteRepositoryData(repositoryId, deps);
  assert.equal(vectorCalls, 2);
  assert.equal(finalizeCalls, 2);
});

test("does not clean vectors or finalize while an ingestion lease is draining", async () => {
  let vectorCalls = 0;
  let finalizeCalls = 0;
  const { deps } = dependencies({
    begin: async () => "2026-12-22T00:02:00.000Z",
    deleteVectors: async () => { vectorCalls += 1; },
    finalize: async () => { finalizeCalls += 1; return true; },
  });
  await assert.rejects(deleteRepositoryData(repositoryId, deps), RepositoryDeletionPendingError);
  assert.equal(vectorCalls, 0);
  assert.equal(finalizeCalls, 0);
});

test("duplicate requests remain safe when both begin before either finalizes", async () => {
  let vectorCalls = 0;
  let finalizeCalls = 0;
  const { deps } = dependencies({
    deleteVectors: async (id) => { assert.equal(id, repositoryId); vectorCalls += 1; },
    finalize: async () => { finalizeCalls += 1; return true; },
  });
  await Promise.all([
    deleteRepositoryData(repositoryId, deps),
    deleteRepositoryData(repositoryId, deps),
  ]);
  assert.equal(vectorCalls, 2);
  assert.equal(finalizeCalls, 2);
});

test("Qdrant cleanup is repository-only and deletion migration gates ingestion mutations", async () => {
  const indexer = await readFile(new URL("../src/services/vector/batch-indexer.ts", import.meta.url), "utf8");
  const migration = await readFile(new URL("../supabase/migrations/20261222000100_safe_repository_deletion.sql", import.meta.url), "utf8");
  const writeFenceMigration = await readFile(new URL("../supabase/migrations/20261222000200_repository_vector_write_fence.sql", import.meta.url), "utf8");
  const recoveryMigration = await readFile(new URL("../supabase/future-migrations/20261222000300_repository_vector_write_recovery.sql", import.meta.url), "utf8");
  const batchIndexer = await readFile(new URL("../src/services/vector/batch-indexer.ts", import.meta.url), "utf8");
  const recoveryService = await readFile(new URL("../src/services/repository/repository-vector-write-recovery.ts", import.meta.url), "utf8");
  const ingestion = await readFile(new URL("../src/services/ingestion/repository-ingestion.ts", import.meta.url), "utf8");
  assert.match(indexer, /function buildRepositoryDeletionFilter\(repositoryId: string\)/);
  assert.match(indexer, /key: "repositoryId", match: \{ value: repositoryId \}/);
  assert.match(indexer, /deleteAllRepositoryCodeChunks[\s\S]*?filter: buildRepositoryDeletionFilter\(repositoryId\)/);
  assert.match(indexer, /timeout: 30/);
  assert.match(indexer, /wait: true,[\s\S]*?ordering: "strong"[\s\S]*?points/);
  assert.match(ingestion, /if \(isLeaseLost\(\)\) throw new Error\("Ingestion lease was lost before indexing a file batch"\)/);
  assert.match(migration, /begin_repository_deletion\(p_repository_id uuid\)/);
  assert.match(migration, /finalize_repository_deletion\(p_repository_id uuid\)/);
  assert.match(migration, /before insert or update on public\.ingestion_jobs/);
  assert.match(migration, /before insert or update on public\.ingestion_file_checkpoints/);
  assert.match(migration, /before insert or update on public\.structural_nodes/);
  assert.match(migration, /before insert or update on public\.structural_edges/);
  assert.match(migration, /before insert or update on public\.repository_active_generations/);
  assert.match(migration, /before insert or update on public\.ingestion_generation_cleanup/);
  assert.match(migration, /deletion_safe_after/);
  assert.match(migration, /set search_path = pg_catalog, public, pg_temp/);
  assert.match(migration, /owner to postgres/);
  assert.match(migration, /revoke execute on function public\.begin_repository_deletion\(uuid\) from public, anon, authenticated/);
  assert.match(migration, /grant execute on function public\.begin_repository_deletion\(uuid\) to service_role/);
  assert.match(migration, /grant execute on function public\.finalize_repository_deletion\(uuid\) to service_role/);
  assert.match(writeFenceMigration, /create table public\.repository_vector_write_registrations/);
  assert.match(writeFenceMigration, /for update/);
  assert.match(writeFenceMigration, /deletion_started is not null then return false/);
  assert.match(writeFenceMigration, /repository_vector_write_registrations[\s\S]*?then\s+return false/);
  assert.match(writeFenceMigration, /grant execute on function public\.register_repository_vector_write\(uuid, uuid\) to service_role/);
  assert.match(writeFenceMigration, /grant execute on function public\.settle_repository_vector_write\(uuid, uuid\) to service_role/);
  assert.match(writeFenceMigration, /enable row level security/);
  assert.match(writeFenceMigration, /set search_path = pg_catalog, public, pg_temp/g);
  assert.match(writeFenceMigration, /alter function public\.register_repository_vector_write\(uuid, uuid\) owner to postgres/);
  assert.match(writeFenceMigration, /revoke execute on function public\.register_repository_vector_write\(uuid, uuid\) from public, anon, authenticated/);
  assert.match(writeFenceMigration, /revoke all on table public\.repository_vector_write_registrations from public, anon, authenticated, service_role/);
  assert.match(recoveryMigration, /p_confirm_workers_stopped boolean/);
  assert.match(recoveryMigration, /p_confirm_qdrant_requests_drained boolean/);
  assert.match(recoveryMigration, /where repository_id = p_repository_id[\s\S]*?get diagnostics cleared_count = row_count/);
  assert.match(recoveryMigration, /alter function public\.recover_repository_vector_writes\(uuid, boolean, boolean\) owner to postgres/);
  assert.match(recoveryMigration, /grant execute on function public\.recover_repository_vector_writes\(uuid, boolean, boolean\) to service_role/);
  assert.match(recoveryMigration, /revoke execute on function public\.recover_repository_vector_writes\(uuid, boolean, boolean\) from public, anon, authenticated/);
  assert.match(recoveryMigration, /lease_expires_at > clock_timestamp\(\)/);
  assert.match(recoveryService, /deleteAllRepositoryCodeChunks\(repositoryId, "strong"\)/);
  assert.match(batchIndexer, /consistency: "all"/);
});

test("DELETE route validates IDs and maps missing, draining, and cleanup failures safely", async () => {
  const route = await readFile(new URL("../src/app/api/repositories/[id]/route.ts", import.meta.url), "utf8");
  assert.match(route, /export async function DELETE/);
  assert.match(route, /status: 400/);
  assert.match(route, /status: 404/);
  assert.match(route, /status: 409/);
  assert.match(route, /status: error\.stage === "vectors" \? 503 : 500/);
  assert.match(route, /deleteRepositoryData\(id\)/);
  assert.match(route, /isRepositoryDeletionAuthorized\(request, deletionToken\)/);
  assert.match(route, /REPOSITORY_DELETION_TOKEN/);
  assert.doesNotMatch(route, /request\.json\(|QDRANT_API_KEY|SUPABASE_SERVICE_ROLE_KEY/);
});

test("operator recovery route remains disabled in the initial release", async () => {
  const route = await readFile(new URL("../src/app/api/repositories/[id]/deletion/recover-vector-writes/route.ts", import.meta.url), "utf8");
  assert.match(route, /RECOVERY_ENABLED_FOR_INITIAL_RELEASE(?:: boolean)? = false/);
  assert.match(route, /Repository vector-write recovery is unavailable/);
  const migration = await readFile(new URL("../supabase/future-migrations/20261222000300_repository_vector_write_recovery.sql", import.meta.url), "utf8");
  assert.doesNotMatch(migration, /create table/);
});

test("dashboard exposes a confirmed, loading, and error-capable accessible deletion dialog", async () => {
  const component = await readFile(new URL("../src/components/dashboard/repository-list.tsx", import.meta.url), "utf8");
  assert.match(component, /Delete \$\{repo\.owner\}\/\$\{repo\.name\}/);
  assert.match(component, /showModal\(\)/);
  assert.match(component, /aria-describedby="delete-repository-description"/);
  assert.match(component, /does not delete the GitHub repository/);
  assert.match(component, /Deleting…/);
  assert.match(component, /role="alert"/);
  assert.match(component, /setDeletedIds\(\(current\) => new Set\(current\)\.add\(deleteTarget\.id\)\)/);
});
