create table if not exists public.ingestion_jobs (
  id uuid primary key default gen_random_uuid(),
  repository_id uuid not null references public.repositories(id) on delete cascade,
  status text not null default 'pending'
    check (status in ('pending', 'processing', 'paused', 'failed', 'completed')),
  commit_sha text not null,
  generation_id uuid not null unique,
  discovered_files integer not null default 0 check (discovered_files >= 0),
  total_files integer not null default 0 check (total_files >= 0),
  completed_files integer not null default 0 check (completed_files >= 0),
  failed_files integer not null default 0 check (failed_files >= 0),
  extracted_chunks integer not null default 0 check (extracted_chunks >= 0),
  indexed_chunks integer not null default 0 check (indexed_chunks >= 0),
  last_error text,
  started_at timestamptz,
  updated_at timestamptz not null default now(),
  completed_at timestamptz,
  lease_token uuid,
  lease_expires_at timestamptz
);

alter table public.ingestion_jobs
  add constraint ingestion_jobs_repository_generation_unique
  unique (repository_id, generation_id);

create table if not exists public.repository_active_generations (
  repository_id uuid primary key references public.repositories(id) on delete cascade,
  generation_id uuid not null,
  activated_at timestamptz not null default now(),
  foreign key (repository_id, generation_id)
    references public.ingestion_jobs(repository_id, generation_id)
    deferrable initially deferred
);

create unique index if not exists ingestion_jobs_one_open_per_repository
  on public.ingestion_jobs(repository_id)
  where status in ('pending', 'processing', 'paused');

create index if not exists ingestion_jobs_repository_updated
  on public.ingestion_jobs(repository_id, updated_at desc);

create table if not exists public.ingestion_file_checkpoints (
  id uuid primary key default gen_random_uuid(),
  job_id uuid not null references public.ingestion_jobs(id) on delete cascade,
  file_path text not null,
  blob_sha text not null,
  file_hash text,
  status text not null default 'pending'
    check (status in ('pending', 'processing', 'completed', 'failed')),
  extracted_chunks integer not null default 0 check (extracted_chunks >= 0),
  indexed_chunks integer not null default 0 check (indexed_chunks >= 0),
  indexed_point_ids jsonb not null default '[]'::jsonb,
  error_stage text check (error_stage in ('fetch', 'parser', 'processing', 'embedding', 'indexing')),
  error_message text,
  attempts integer not null default 0 check (attempts >= 0),
  updated_at timestamptz not null default now(),
  completed_at timestamptz,
  unique (job_id, file_path)
);

create index if not exists ingestion_file_checkpoints_claim
  on public.ingestion_file_checkpoints(job_id, status, file_path);

create index if not exists ingestion_file_checkpoints_job_status
  on public.ingestion_file_checkpoints(job_id, status);

