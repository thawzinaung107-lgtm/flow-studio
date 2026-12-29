-- Service-only, per-attempt opt-in. The normal export path leaves it null.
alter table public.editor_render_workers
  add column if not exists preview_scene integer check (preview_scene between 1 and 60);
