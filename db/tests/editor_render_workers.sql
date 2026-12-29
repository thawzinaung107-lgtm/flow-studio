begin;
do $$
declare k uuid := gen_random_uuid(); p uuid := gen_random_uuid(); u uuid := gen_random_uuid();
begin
  if not (select relrowsecurity from pg_class where oid='public.editor_render_workers'::regclass)
    or has_table_privilege('authenticated','public.editor_render_workers','SELECT,INSERT,UPDATE,DELETE')
    or has_table_privilege('anon','public.editor_render_workers','SELECT,INSERT,UPDATE,DELETE')
    or not has_table_privilege('service_role','public.editor_render_workers','UPDATE')
  then raise exception 'invalid render worker permissions'; end if;
  insert into public.editor_render_workers(attempt_id,project_id,user_id,revision) values(k,p,u,'test');
  if exists(select 1 from public.editor_render_workers where attempt_id=k and preview_scene is not null)
    then raise exception 'preview must be opt in'; end if;
  begin
    update public.editor_render_workers set preview_scene=0 where attempt_id=k;
    raise exception 'invalid preview scene';
  exception when check_violation then null; end;
  begin
    insert into public.editor_render_workers(attempt_id,project_id,user_id,revision) values(gen_random_uuid(),p,u,'test');
    raise exception 'duplicate claim';
  exception when unique_violation then null; end;
  update public.editor_render_workers set phase='starting' where attempt_id=k and phase='queued';
  if not found then raise exception 'claim failed'; end if;
  update public.editor_render_workers set phase='starting' where attempt_id=k and phase='queued';
  if found then raise exception 'claim replay'; end if;
end $$;
rollback;
