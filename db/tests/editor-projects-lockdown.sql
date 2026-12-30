-- Run after 20261230_editor_projects_lockdown.sql in a disposable database.
begin;
-- Reapplying must preserve configured limits and recreate policies safely.
\ir ../operations/20261230_editor_projects_lockdown.sql
update public.editor_harness_limits set daily_limit=29 where action='plan';
\ir ../operations/20261230_editor_projects_lockdown.sql
do $$ begin assert (select daily_limit=29 from public.editor_harness_limits where action='plan'); end $$;

do $$ declare actor uuid := gen_random_uuid(); action_name text; max_calls integer; i integer; r jsonb; begin
  assert not has_table_privilege('anon','public.editor_projects','INSERT');
  assert not has_table_privilege('authenticated','public.editor_projects','UPDATE');
  assert not has_table_privilege('authenticated','public.editor_projects','DELETE');
  assert has_table_privilege('authenticated','public.editor_projects','SELECT');
  assert has_table_privilege('service_role','public.editor_projects','INSERT,UPDATE,DELETE,SELECT');
  assert (select relrowsecurity from pg_class where oid='public.editor_projects'::regclass);
  assert (select count(*)=1 from pg_policies where schemaname='public' and tablename='editor_projects' and cmd='SELECT' and roles=array['authenticated']::name[]);
  assert not has_function_privilege('authenticated','public.reserve_editor_harness_attempt(uuid,text)','execute');
  assert not has_function_privilege('anon','public.reserve_editor_harness_attempt(uuid,text)','execute');
  assert has_function_privilege('service_role','public.reserve_editor_harness_attempt(uuid,text)','execute');
  assert not has_table_privilege('authenticated','public.editor_harness_daily_usage','SELECT,INSERT,UPDATE,DELETE');
  insert into auth.users(id) values(actor);
  insert into public.user_profiles(user_id,status) values(actor,'suspended');
  assert public.reserve_editor_harness_attempt(actor,'vo')->>'code'='suspended';
  assert not exists(select 1 from public.editor_harness_daily_usage where user_id=actor);
  update public.user_profiles set status='active' where user_id=actor;
  update auth.users set banned_until=now()+interval '1 day' where id=actor;
  assert public.reserve_editor_harness_attempt(actor,'vo')->>'code'='suspended';
  update auth.users set banned_until=null, deleted_at=now() where id=actor;
  assert public.reserve_editor_harness_attempt(actor,'vo')->>'code'='suspended';
  update auth.users set deleted_at=null where id=actor;
  foreach action_name in array array['plan','vo','bgm'] loop
    max_calls:=case when action_name='plan' then 30 else 15 end;
    update public.editor_harness_limits set daily_limit=max_calls where action=action_name;
    for i in 1..max_calls loop
      r:=public.reserve_editor_harness_attempt(actor,action_name); assert r->>'ok'='true';
    end loop;
    assert public.reserve_editor_harness_attempt(actor,action_name)->>'code'='rate_limited';
    assert (select attempts=max_calls from public.editor_harness_daily_usage where user_id=actor and action=action_name and usage_day=(now() at time zone 'UTC')::date);
  end loop;
  -- Config changes take effect immediately, and actions have independent quotas.
  update public.editor_harness_limits set daily_limit=31 where action='plan';
  assert public.reserve_editor_harness_attempt(actor,'plan')->>'ok'='true';
  update public.editor_harness_limits set daily_limit=0 where action='plan';
  assert public.reserve_editor_harness_attempt(actor,'plan')->>'code'='rate_limited';
  assert public.reserve_editor_harness_attempt(actor,'unknown')->>'code'='unavailable';
  assert public.reserve_editor_harness_attempt(gen_random_uuid(),'vo')->>'code'='unauthorized';
end $$;
-- Real owner SELECT and denied writes under the browser role.
insert into auth.users(id) values ('f5301234-0000-4000-8000-000000000001'),('f5301234-0000-4000-8000-000000000002');
insert into public.editor_projects(id,user_id,title,style,audio_path,audio_bytes)
values ('f5301234-0000-4000-8000-000000000003','f5301234-0000-4000-8000-000000000001','own','cinematic','test.mp3',1),
       ('f5301234-0000-4000-8000-000000000004','f5301234-0000-4000-8000-000000000002','other','cinematic','test.mp3',1);
select set_config('request.jwt.claim.sub','f5301234-0000-4000-8000-000000000001',true);
select set_config('request.jwt.claims','{"sub":"f5301234-0000-4000-8000-000000000001","role":"authenticated"}',true);
set local role authenticated;
do $$ begin
  assert (select count(*)=1 from public.editor_projects where id in ('f5301234-0000-4000-8000-000000000003','f5301234-0000-4000-8000-000000000004'));
  assert (select title='own' from public.editor_projects where id='f5301234-0000-4000-8000-000000000003');
  begin
    update public.editor_projects set status='done' where id='f5301234-0000-4000-8000-000000000003';
    raise exception 'authenticated update accepted';
  exception when insufficient_privilege then null; end;
  begin
    delete from public.editor_projects where id='f5301234-0000-4000-8000-000000000003';
    raise exception 'authenticated delete accepted';
  exception when insufficient_privilege then null; end;
  begin
    insert into public.editor_projects(user_id,style) values('f5301234-0000-4000-8000-000000000001','cinematic');
    raise exception 'authenticated insert accepted';
  exception when insufficient_privilege then null; end;
end $$;
reset role;
rollback;
