-- Audio-Driven Video Editor projects (2026-12-26).
-- One row per editor project; media files live in R2 under <user_id>/editor/<project_id>/...
-- Credits are never touched here; analysis/generation/render charge through their own paths.
create table if not exists public.editor_projects (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  title text not null default 'Untitled video',
  style text not null,
  custom_style text,
  aspect_ratio text not null default '9:16',
  brand_color text,
  audio_path text,
  audio_name text,
  audio_mime text,
  audio_bytes bigint,
  audio_seconds numeric,
  logo_path text,
  reference_paths jsonb not null default '[]'::jsonb,
  status text not null default 'draft'
    check (status in ('draft','uploaded','analyzing','storyboard','generating','rendering','done','failed')),
  transcript jsonb,
  storyboard jsonb,
  result_path text,
  error_message text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists editor_projects_user_created_idx
  on public.editor_projects (user_id, created_at desc);

alter table public.editor_projects enable row level security;

drop policy if exists "editor_projects owner all" on public.editor_projects;
create policy "editor_projects owner all"
  on public.editor_projects
  for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);
