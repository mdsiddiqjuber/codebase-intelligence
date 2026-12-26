import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const migration = await readFile(
  new URL("../supabase/migrations/20261213000100_resumable_ingestion.sql", import.meta.url),
  "utf8"
);
const search = await readFile(new URL("../src/services/vector/search.ts", import.meta.url), "utf8");
const chunker = await readFile(new URL("../src/services/parser/code-chunker.ts", import.meta.url), "utf8");
const indexer = await readFile(new URL("../src/services/vector/batch-indexer.ts", import.meta.url), "utf8");
const ingestion = await readFile(new URL("../src/services/ingestion/repository-ingestion.ts", import.meta.url), "utf8");
const admin = await readFile(new URL("../src/lib/supabase/admin.ts", import.meta.url), "utf8");
const checkpoints = await readFile(new URL("../src/services/ingestion/checkpoint-store.ts", import.meta.url), "utf8");
const queryTestRoute = await readFile(new URL("../src/app/api/test-qdrant-query/route.ts", import.meta.url), "utf8");

test("privileged ingestion RPCs and tables are server-role only", () => {
  const functions = [...migration.matchAll(/create or replace function public\.(\w+)\(/g)]
    .map((match) => match[1]);
  assert.ok(functions.length >= 9);
  for (const name of functions) {
    assert.match(migration, new RegExp(`revoke execute on function public\\.${name}\\(`));
    assert.match(migration, new RegExp(`grant execute on function public\\.${name}\\([^;]*\\) to service_role;`));
    const start = migration.indexOf(`function public.${name}`);
    const end = migration.indexOf("$$;", start);
    assert.match(migration.slice(start, end), /set search_path = pg_catalog, public, pg_temp/);
  }
  assert.match(migration, /enable row level security/g);
  assert.match(migration, /from public, anon, authenticated/);
  assert.match(migration, /grant all on public\.ingestion_jobs[\s\S]*?to service_role/);
  assert.match(admin, /import "server-only"/);
  assert.match(admin, /SUPABASE_SERVICE_ROLE_KEY/);
  assert.match(admin, /Missing required server-side Supabase environment variables/);
  assert.doesNotMatch(admin, /NEXT_PUBLIC_SUPABASE_SERVICE_ROLE_KEY/);
});

test("generation is part of deterministic point identity and payload", () => {
  assert.match(chunker, /context\.generationId \? \[context\.generationId\] : \[\]/);
  assert.match(indexer, /generationId: chunk\.generationId/);
  assert.match(ingestion, /const generationId = \(await getIngestionJob\(jobId\)\)\.generation_id/);
  assert.match(ingestion, /processCheckpoint\(repository, checkpoint, leaseToken, generationId, isLeaseLost\)/);
});

test("semantic search filters by repository and active generation", () => {
  assert.match(search, /getActiveRepositoryGeneration\(repositoryId\)/);
  assert.match(search, /key: "repositoryId"/);
  assert.match(search, /key: "generationId"/);
  assert.match(search, /is_empty: \{ key: "generationId" \}/);
  assert.match(queryTestRoute, /repositoryId: "[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}"/i);
});

test("lease transitions serialize on the job and reject expired ownership", () => {
  for (const functionName of [
    "claim_next_ingestion_file",
    "complete_ingestion_file",
    "fail_ingestion_file",
    "reset_ingestion_file_checkpoint",
    "activate_ingestion_generation",
  ]) {
    const start = migration.indexOf(`function public.${functionName}`);
    const end = migration.indexOf("$$;", start);
    const body = migration.slice(start, end);
    assert.match(body, /lease_token <> p_lease_token/);
    assert.match(body, /lease_expires_at is null/);
    assert.match(body, /clock_timestamp\(\)/);
    if (functionName !== "claim_next_ingestion_file") assert.match(body, /for update/);
  }
  assert.match(migration, /renew_ingestion_job_lease[\s\S]*?lease_expires_at > clock_timestamp\(\)/);
});

test("activation verifies checkpoints, switches generation, and queues isolated cleanup atomically", () => {
  const start = migration.indexOf("function public.activate_ingestion_generation");
  const end = migration.indexOf("$$;", start);
  const body = migration.slice(start, end);
  assert.match(body, /count\(\*\) filter \(where status = 'completed'\)/);
  assert.match(body, /select distinct point_id\.value/);
  assert.match(body, /insert into public\.ingestion_generation_cleanup/);
  assert.match(body, /insert into public\.repository_active_generations/);
  assert.match(body, /set status = 'completed'/);
  assert.match(body, /set generation_id = excluded\.generation_id/);
  assert.doesNotMatch(body, /delete from/);
  assert.match(indexer, /key: "repositoryId"/);
  assert.match(indexer, /key: "generationId"/);
  assert.match(ingestion, /await activateIngestionGeneration\(jobId, leaseToken\)/);
  assert.match(ingestion, /await deleteRepositoryGeneration\(repositoryId, cleanup\.generation_id\)/);
  assert.match(ingestion, /cleanup\.generation_id === activeGenerationId/);
  const failureStart = migration.indexOf("function public.fail_ingestion_job");
  const failureEnd = migration.indexOf("$$;", failureStart);
  assert.doesNotMatch(migration.slice(failureStart, failureEnd), /repository_active_generations/);
});

test("retired-generation cleanup is idempotently retryable after partial failure", () => {
  assert.match(indexer, /key: "repositoryId"/);
  assert.match(indexer, /generationId\s*\?\s*\{ key: "generationId"/);
  assert.match(indexer, /is_empty: \{ key: "generationId" \}/);
  assert.match(checkpoints, /\.neq\("status", "completed"\)/);
  assert.match(ingestion, /await failGenerationCleanup\(/);
  assert.match(indexer, /getRepositoryPointIds\(repositoryId, generationId\)/);
  assert.match(indexer, /A repository reindex batch cannot contain multiple generations/);
  assert.match(indexer, /Cannot prune points from the active repository generation/);
});

test("collection setup occurs after a job has been claimed", () => {
  const claim = ingestion.indexOf("claimIngestionJob(jobId, leaseToken)");
  const collection = ingestion.indexOf("await ensureCodeCollection()", claim);
  assert.ok(claim >= 0 && collection > claim);
});
