-- Run with Supabase Vault in an isolated test database.
begin;
do $$
declare
  actor uuid := gen_random_uuid();
  customer uuid := gen_random_uuid();
  v bigint;
  url text := 'https://example.org/v1';
  key_name text := 'flow-studio/editor-llm/api-key';
  test_key text := gen_random_uuid()::text;
  result jsonb;
  fn regprocedure;
  stale jsonb := '{"ok":false,"code":"stale"}';
begin
  assert (select relrowsecurity from pg_class where oid = 'public.editor_llm_settings'::regclass);
  assert not has_table_privilege('anon', 'public.editor_llm_settings', 'select,insert,update,delete');
  assert not has_table_privilege('authenticated', 'public.editor_llm_settings', 'select,insert,update,delete');
  assert has_table_privilege('service_role', 'public.editor_llm_settings', 'select');
  assert has_table_privilege('service_role', 'public.editor_llm_settings', 'update');
  foreach fn in array array[
    'public.get_editor_llm_secret()'::regprocedure,
    'public.save_editor_llm_secret(uuid,text,text,text,boolean,bigint)'::regprocedure,
    'public.update_editor_llm_settings(uuid,text,text,boolean,bigint)'::regprocedure,
    'public.remove_editor_llm_secret(uuid,bigint)'::regprocedure
  ] loop
    assert not has_function_privilege('anon', fn, 'execute');
    assert not has_function_privilege('authenticated', fn, 'execute');
    assert has_function_privilege('service_role', fn, 'execute');
    assert (select prosecdef from pg_proc where oid = fn);
  end loop;
  insert into auth.users(id) values (actor), (customer);
  insert into public.user_roles(user_id, role) values (actor, 'admin');
  select version into strict v from public.editor_llm_settings;
  begin
    perform public.save_editor_llm_secret(customer, test_key, url, 'example', true, v);
    raise exception 'non-admin save accepted';
  exception when insufficient_privilege then null; end;
  begin
    perform public.update_editor_llm_settings(customer, url, 'example', true, v);
    raise exception 'non-admin update accepted';
  exception when insufficient_privilege then null; end;
  begin
    perform public.remove_editor_llm_secret(customer, v);
    raise exception 'non-admin removal accepted';
  exception when insufficient_privilege then null; end;
  begin
    perform public.save_editor_llm_secret(actor, '  short  ', url, 'example', true, v);
    raise exception 'short key accepted';
  exception when raise_exception then assert sqlerrm = 'Invalid request'; end;
  begin
    perform public.update_editor_llm_settings(actor, 'http://example.org', 'example', true, v);
    raise exception 'HTTP accepted';
  exception when raise_exception then assert sqlerrm = 'Invalid request'; end;
  begin
    perform public.save_editor_llm_secret(actor, test_key, 'https://user:pass@example.org', 'example', true, v);
    raise exception 'URL credentials accepted';
  exception when raise_exception then assert sqlerrm = 'Invalid request'; end;

  assert public.save_editor_llm_secret(actor, test_key, url, 'one', true, v) = '{"ok":true}'::jsonb;
  assert public.save_editor_llm_secret(actor, 'replacement', url, 'two', true, v) = stale;
  assert public.update_editor_llm_settings(actor, url, 'two', false, v) = stale;
  assert public.remove_editor_llm_secret(actor, v) = stale;
  assert (select secret <> test_key from vault.secrets where name = key_name);
  result := public.get_editor_llm_secret();
  assert result @> jsonb_build_object('secret', test_key, 'configured', true, 'enabled', true,
    'baseUrl', url, 'model', 'one', 'version', v + 1) and result->>'updatedAt' is not null;
  assert public.update_editor_llm_settings(actor, url || '/api', 'two', false, v + 1) = '{"ok":true}'::jsonb;
  assert public.get_editor_llm_secret() @> jsonb_build_object('secret', test_key, 'enabled', false,
    'baseUrl', url || '/api', 'model', 'two', 'version', v + 2);
  assert public.save_editor_llm_secret(actor, 'replacement', url, 'three', true, v + 2) = '{"ok":true}'::jsonb;
  assert public.get_editor_llm_secret()->>'secret' = 'replacement';
  assert public.remove_editor_llm_secret(actor, v + 3) = '{"ok":true}'::jsonb;
  assert not exists (select from vault.secrets where name = key_name);
  assert public.get_editor_llm_secret() @> jsonb_build_object('configured', false, 'secret', null,
    'enabled', false, 'version', v + 4);
  assert (select array_agg(action order by id) from public.admin_audit_log where actor_id = actor)
    = array['editor_llm.save','editor_llm.update','editor_llm.save','editor_llm.remove'];
  assert not exists (select from public.admin_audit_log where actor_id = actor and detail::text like '%' || test_key || '%');
end $$;
rollback;
