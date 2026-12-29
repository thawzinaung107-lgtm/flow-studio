-- Private handoff between cPanel processes. No signed URLs or provider credentials.
create table if not exists public.editor_render_workers (
  attempt_id uuid primary key,
  project_id uuid not null,
  user_id uuid not null,
  revision text not null,
  phase text not null default 'queued' check (phase in ('queued','starting','running')),
  sandbox_name text,
  process_name text,
  created_at timestamptz not null default now(),
  heartbeat_at timestamptz,
  activity_at timestamptz,
  unique(project_id, revision)
);
alter table public.editor_render_workers enable row level security;
revoke all on public.editor_render_workers from public, anon, authenticated;
grant select, insert, update, delete on public.editor_render_workers to service_role;
