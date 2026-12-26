alter table public.repositories
  add column if not exists deletion_requested_at timestamptz,
  add column if not exists deletion_safe_after timestamptz;

create or replace function public.guard_repository_record_during_deletion()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
begin
  if old.deletion_requested_at is not null
     and (to_jsonb(new) - 'deletion_safe_after') is distinct from (to_jsonb(old) - 'deletion_safe_after') then
    raise exception 'repository deletion is in progress'
      using errcode = '55000';
  end if;
  return new;
end;
$$;

drop trigger if exists guard_repository_record_during_deletion on public.repositories;
create trigger guard_repository_record_during_deletion
before update on public.repositories
for each row execute function public.guard_repository_record_during_deletion();

create or replace function public.guard_repository_mutations_during_deletion()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  target_repository_id uuid;
  deletion_started timestamptz;
begin
  if tg_table_name = 'ingestion_file_checkpoints' then
    select repository_id into target_repository_id
    from public.ingestion_jobs where id = new.job_id;
  else
    target_repository_id := new.repository_id;
  end if;

  if target_repository_id is null then
    return new;
  end if;

  perform 1 from public.repositories where id = target_repository_id for update;
  if not found then
    return new;
  end if;

  select deletion_requested_at into deletion_started
  from public.repositories where id = target_repository_id;

  if deletion_started is not null then
    raise exception 'repository deletion is in progress'
      using errcode = '55000';
  end if;
  return new;
end;
$$;

drop trigger if exists guard_ingestion_jobs_during_repository_deletion on public.ingestion_jobs;
create trigger guard_ingestion_jobs_during_repository_deletion
before insert or update on public.ingestion_jobs
for each row execute function public.guard_repository_mutations_during_deletion();

drop trigger if exists guard_ingestion_checkpoints_during_repository_deletion on public.ingestion_file_checkpoints;
create trigger guard_ingestion_checkpoints_during_repository_deletion
before insert or update on public.ingestion_file_checkpoints
for each row execute function public.guard_repository_mutations_during_deletion();

drop trigger if exists guard_structural_nodes_during_repository_deletion on public.structural_nodes;
create trigger guard_structural_nodes_during_repository_deletion
before insert or update on public.structural_nodes
for each row execute function public.guard_repository_mutations_during_deletion();

drop trigger if exists guard_structural_edges_during_repository_deletion on public.structural_edges;
create trigger guard_structural_edges_during_repository_deletion
before insert or update on public.structural_edges
for each row execute function public.guard_repository_mutations_during_deletion();

drop trigger if exists guard_active_generation_during_repository_deletion on public.repository_active_generations;
create trigger guard_active_generation_during_repository_deletion
before insert or update on public.repository_active_generations
for each row execute function public.guard_repository_mutations_during_deletion();

drop trigger if exists guard_generation_cleanup_during_repository_deletion on public.ingestion_generation_cleanup;
create trigger guard_generation_cleanup_during_repository_deletion
before insert or update on public.ingestion_generation_cleanup
for each row execute function public.guard_repository_mutations_during_deletion();

create or replace function public.begin_repository_deletion(p_repository_id uuid)
returns timestamptz
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  requested_at timestamptz;
  current_safe_after timestamptz;
  active_lease_expiry timestamptz;
  has_processing_job boolean;
  next_safe_after timestamptz;
begin
  select deletion_requested_at, deletion_safe_after
  into requested_at, current_safe_after
  from public.repositories
  where id = p_repository_id
  for update;

  if not found then
    raise exception 'repository not found' using errcode = 'P0002';
  end if;

  select max(lease_expires_at) into active_lease_expiry
  from public.ingestion_jobs
  where repository_id = p_repository_id
    and status = 'processing'
    and lease_expires_at > clock_timestamp();

  select exists (
    select 1 from public.ingestion_jobs
    where repository_id = p_repository_id and status = 'processing'
  ) into has_processing_job;

  if requested_at is null then
    if active_lease_expiry is not null then
      next_safe_after := active_lease_expiry + interval '30 seconds';
    elsif has_processing_job then
      next_safe_after := clock_timestamp() + interval '30 seconds';
    else
      next_safe_after := clock_timestamp();
    end if;
  else
    next_safe_after := greatest(
      coalesce(current_safe_after, requested_at + interval '30 seconds'),
      coalesce(active_lease_expiry + interval '30 seconds', requested_at + interval '30 seconds')
    );
  end if;

  update public.repositories
  set deletion_requested_at = coalesce(deletion_requested_at, clock_timestamp()),
      deletion_safe_after = next_safe_after
  where id = p_repository_id;

  return next_safe_after;
end;
$$;

create or replace function public.finalize_repository_deletion(p_repository_id uuid)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  safe_after timestamptz;
begin
  select deletion_safe_after into safe_after
  from public.repositories
  where id = p_repository_id and deletion_requested_at is not null
  for update;

  if not found then
    if not exists (select 1 from public.repositories where id = p_repository_id) then
      return true;
    end if;
    raise exception 'repository deletion was not requested' using errcode = 'P0002';
  end if;
  if safe_after is null or safe_after > clock_timestamp() or exists (
    select 1 from public.ingestion_jobs
    where repository_id = p_repository_id
      and status = 'processing'
      and lease_expires_at > clock_timestamp()
  ) then
    return false;
  end if;

  delete from public.repositories where id = p_repository_id;
  return true;
end;
$$;

alter function public.guard_repository_mutations_during_deletion() owner to postgres;
alter function public.guard_repository_record_during_deletion() owner to postgres;
alter function public.begin_repository_deletion(uuid) owner to postgres;
alter function public.finalize_repository_deletion(uuid) owner to postgres;

revoke execute on function public.guard_repository_mutations_during_deletion() from public, anon, authenticated;
revoke execute on function public.guard_repository_record_during_deletion() from public, anon, authenticated;
revoke execute on function public.begin_repository_deletion(uuid) from public, anon, authenticated;
revoke execute on function public.finalize_repository_deletion(uuid) from public, anon, authenticated;
grant execute on function public.begin_repository_deletion(uuid) to service_role;
grant execute on function public.finalize_repository_deletion(uuid) to service_role;
