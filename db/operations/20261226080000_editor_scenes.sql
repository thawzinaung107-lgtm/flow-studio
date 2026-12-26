alter table public.editor_projects
  add column if not exists scene_mode text check (scene_mode in ('image','video')),
  add column if not exists scene_jobs jsonb;