create table if not exists public.ingestion_generation_cleanup (
  id uuid primary key default gen_random_uuid(),
  repository_id uuid not null references public.repositories(id) on delete cascade,
  generation_id uuid,
  status text not null default 'pending'
    check (status in ('pending', 'processing', 'failed', 'completed')),
  attempts integer not null default 0 check (attempts >= 0),
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists ingestion_generation_cleanup_unique
  on public.ingestion_generation_cleanup(repository_id, generation_id)
  where generation_id is not null;
create unique index if not exists ingestion_generation_cleanup_legacy_unique
  on public.ingestion_generation_cleanup(repository_id)
  where generation_id is null;

create index if not exists ingestion_generation_cleanup_pending
  on public.ingestion_generation_cleanup(repository_id, status)
  where status <> 'completed';

create or replace function public.create_ingestion_job(
  p_repository_id uuid,
  p_commit_sha text,
  p_generation_id uuid,
  p_discovered_files integer,
  p_files jsonb
) returns uuid
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  new_job_id uuid;
  file_count integer;
begin
  if p_commit_sha is null or length(trim(p_commit_sha)) = 0 then
    raise exception 'commit SHA is required';
  end if;
  if jsonb_typeof(p_files) <> 'array' then
    raise exception 'file manifest must be a JSON array';
  end if;
  if p_discovered_files < 0 then
    raise exception 'discovered file count cannot be negative';
  end if;

  file_count := jsonb_array_length(p_files);
  insert into public.ingestion_jobs(repository_id, commit_sha, generation_id, discovered_files, total_files)
  values (p_repository_id, p_commit_sha, p_generation_id, p_discovered_files, file_count)
  returning id into new_job_id;

  insert into public.ingestion_file_checkpoints(job_id, file_path, blob_sha)
  select new_job_id, manifest.file_path, manifest.blob_sha
  from jsonb_to_recordset(p_files) as manifest(file_path text, blob_sha text);

  insert into public.ingestion_generation_cleanup(repository_id, generation_id)
  select p_repository_id, generation_id
  from public.ingestion_jobs
  where repository_id = p_repository_id
    and status = 'failed'
    and generation_id <> p_generation_id
  on conflict do nothing;

  return new_job_id;
end;
$$;

create or replace function public.claim_ingestion_job(
  p_job_id uuid,
  p_lease_token uuid,
  p_lease_seconds integer default 180
) returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  claimed_id uuid;
begin
  if p_lease_seconds < 30 or p_lease_seconds > 3600 then
    raise exception 'lease duration must be between 30 and 3600 seconds';
  end if;

  update public.ingestion_jobs
  set status = 'processing',
      lease_token = p_lease_token,
      lease_expires_at = clock_timestamp() + make_interval(secs => p_lease_seconds),
      started_at = coalesce(started_at, now()),
      completed_at = null,
      last_error = null,
      updated_at = now()
  where id = p_job_id
    and (
      status in ('pending', 'paused', 'failed')
      or (status = 'processing' and (lease_expires_at is null or lease_expires_at <= clock_timestamp()))
    )
  returning id into claimed_id;

  if claimed_id is null then
    return false;
  end if;

  update public.repositories
  set status = 'processing'
  where id = (select repository_id from public.ingestion_jobs where id = p_job_id);

  update public.ingestion_file_checkpoints
  set status = 'pending',
      file_hash = null,
      extracted_chunks = 0,
      indexed_chunks = 0,
      indexed_point_ids = '[]'::jsonb,
      error_stage = null,
      error_message = null,
      updated_at = now()
  where job_id = p_job_id and status in ('failed', 'processing');

  update public.ingestion_jobs
  set completed_files = (select count(*) from public.ingestion_file_checkpoints where job_id = p_job_id and status = 'completed'),
      failed_files = 0,
      extracted_chunks = coalesce((select sum(extracted_chunks) from public.ingestion_file_checkpoints where job_id = p_job_id and status = 'completed'), 0),
      indexed_chunks = coalesce((select sum(indexed_chunks) from public.ingestion_file_checkpoints where job_id = p_job_id and status = 'completed'), 0)
  where id = p_job_id;

  return true;
end;
$$;

create or replace function public.renew_ingestion_job_lease(
  p_job_id uuid,
  p_lease_token uuid,
  p_lease_seconds integer default 180
) returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  renewed_id uuid;
begin
  if p_lease_seconds < 30 or p_lease_seconds > 3600 then
    raise exception 'lease duration must be between 30 and 3600 seconds';
  end if;
  update public.ingestion_jobs
  set lease_expires_at = clock_timestamp() + make_interval(secs => p_lease_seconds), updated_at = now()
  where id = p_job_id and status = 'processing' and lease_token = p_lease_token
    and lease_expires_at > clock_timestamp()
  returning id into renewed_id;
  return renewed_id is not null;
end;
$$;

create or replace function public.claim_next_ingestion_file(
  p_job_id uuid,
  p_lease_token uuid
) returns setof public.ingestion_file_checkpoints
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  job_row public.ingestion_jobs%rowtype;
begin
  select * into job_row from public.ingestion_jobs where id = p_job_id for share;
  if not found or job_row.status <> 'processing'
     or job_row.lease_token <> p_lease_token
     or job_row.lease_expires_at is null
     or job_row.lease_expires_at <= clock_timestamp() then
    raise exception 'ingestion job lease is not active';
  end if;

  return query
  with candidate as (
    select id
    from public.ingestion_file_checkpoints
    where job_id = p_job_id and status = 'pending'
    order by file_path
    for update skip locked
    limit 1
  )
  update public.ingestion_file_checkpoints checkpoint
  set status = 'processing', attempts = attempts + 1,
      error_stage = null, error_message = null,
      updated_at = now(), completed_at = null
  from candidate
  where checkpoint.id = candidate.id
  returning checkpoint.*;
end;
$$;

create or replace function public.complete_ingestion_file(
  p_job_id uuid,
  p_checkpoint_id uuid,
  p_lease_token uuid,
  p_file_hash text,
  p_extracted_chunks integer,
  p_indexed_chunks integer,
  p_indexed_point_ids jsonb
) returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  changed integer;
  job_row public.ingestion_jobs%rowtype;
begin
  select * into job_row from public.ingestion_jobs where id = p_job_id for update;
  if not found or job_row.status <> 'processing'
     or job_row.lease_token <> p_lease_token
     or job_row.lease_expires_at is null
     or job_row.lease_expires_at <= clock_timestamp() then
    return false;
  end if;
  if p_extracted_chunks <> p_indexed_chunks
     or jsonb_array_length(p_indexed_point_ids) <> p_indexed_chunks then
    raise exception 'indexed and extracted file counts do not match';
  end if;

  update public.ingestion_file_checkpoints
  set status = 'completed', file_hash = p_file_hash,
      extracted_chunks = p_extracted_chunks,
      indexed_chunks = p_indexed_chunks,
      indexed_point_ids = p_indexed_point_ids,
      error_stage = null, error_message = null,
      updated_at = now(), completed_at = now()
  where id = p_checkpoint_id and job_id = p_job_id and status = 'processing';
  get diagnostics changed = row_count;
  if changed = 0 then
    return exists (
      select 1 from public.ingestion_file_checkpoints
      where id = p_checkpoint_id and job_id = p_job_id and status = 'completed'
        and file_hash = p_file_hash and extracted_chunks = p_extracted_chunks
        and indexed_chunks = p_indexed_chunks and indexed_point_ids = p_indexed_point_ids
    );
  end if;

  update public.ingestion_jobs
  set completed_files = (select count(*) from public.ingestion_file_checkpoints where job_id = p_job_id and status = 'completed'),
      failed_files = (select count(*) from public.ingestion_file_checkpoints where job_id = p_job_id and status = 'failed'),
      extracted_chunks = coalesce((select sum(extracted_chunks) from public.ingestion_file_checkpoints where job_id = p_job_id and status in ('completed', 'failed')), 0),
      indexed_chunks = coalesce((select sum(indexed_chunks) from public.ingestion_file_checkpoints where job_id = p_job_id and status in ('completed', 'failed')), 0),
      updated_at = now()
  where id = p_job_id;
  return true;
end;
$$;

create or replace function public.fail_ingestion_file(
  p_job_id uuid,
  p_checkpoint_id uuid,
  p_lease_token uuid,
  p_error_stage text,
  p_error_message text,
  p_extracted_chunks integer,
  p_indexed_chunks integer,
  p_file_hash text,
  p_indexed_point_ids jsonb
) returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  changed integer;
  job_row public.ingestion_jobs%rowtype;
begin
  select * into job_row from public.ingestion_jobs where id = p_job_id for update;
  if not found or job_row.status <> 'processing'
     or job_row.lease_token <> p_lease_token
     or job_row.lease_expires_at is null
     or job_row.lease_expires_at <= clock_timestamp() then
    return false;
  end if;
  update public.ingestion_file_checkpoints
  set status = 'failed', error_stage = p_error_stage,
      error_message = left(p_error_message, 2000),
      file_hash = p_file_hash,
      extracted_chunks = p_extracted_chunks,
      indexed_chunks = p_indexed_chunks,
      indexed_point_ids = p_indexed_point_ids,
      updated_at = now(), completed_at = null
  where id = p_checkpoint_id and job_id = p_job_id and status = 'processing';
  get diagnostics changed = row_count;
  if changed = 0 then
    return exists (
      select 1 from public.ingestion_file_checkpoints
      where id = p_checkpoint_id and job_id = p_job_id and status = 'failed'
        and error_stage = p_error_stage and error_message = left(p_error_message, 2000)
    );
  end if;

  update public.ingestion_jobs
  set failed_files = (select count(*) from public.ingestion_file_checkpoints where job_id = p_job_id and status = 'failed'),
      extracted_chunks = coalesce((select sum(extracted_chunks) from public.ingestion_file_checkpoints where job_id = p_job_id and status in ('completed', 'failed')), 0),
      indexed_chunks = coalesce((select sum(indexed_chunks) from public.ingestion_file_checkpoints where job_id = p_job_id and status in ('completed', 'failed')), 0),
      updated_at = now()
  where id = p_job_id;
  return true;
end;
$$;

create or replace function public.reset_ingestion_file_checkpoint(
  p_job_id uuid,
  p_checkpoint_id uuid,
  p_lease_token uuid
) returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  changed integer;
  job_row public.ingestion_jobs%rowtype;
begin
  select * into job_row from public.ingestion_jobs where id = p_job_id for update;
  if not found or job_row.status <> 'processing'
     or job_row.lease_token <> p_lease_token
     or job_row.lease_expires_at is null
     or job_row.lease_expires_at <= clock_timestamp() then return false; end if;
  update public.ingestion_file_checkpoints
  set status = 'pending', file_hash = null, extracted_chunks = 0, indexed_chunks = 0,
      indexed_point_ids = '[]'::jsonb, error_stage = null, error_message = null,
      updated_at = now(), completed_at = null
  where id = p_checkpoint_id and job_id = p_job_id and status = 'completed';
  get diagnostics changed = row_count;
  if changed > 0 then
    update public.ingestion_jobs
    set completed_files = (select count(*) from public.ingestion_file_checkpoints where job_id = p_job_id and status = 'completed'),
        failed_files = (select count(*) from public.ingestion_file_checkpoints where job_id = p_job_id and status = 'failed'),
        extracted_chunks = coalesce((select sum(extracted_chunks) from public.ingestion_file_checkpoints where job_id = p_job_id and status in ('completed', 'failed')), 0),
        indexed_chunks = coalesce((select sum(indexed_chunks) from public.ingestion_file_checkpoints where job_id = p_job_id and status in ('completed', 'failed')), 0),
        updated_at = now()
    where id = p_job_id;
  end if;
  return changed > 0;
end;
$$;

create or replace function public.activate_ingestion_generation(
  p_job_id uuid,
  p_lease_token uuid
) returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  job_row public.ingestion_jobs%rowtype;
  all_completed boolean;
  total_extracted integer;
  total_indexed integer;
  old_generation uuid;
begin
  select * into job_row from public.ingestion_jobs where id = p_job_id for update;
  if not found or job_row.status <> 'processing'
     or job_row.lease_token <> p_lease_token
     or job_row.lease_expires_at is null
     or job_row.lease_expires_at <= clock_timestamp() then return false; end if;

  select count(*) = job_row.total_files
      and count(*) filter (where status = 'completed') = job_row.total_files,
    coalesce(sum(extracted_chunks), 0), coalesce(sum(indexed_chunks), 0)
  into all_completed, total_extracted, total_indexed
  from public.ingestion_file_checkpoints where job_id = p_job_id;

  if not all_completed
     or total_extracted <> total_indexed
     or total_extracted <> job_row.extracted_chunks
     or total_indexed <> job_row.indexed_chunks
     or exists (
       select 1 from public.ingestion_file_checkpoints
       where job_id = p_job_id and status = 'completed'
         and (extracted_chunks <> indexed_chunks
           or jsonb_array_length(indexed_point_ids) <> indexed_chunks)
     ) or (select count(*) from (
       select distinct point_id.value
       from public.ingestion_file_checkpoints checkpoint
       cross join lateral jsonb_array_elements_text(checkpoint.indexed_point_ids) point_id(value)
       where checkpoint.job_id = p_job_id and checkpoint.status = 'completed'
     ) distinct_ids) <> total_indexed then
    return false;
  end if;

  perform 1 from public.repositories where id = job_row.repository_id for update;
  if not found then return false; end if;

  select generation_id into old_generation
  from public.repository_active_generations
  where repository_id = job_row.repository_id
  for update;

  insert into public.ingestion_generation_cleanup(repository_id, generation_id)
  select job_row.repository_id, old_generation
  where old_generation is distinct from job_row.generation_id
  on conflict do nothing;

  insert into public.repository_active_generations(repository_id, generation_id, activated_at)
  values (job_row.repository_id, job_row.generation_id, now())
  on conflict (repository_id) do update
    set generation_id = excluded.generation_id, activated_at = excluded.activated_at;

  update public.repositories set status = 'completed' where id = job_row.repository_id;

  update public.ingestion_jobs
  set status = 'completed', completed_files = total_files, failed_files = 0,
      extracted_chunks = total_extracted, indexed_chunks = total_indexed,
      completed_at = now(), updated_at = now(), lease_token = null, lease_expires_at = null
  where id = p_job_id;
  return true;
end;
$$;

create or replace function public.fail_ingestion_job(
  p_job_id uuid,
  p_lease_token uuid,
  p_error_message text
) returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  changed integer;
begin
  perform 1 from public.ingestion_jobs
  where id = p_job_id and status = 'processing'
    and lease_token = p_lease_token
    and lease_expires_at is not null
    and lease_expires_at > clock_timestamp()
  for update;
  if not found then return false; end if;
  update public.ingestion_jobs
  set status = 'failed', last_error = left(p_error_message, 2000),
      failed_files = (select count(*) from public.ingestion_file_checkpoints where job_id = p_job_id and status = 'failed'),
      updated_at = now(), lease_token = null, lease_expires_at = null
  where id = p_job_id and status = 'processing' and lease_token = p_lease_token
    and lease_expires_at > clock_timestamp();
  get diagnostics changed = row_count;
  if changed > 0 then
    update public.repositories
    set status = 'failed'
    where id = (select repository_id from public.ingestion_jobs where id = p_job_id);
  end if;
  return changed > 0;
end;
$$;

-- These functions run only through the server-side service_role client. The
-- migration owner retains ownership; SECURITY DEFINER search paths are fixed.
alter function public.create_ingestion_job(uuid, text, uuid, integer, jsonb) owner to postgres;
alter function public.claim_ingestion_job(uuid, uuid, integer) owner to postgres;
alter function public.renew_ingestion_job_lease(uuid, uuid, integer) owner to postgres;
alter function public.claim_next_ingestion_file(uuid, uuid) owner to postgres;
alter function public.complete_ingestion_file(uuid, uuid, uuid, text, integer, integer, jsonb) owner to postgres;
alter function public.fail_ingestion_file(uuid, uuid, uuid, text, text, integer, integer, text, jsonb) owner to postgres;
alter function public.reset_ingestion_file_checkpoint(uuid, uuid, uuid) owner to postgres;
alter function public.activate_ingestion_generation(uuid, uuid) owner to postgres;
alter function public.fail_ingestion_job(uuid, uuid, text) owner to postgres;

alter function public.create_ingestion_job(uuid, text, uuid, integer, jsonb) set search_path = pg_catalog, public, pg_temp;
alter function public.claim_ingestion_job(uuid, uuid, integer) set search_path = pg_catalog, public, pg_temp;
alter function public.renew_ingestion_job_lease(uuid, uuid, integer) set search_path = pg_catalog, public, pg_temp;
alter function public.claim_next_ingestion_file(uuid, uuid) set search_path = pg_catalog, public, pg_temp;
alter function public.complete_ingestion_file(uuid, uuid, uuid, text, integer, integer, jsonb) set search_path = pg_catalog, public, pg_temp;
alter function public.fail_ingestion_file(uuid, uuid, uuid, text, text, integer, integer, text, jsonb) set search_path = pg_catalog, public, pg_temp;
alter function public.reset_ingestion_file_checkpoint(uuid, uuid, uuid) set search_path = pg_catalog, public, pg_temp;
alter function public.activate_ingestion_generation(uuid, uuid) set search_path = pg_catalog, public, pg_temp;
alter function public.fail_ingestion_job(uuid, uuid, text) set search_path = pg_catalog, public, pg_temp;

alter table public.ingestion_jobs enable row level security;
alter table public.ingestion_file_checkpoints enable row level security;
alter table public.ingestion_generation_cleanup enable row level security;
alter table public.repository_active_generations enable row level security;
alter table public.ingestion_jobs owner to postgres;
alter table public.ingestion_file_checkpoints owner to postgres;
alter table public.ingestion_generation_cleanup owner to postgres;
alter table public.repository_active_generations owner to postgres;
revoke all on public.ingestion_jobs, public.ingestion_file_checkpoints,
  public.ingestion_generation_cleanup, public.repository_active_generations
  from public, anon, authenticated;
grant all on public.ingestion_jobs, public.ingestion_file_checkpoints,
  public.ingestion_generation_cleanup, public.repository_active_generations to service_role;

revoke execute on function public.create_ingestion_job(uuid, text, uuid, integer, jsonb) from public, anon, authenticated;
revoke execute on function public.claim_ingestion_job(uuid, uuid, integer) from public, anon, authenticated;
revoke execute on function public.renew_ingestion_job_lease(uuid, uuid, integer) from public, anon, authenticated;
revoke execute on function public.claim_next_ingestion_file(uuid, uuid) from public, anon, authenticated;
revoke execute on function public.complete_ingestion_file(uuid, uuid, uuid, text, integer, integer, jsonb) from public, anon, authenticated;
revoke execute on function public.fail_ingestion_file(uuid, uuid, uuid, text, text, integer, integer, text, jsonb) from public, anon, authenticated;
revoke execute on function public.reset_ingestion_file_checkpoint(uuid, uuid, uuid) from public, anon, authenticated;
revoke execute on function public.activate_ingestion_generation(uuid, uuid) from public, anon, authenticated;
revoke execute on function public.fail_ingestion_job(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.create_ingestion_job(uuid, text, uuid, integer, jsonb) to service_role;
grant execute on function public.claim_ingestion_job(uuid, uuid, integer) to service_role;
grant execute on function public.renew_ingestion_job_lease(uuid, uuid, integer) to service_role;
grant execute on function public.claim_next_ingestion_file(uuid, uuid) to service_role;
grant execute on function public.complete_ingestion_file(uuid, uuid, uuid, text, integer, integer, jsonb) to service_role;
grant execute on function public.fail_ingestion_file(uuid, uuid, uuid, text, text, integer, integer, text, jsonb) to service_role;
grant execute on function public.reset_ingestion_file_checkpoint(uuid, uuid, uuid) to service_role;
grant execute on function public.activate_ingestion_generation(uuid, uuid) to service_role;
grant execute on function public.fail_ingestion_job(uuid, uuid, text) to service_role;
