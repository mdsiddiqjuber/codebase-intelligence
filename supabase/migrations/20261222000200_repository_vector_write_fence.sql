create table public.repository_vector_write_registrations (
  write_id uuid primary key,
  repository_id uuid not null references public.repositories(id) on delete cascade,
  registered_at timestamptz not null default clock_timestamp()
);

create index repository_vector_write_registrations_repository_idx
  on public.repository_vector_write_registrations(repository_id);

alter table public.repository_vector_write_registrations enable row level security;
revoke all on table public.repository_vector_write_registrations from public, anon, authenticated, service_role;

create or replace function public.register_repository_vector_write(p_repository_id uuid, p_write_id uuid)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  deletion_started timestamptz;
begin
  select deletion_requested_at into deletion_started
  from public.repositories where id = p_repository_id for update;
  if not found or deletion_started is not null then return false; end if;

  insert into public.repository_vector_write_registrations(write_id, repository_id)
  values (p_write_id, p_repository_id);
  return true;
end;
$$;

create or replace function public.settle_repository_vector_write(p_repository_id uuid, p_write_id uuid)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
begin
  delete from public.repository_vector_write_registrations
  where repository_id = p_repository_id and write_id = p_write_id;
  return true;
end;
$$;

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
  has_vector_writes boolean;
  next_safe_after timestamptz;
begin
  select deletion_requested_at, deletion_safe_after into requested_at, current_safe_after
  from public.repositories where id = p_repository_id for update;
  if not found then raise exception 'repository not found' using errcode = 'P0002'; end if;

  select max(lease_expires_at) into active_lease_expiry
  from public.ingestion_jobs
  where repository_id = p_repository_id and status = 'processing'
    and lease_expires_at > clock_timestamp();
  select exists (select 1 from public.ingestion_jobs
    where repository_id = p_repository_id and status = 'processing') into has_processing_job;
  select exists (select 1 from public.repository_vector_write_registrations
    where repository_id = p_repository_id) into has_vector_writes;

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
  if has_vector_writes then
    next_safe_after := greatest(next_safe_after, clock_timestamp() + interval '5 seconds');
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
  from public.repositories where id = p_repository_id and deletion_requested_at is not null for update;
  if not found then
    if not exists (select 1 from public.repositories where id = p_repository_id) then return true; end if;
    raise exception 'repository deletion was not requested' using errcode = 'P0002';
  end if;

  if safe_after is null or safe_after > clock_timestamp()
     or exists (select 1 from public.ingestion_jobs
       where repository_id = p_repository_id and status = 'processing'
         and lease_expires_at > clock_timestamp())
     or exists (select 1 from public.repository_vector_write_registrations
       where repository_id = p_repository_id) then
    return false;
  end if;
  delete from public.repositories where id = p_repository_id;
  return true;
end;
$$;

alter function public.register_repository_vector_write(uuid, uuid) owner to postgres;
alter function public.settle_repository_vector_write(uuid, uuid) owner to postgres;
alter function public.begin_repository_deletion(uuid) owner to postgres;
alter function public.finalize_repository_deletion(uuid) owner to postgres;

revoke execute on function public.register_repository_vector_write(uuid, uuid) from public, anon, authenticated;
revoke execute on function public.settle_repository_vector_write(uuid, uuid) from public, anon, authenticated;
revoke execute on function public.begin_repository_deletion(uuid) from public, anon, authenticated;
revoke execute on function public.finalize_repository_deletion(uuid) from public, anon, authenticated;
grant execute on function public.register_repository_vector_write(uuid, uuid) to service_role;
grant execute on function public.settle_repository_vector_write(uuid, uuid) to service_role;
grant execute on function public.begin_repository_deletion(uuid) to service_role;
grant execute on function public.finalize_repository_deletion(uuid) to service_role;
