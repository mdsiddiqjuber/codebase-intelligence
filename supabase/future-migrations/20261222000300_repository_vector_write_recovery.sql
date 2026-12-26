create or replace function public.assert_repository_vector_write_recovery(
  p_repository_id uuid,
  p_confirm_workers_stopped boolean,
  p_confirm_qdrant_requests_drained boolean
)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  deletion_started timestamptz;
begin
  if p_confirm_workers_stopped is distinct from true
     or p_confirm_qdrant_requests_drained is distinct from true then
    raise exception 'operator quiescence confirmation is required' using errcode = '42501';
  end if;

  select deletion_requested_at into deletion_started
  from public.repositories where id = p_repository_id for update;
  if not found then raise exception 'repository not found' using errcode = 'P0002'; end if;
  if deletion_started is null then
    raise exception 'repository deletion has not started' using errcode = '55000';
  end if;
  if exists (
    select 1 from public.ingestion_jobs
    where repository_id = p_repository_id
      and status = 'processing'
      and lease_expires_at > clock_timestamp()
  ) then
    raise exception 'repository has an active ingestion lease' using errcode = '55000';
  end if;
  return true;
end;
$$;

create or replace function public.recover_repository_vector_writes(
  p_repository_id uuid,
  p_confirm_workers_stopped boolean,
  p_confirm_qdrant_requests_drained boolean
)
returns bigint
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  deletion_started timestamptz;
  cleared_count bigint;
begin
  if p_confirm_workers_stopped is distinct from true
     or p_confirm_qdrant_requests_drained is distinct from true then
    raise exception 'operator quiescence confirmation is required' using errcode = '42501';
  end if;

  select deletion_requested_at into deletion_started
  from public.repositories where id = p_repository_id for update;
  if not found then raise exception 'repository not found' using errcode = 'P0002'; end if;
  if deletion_started is null then
    raise exception 'repository deletion has not started' using errcode = '55000';
  end if;
  if exists (
    select 1 from public.ingestion_jobs
    where repository_id = p_repository_id
      and status = 'processing'
      and lease_expires_at > clock_timestamp()
  ) then
    raise exception 'repository has an active ingestion lease' using errcode = '55000';
  end if;

  delete from public.repository_vector_write_registrations
  where repository_id = p_repository_id;
  get diagnostics cleared_count = row_count;
  return cleared_count;
end;
$$;

alter table public.repository_vector_write_registrations owner to postgres;
alter function public.assert_repository_vector_write_recovery(uuid, boolean, boolean) owner to postgres;
alter function public.recover_repository_vector_writes(uuid, boolean, boolean) owner to postgres;

revoke execute on function public.assert_repository_vector_write_recovery(uuid, boolean, boolean) from public, anon, authenticated;
revoke execute on function public.recover_repository_vector_writes(uuid, boolean, boolean) from public, anon, authenticated;
grant execute on function public.assert_repository_vector_write_recovery(uuid, boolean, boolean) to service_role;
grant execute on function public.recover_repository_vector_writes(uuid, boolean, boolean) to service_role;
