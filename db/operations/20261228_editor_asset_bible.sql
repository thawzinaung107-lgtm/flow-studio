alter table public.editor_projects add column if not exists assets jsonb not null default '[]'::jsonb;
alter table public.editor_projects add column if not exists script_draft text;

do $$
begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.editor_projects'::regclass
                 and conname = 'editor_projects_assets_array') then
    alter table public.editor_projects add constraint editor_projects_assets_array
      check (jsonb_typeof(assets) = 'array');
  end if;
  if not exists (select 1 from pg_constraint where conrelid = 'public.editor_projects'::regclass
                 and conname = 'editor_projects_script_draft_length') then
    alter table public.editor_projects add constraint editor_projects_script_draft_length
      check (script_draft is null or char_length(script_draft) <= 20000);
  end if;
end $$;

-- The daily input cleanup and manual delete both use this predicate. Keep a
-- reference while its owner has it attached, even between generation runs.
create or replace function public.video_input_in_use(_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.jobs j
    where j.status in ('queued', 'dispatching', 'running', 'needs_review')
      and (j.provider_inputs -> 'images') ? _id::text
  ) or exists (
    select 1 from public.video_inputs vi
    join public.editor_projects ep on ep.user_id = vi.user_id
    where vi.id = _id and ep.assets @> jsonb_build_array(jsonb_build_object('imageInputId', _id::text))
  )
$$;
revoke all on function public.video_input_in_use(uuid) from public, anon, authenticated;
grant execute on function public.video_input_in_use(uuid) to service_role;

notify pgrst, 'reload schema';
