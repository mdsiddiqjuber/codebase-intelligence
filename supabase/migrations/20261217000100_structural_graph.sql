create table if not exists public.structural_nodes (
  id uuid primary key default gen_random_uuid(),
  repository_id uuid not null references public.repositories(id) on delete cascade,
  generation_id uuid not null,
  node_type text not null
    check (node_type in ('file', 'function', 'class', 'method', 'interface', 'type', 'enum')),
  name text not null,
  qualified_name text,
  file_path text not null,
  start_line integer not null check (start_line >= 1),
  end_line integer not null check (end_line >= start_line),
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  foreign key (repository_id, generation_id)
    references public.ingestion_jobs(repository_id, generation_id)
    on delete cascade,
  unique (repository_id, generation_id, node_type, file_path, name, start_line, end_line)
);

create index if not exists structural_nodes_repo_gen_file
  on public.structural_nodes(repository_id, generation_id, file_path);

create index if not exists structural_nodes_repo_gen_type_name
  on public.structural_nodes(repository_id, generation_id, node_type, name);

create table if not exists public.structural_edges (
  id uuid primary key default gen_random_uuid(),
  repository_id uuid not null references public.repositories(id) on delete cascade,
  generation_id uuid not null,
  source_node_id uuid not null references public.structural_nodes(id) on delete cascade,
  target_node_id uuid not null references public.structural_nodes(id) on delete cascade,
  relationship_type text not null
    check (relationship_type in ('IMPORTS', 'CONTAINS', 'CALLS', 'REFERENCES')),
  source_file_path text not null,
  start_line integer not null check (start_line >= 1),
  end_line integer not null check (end_line >= start_line),
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  foreign key (repository_id, generation_id)
    references public.ingestion_jobs(repository_id, generation_id)
    on delete cascade,
  unique (repository_id, generation_id, source_node_id, target_node_id, relationship_type, source_file_path, start_line, end_line)
);

create index if not exists structural_edges_repo_gen_source
  on public.structural_edges(repository_id, generation_id, source_node_id, relationship_type);

create index if not exists structural_edges_repo_gen_target
  on public.structural_edges(repository_id, generation_id, target_node_id, relationship_type);

create index if not exists structural_edges_repo_gen_file
  on public.structural_edges(repository_id, generation_id, source_file_path);

alter table public.structural_nodes enable row level security;
alter table public.structural_edges enable row level security;
alter table public.structural_nodes owner to postgres;
alter table public.structural_edges owner to postgres;

revoke all on public.structural_nodes, public.structural_edges
  from public, anon, authenticated;
grant all on public.structural_nodes, public.structural_edges
  to service_role;
