-- Run after 20261230_muse2api_provider.sql against an isolated Supabase + Vault DB.
begin;
do $$
declare
 actor uuid:=gen_random_uuid(); customer uuid:=gen_random_uuid(); v bigint; fn regprocedure;
 c record;
 key_name text:='flow-studio/muse2api/api-key'; test_key text:=gen_random_uuid()::text;
  expr text; allowed boolean; payload jsonb; r jsonb; r2 jsonb; j uuid;
  balance_before integer; free_images_before integer; free_videos_before integer; i integer;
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
 assert not has_function_privilege('anon','public.create_jobs(uuid,text,jsonb)'::regprocedure,'execute');
 assert not has_function_privilege('authenticated','public.create_jobs(uuid,text,jsonb)'::regprocedure,'execute');
 assert has_function_privilege('service_role','public.create_jobs(uuid,text,jsonb)'::regprocedure,'execute');
 assert (select prosecdef from pg_proc where oid='public.create_jobs(uuid,text,jsonb)'::regprocedure);
 assert (select proconfig @> array['search_path=""'] from pg_proc where oid='public.create_jobs(uuid,text,jsonb)'::regprocedure);

 -- Exercise the real billing RPC for every Muse route. Each editor batch key is a
 -- distinct editor-UUID-index key, so the stored idempotency key is checked too.
 update public.app_settings set commercial_terms_verified=true, image_generation_enabled=true,
   video_generation_enabled=true, topapi_video_enabled=true, starter_enabled=false,
   max_active_jobs_per_user=50, max_jobs_per_minute=100;
 insert into public.wallets(user_id) values(customer) on conflict do nothing;
 update public.wallets set balance=100, free_images=3, free_videos=2 where user_id=customer;
 for i in 1..7 loop
   if i <= 4 then
     r := public.create_jobs(customer, 'editor-'||actor||'-'||i,
       jsonb_build_array(jsonb_build_object('model_key','muse.image','prompt','muse image '||i,
         'aspect_ratio',(array['1:1','16:9','9:16','4:3'])[i], 'expected_total',1)));
     assert r->>'ok'='true' and r->>'total'='1', 'Muse image route '||i||' failed: '||r::text;
     j := (r->'job_ids'->>0)::uuid;
     assert (select provider='muse2api' and kind='image' and model_key='muse.image'
       and provider_model='muse-image' and aspect_ratio=(array['1:1','16:9','9:16','4:3'])[i]
       and provider_inputs='{}'::jsonb and credits=1 and status='queued'
       and idempotency_key='editor-'||actor||'-'||i||':000' from public.jobs where id=j), 'bad stored Muse image snapshot';
   else
     r := public.create_jobs(customer, 'editor-'||actor||'-'||i,
       jsonb_build_array(jsonb_build_object('model_key','muse.video','prompt','muse video '||i,
         'aspect_ratio',(array['9:16','16:9','1:1'])[i-4], 'expected_total',5)));
     assert r->>'ok'='true' and r->>'total'='5', 'Muse video route '||i||' failed: '||r::text;
     j := (r->'job_ids'->>0)::uuid;
     assert (select provider='muse2api' and kind='video' and model_key='muse.video'
       and provider_model='muse-video' and aspect_ratio=(array['9:16','16:9','1:1'])[i-4]
       and provider_inputs='{}'::jsonb and credits=5 and status='queued'
       and idempotency_key='editor-'||actor||'-'||i||':000' from public.jobs where id=j), 'bad stored Muse video snapshot';
   end if;
 end loop;
 assert (select count(*)=7 from public.jobs where user_id=customer and provider='muse2api'), 'not all Muse jobs queued';
 assert (select balance=81 from public.wallets where user_id=customer), 'Muse reservation balance';
 r2 := public.create_jobs(customer, 'editor-'||actor||'-1',
   '[{"model_key":"muse.image","prompt":"different replay payload","aspect_ratio":"4:3"}]');
 assert r2->>'ok'='true' and r2->>'replayed'='true' and r2->'job_ids'=jsonb_build_array((select id from public.jobs where user_id=customer and batch_key='editor-'||actor||'-1')), 'Muse replay failed';
 assert (select balance=81 from public.wallets where user_id=customer)
   and (select count(*)=7 from public.credit_ledger where user_id=customer and kind='reserve'), 'replay charged twice';
 assert (select count(*)=7 from public.claim_jobs('muse-test-worker',20,60) where provider='muse2api' and kind in ('image','video')), 'claim_jobs did not claim both Muse kinds';
 update public.jobs set status='succeeded' where user_id=customer and provider='muse2api';

 -- Starter allowances are reserved only after all Muse validation succeeds.
 update public.app_settings set starter_enabled=true;
 update public.wallets set free_images=1, free_videos=1 where user_id=customer;
 assert (public.create_jobs(customer,'editor-'||actor||'-8','[{"model_key":"muse.image","prompt":"free image","aspect_ratio":"1:1","expected_total":0}]'))->>'total'='0', 'free Muse image';
 assert (public.create_jobs(customer,'editor-'||actor||'-9','[{"model_key":"muse.video","prompt":"free video","aspect_ratio":"1:1","expected_total":0}]'))->>'total'='0', 'free Muse video';
 assert (select credits=0 and provider_inputs='{}'::jsonb and free_output_kind='image' from public.jobs where user_id=customer and batch_key='editor-'||actor||'-8'), 'free image snapshot';
 assert (select credits=0 and provider_inputs='{}'::jsonb and free_output_kind='video' from public.jobs where user_id=customer and batch_key='editor-'||actor||'-9'), 'free video snapshot';
 balance_before := (select balance from public.wallets where user_id=customer);
 free_images_before := (select free_images from public.wallets where user_id=customer);
 free_videos_before := (select free_videos from public.wallets where user_id=customer);

 -- Muse rejects every unsupported input before reserving either credits or allowance.
 assert (public.create_jobs(customer,'editor-'||actor||'-10','[{"model_key":"muse.image","prompt":"bad image input","aspect_ratio":"1:1","images":["00000000-0000-4000-8000-000000000000"]}]'))->>'code'='bad_images', 'Muse image inputs';
 assert (public.create_jobs(customer,'editor-'||actor||'-11','[{"model_key":"muse.video","prompt":"bad ratio","aspect_ratio":"4:3"}]'))->>'code'='bad_aspect_ratio', 'Muse video 4:3';
 assert (public.create_jobs(customer,'editor-'||actor||'-12','[{"model_key":"muse.video","prompt":"bad voice","aspect_ratio":"1:1","voice":"aria"}]'))->>'code'='bad_voice', 'Muse voice';
 assert (public.create_jobs(customer,'editor-'||actor||'-13','[{"model_key":"muse.video","prompt":"bad duration","aspect_ratio":"1:1","duration":5}]'))->>'code'='bad_images', 'Muse duration control';
 assert (public.create_jobs(customer,'editor-'||actor||'-14','[{"model_key":"muse.video","prompt":"bad resolution","aspect_ratio":"1:1","resolution":"720p"}]'))->>'code'='bad_images', 'Muse resolution control';
 assert (public.create_jobs(customer,'editor-'||actor||'-15','[{"model_key":"muse.video","prompt":"bad source","aspect_ratio":"1:1","source_job":"00000000-0000-4000-8000-000000000000"}]'))->>'code'='bad_images', 'Muse source control';
 assert (public.create_jobs(customer,'editor-'||actor||'-16','[{"model_key":"muse.image","prompt":"bad voice","aspect_ratio":"1:1","voice_description":"narrate"}]'))->>'code'='bad_voice', 'Muse image voice';
 assert (select balance=balance_before and free_images=free_images_before and free_videos=free_videos_before from public.wallets where user_id=customer), 'invalid Muse input charged';

 -- Existing provider routes still use their own stored validation/snapshots.
 update public.app_settings set starter_enabled=false;
 r := public.create_jobs(customer,'editor-'||actor||'-17','[{"model_key":"image.grok.medium","prompt":"other image","aspect_ratio":"1:1"},{"model_key":"video.omni-1.2-flash","prompt":"other video","aspect_ratio":"16:9"}]');
 assert r->>'ok'='true', 'other provider regression: '||r::text;
 assert (select count(*)=1 from public.jobs where user_id=customer and batch_key='editor-'||actor||'-17' and provider='topapi' and provider_inputs='{}'::jsonb), 'TopAPI regression snapshot';
 assert (select count(*)=1 from public.jobs where user_id=customer and batch_key='editor-'||actor||'-17' and provider='flow2api' and aspect_ratio='16:9' and provider_inputs ? 'duration'), 'Flow2API regression snapshot';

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
