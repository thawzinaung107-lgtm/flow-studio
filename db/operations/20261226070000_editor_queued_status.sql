-- Editor analysis queue: jobs wait as 'queued' when all worker slots are busy.
alter table public.editor_projects
  drop constraint if exists editor_projects_status_check;
alter table public.editor_projects
  add constraint editor_projects_status_check check (
    status in ('draft','uploaded','queued','analyzing','storyboard','generating','rendering','done','failed')
  );
