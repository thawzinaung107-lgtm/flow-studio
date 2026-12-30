-- Run after 20261230_muse2api_provider.sql against an isolated Supabase + Vault DB.
begin;
do $$
declare
 actor uuid:=gen_random_uuid(); customer uuid:=gen_random_uuid(); v bigint; fn regprocedure;
 c record;
 key_name text:='flow-studio/muse2api/api-key'; test_key text:=gen_random_uuid()::text;
 expr text; allowed boolean; payload jsonb;
 url text:='https://example.org/v1'; stale jsonb:='{"ok":false,"code":"stale"}';
begin
 assert (select relrowsecurity from pg_class where oid='public.muse2api_settings'::regclass);
 assert not has_table_privilege('anon','public.muse2api_settings','select,insert,update,delete');
 assert not has_table_privilege('authenticated','public.muse2api_settings','select,insert,update,delete');
 foreach fn in array array['public.get_muse2api_config()'::regprocedure,'public.get_muse2api_key()'::regprocedure,
 'public.save_muse2api_config(uuid,text,text,boolean,bigint)'::regprocedure,'public.delete_muse2api_key(uuid,bigint)'::regprocedure] loop
   assert not has_function_privilege('anon',fn,'execute');
   assert not has_function_privilege('authenticated',fn,'execute');
   assert has_function_privilege('service_role',fn,'execute');
   assert (select prosecdef from pg_proc where oid=fn);
 end loop;
 insert into auth.users(id) values(actor),(customer);
 insert into public.user_roles(user_id,role) values(actor,'admin');
 select version into strict v from public.muse2api_settings where id;
 begin perform public.save_muse2api_config(customer,test_key,url,true,v); raise exception 'non-admin accepted'; exception when insufficient_privilege then null; end;
 begin perform public.delete_muse2api_key(customer,v); raise exception 'non-admin removal accepted'; exception when insufficient_privilege then null; end;
 begin perform public.save_muse2api_config(actor,test_key,'http://example.org',true,v); raise exception 'HTTP accepted'; exception when raise_exception then assert sqlerrm='Invalid request'; end;
 begin perform public.save_muse2api_config(actor,test_key,'https://user:pass@example.org',true,v); raise exception 'credentials accepted'; exception when raise_exception then assert sqlerrm='Invalid request'; end;
 begin perform public.save_muse2api_config(actor,'short',url,true,v); raise exception 'short accepted'; exception when raise_exception then assert sqlerrm='Invalid request'; end;
 assert public.save_muse2api_config(actor,test_key,url,true,v)='{"ok":true}'::jsonb;
 assert public.save_muse2api_config(actor,'replacement',url,true,v)=stale;
 assert public.delete_muse2api_key(actor,v)=stale;
 assert public.get_muse2api_config() @> jsonb_build_object('configured',true,'enabled',true,'version',v+1,'baseUrl',url);
 assert not(public.get_muse2api_config() ? 'secret');
 assert position(test_key in public.get_muse2api_config()::text)=0;
 assert public.get_muse2api_key()->>'secret'=test_key;
 assert (select secret<>test_key from vault.secrets where name=key_name);
 assert public.save_muse2api_config(actor,null,'https://other.example.org',true,v+1)='{"ok":false,"code":"reenter_key"}'::jsonb;
 assert public.save_muse2api_config(actor,null,url||'/api',false,v+1)='{"ok":true}'::jsonb;
 assert public.save_muse2api_config(actor,'replacement','https://other.example.org',true,v+2)='{"ok":true}'::jsonb;
 assert public.delete_muse2api_key(actor,v+3)='{"ok":true}'::jsonb;
 assert public.get_muse2api_config() @> jsonb_build_object('configured',false,'enabled',false,'version',v+4);
 assert not exists(select from vault.secrets where name=key_name);
 assert not exists(select from public.admin_audit_log where actor_id=actor and detail::text like '%'||test_key||'%');
 select pg_get_expr(conbin,conrelid) into strict expr from pg_constraint
 where conrelid='public.jobs'::regclass and conname='jobs_provider_known';
 payload:=jsonb_build_object('provider','muse2api','model_key','muse.image','kind','image',
 'provider_model','muse-image','batch_key','editor-'||actor||'-0','provider_inputs','{}'::jsonb,'aspect_ratio','4:3');
 execute 'select ('||expr||') from jsonb_populate_record(null::public.jobs,$1)' into allowed using payload;
 assert allowed is true;
 execute 'select ('||expr||') from jsonb_populate_record(null::public.jobs,$1)' into allowed using payload||'{"model_key":"unknown"}'::jsonb;
 assert allowed is false;
 execute 'select ('||expr||') from jsonb_populate_record(null::public.jobs,$1)' into allowed using payload||'{"batch_key":"studio-test"}'::jsonb;
 assert allowed is false;
 execute 'select ('||expr||') from jsonb_populate_record(null::public.jobs,$1)' into allowed using payload||'{"provider_inputs":{"images":[]}}'::jsonb;
 assert allowed is false;
 execute 'select ('||expr||') from jsonb_populate_record(null::public.jobs,$1)' into allowed using payload||'{"kind":"video"}'::jsonb;
 assert allowed is false;
 execute 'select ('||expr||') from jsonb_populate_record(null::public.jobs,$1)' into allowed using payload||'{"provider_model":"wrong-model"}'::jsonb;
 assert allowed is false;
 execute 'select ('||expr||') from jsonb_populate_record(null::public.jobs,$1)' into allowed using payload||'{"aspect_ratio":"21:9"}'::jsonb;
 assert allowed is false;
 execute 'select ('||expr||') from jsonb_populate_record(null::public.jobs,$1)' into allowed using payload||'{"provider":"unrecognized-provider"}'::jsonb;
 assert allowed is false;
 payload:=payload||'{"model_key":"muse.video","kind":"video","provider_model":"muse-video","aspect_ratio":"16:9"}'::jsonb;
 execute 'select ('||expr||') from jsonb_populate_record(null::public.jobs,$1)' into allowed using payload;
 assert allowed is true;
 execute 'select ('||expr||') from jsonb_populate_record(null::public.jobs,$1)' into allowed using payload||'{"aspect_ratio":"4:3"}'::jsonb;
 assert allowed is false;
 -- Every provider constraint must accept the exact Muse image route, not only jobs_provider_known.
 for c in select conrelid,pg_get_expr(conbin,conrelid) as expression from pg_constraint
   where (conrelid='public.jobs'::regclass and conname in ('jobs_provider_known','jobs_image_provider'))
      or (conrelid='public.model_prices'::regclass and conname in ('model_prices_provider_check','model_prices_image_provider')) loop
   if c.conrelid='public.jobs'::regclass then
     payload:='{"provider":"muse2api","kind":"image","model_key":"muse.image","provider_model":"muse-image","aspect_ratio":"1:1","provider_inputs":{},"batch_key":"editor-00000000-0000-4000-8000-000000000000-0"}'::jsonb;
     execute 'select ('||c.expression||') from jsonb_populate_record(null::public.jobs,$1)' into allowed using payload;
   else
     payload:='{"provider":"muse2api","kind":"image","model_key":"muse.image","provider_model":"muse-image","credits":37,"active":true}'::jsonb;
     execute 'select ('||c.expression||') from jsonb_populate_record(null::public.model_prices,$1)' into allowed using payload;
   end if;
   assert allowed is true;
 end loop;
 assert (select count(*)=2 from public.model_prices where (model_key,kind,provider,provider_model) in
 (('muse.image','image','muse2api','muse-image'),('muse.video','video','muse2api','muse-video')));
end $$;
rollback;
