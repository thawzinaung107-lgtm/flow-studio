-- Exercise the migration only in a transaction. No changes survive this test.
begin;
do $test$
declare
 a uuid; k text:=gen_random_uuid()::text; r jsonb; x jsonb; v jsonb; i integer;
begin
 select user_id into a from public.user_roles where role='admin' limit 1;
 if a is null then raise exception 'no admin'; end if;
  update public.model_prices set active=true where model_key in ('image.fpi.nano-banana-3','video.omni-1.2-flash','video.omni-1.2-flash-extend','video.veo-3.1-lite');
  insert into public.wallets (user_id) values (a) on conflict do nothing;
  update public.wallets set balance=1000, free_videos=0, free_images=3 where user_id=a;
 x := jsonb_build_object('model_key','video.omni-1.2-flash','prompt','private validation','aspect_ratio','9:16','duration',5,'resolution','360p');
 r:=public.create_jobs(a,k,jsonb_build_array(x||'{"duration":16}'));
 if r->>'code' is distinct from 'bad_controls' then raise exception 'duration %',r->>'code'; end if;
 r:=public.create_jobs(a,k,jsonb_build_array(x||'{"video_image_mode":"reference","images":["00000000-0000-4000-8000-000000000000"]}'));
 if r->>'code' is distinct from 'bad_images' then raise exception 'owner %',r->>'code'; end if;
 r:=public.create_jobs(a,k,jsonb_build_array(x||'{"model_key":"video.omni-1.2-flash-extend","source_job":"00000000-0000-4000-8000-000000000000"}'));
  if r->>'code' is distinct from 'bad_source' then raise exception 'source %',r->>'code'; end if;
  update public.wallets set free_videos=1 where user_id=a;
  r:=public.create_jobs(a,gen_random_uuid()::text,jsonb_build_array(x));
  if r->>'total' <> '0' then raise exception 'free 360p %',r; end if;
  if not exists(select 1 from public.jobs where provider_inputs @> '{"duration":5,"resolution":"360p"}'::jsonb and credits=0 and free_output_kind='video') then raise exception 'missing free snapshot'; end if;
  update public.wallets set free_videos=0 where user_id=a;
  r:=public.create_jobs(a,k,jsonb_build_array(x));
 if r->>'ok' is distinct from 'true' then raise exception 'valid video %',r->>'code'; end if;
  if not exists(select 1 from public.jobs where batch_key=k and credits=5 and provider_inputs @> '{"duration":5,"resolution":"360p"}'::jsonb and aspect_ratio='9:16') then raise exception 'missing 360p snapshot'; end if;
  update public.jobs set status='succeeded' where batch_key=k;
  r:=public.create_jobs(a,gen_random_uuid()::text,jsonb_build_array(x || jsonb_build_object('model_key','video.omni-1.2-flash-extend','duration',8,'resolution','720p','source_job',(select id::text from public.jobs where batch_key=k limit 1))));
  if r->>'total' <> '24' then raise exception 'extend 8s 720p %',r; end if;
  r:=public.create_jobs(a,gen_random_uuid()::text,jsonb_build_array(x || jsonb_build_object('model_key','video.omni-1.2-flash-extend','duration',8,'resolution','360p','source_job',(select id::text from public.jobs where batch_key=k limit 1))));
  if r->>'total' <> '8' then raise exception 'extend 8s 360p %',r; end if;
  v:=jsonb_build_object('model_key','video.veo-3.1-lite','prompt','private validation','aspect_ratio','9:16','resolution','720p');
  for i in 4..8 loop
    if i not in (4,6,8) then continue; end if;
    r:=public.create_jobs(a,gen_random_uuid()::text,jsonb_build_array(v||jsonb_build_object('duration',i,'expected_total',10)));
    if r->>'total' <> '10' then raise exception 'veo % %',i,r; end if;
  end loop;
  r:=public.create_jobs(a,gen_random_uuid()::text,jsonb_build_array(x||'{"duration":8,"resolution":"720p","expected_total":24}'));
  if r->>'total' <> '24' then raise exception '8s 720p %',r; end if;
  r:=public.create_jobs(a,gen_random_uuid()::text,jsonb_build_array(x||'{"duration":10,"resolution":"720p","expected_total":30}'));
  if r->>'total' <> '30' then raise exception '10s 720p %',r; end if;
  r:=public.create_jobs(a,gen_random_uuid()::text,jsonb_build_array(x||'{"duration":15,"resolution":"720p","expected_total":60}'));
  if r->>'total' <> '60' then raise exception '15s 720p %',r; end if;
  r:=public.create_jobs(a,gen_random_uuid()::text,jsonb_build_array(x||'{"duration":15,"resolution":"360p","expected_total":20}'));
  if r->>'total' <> '20' then raise exception '15s 360p %',r; end if;
  r:=public.create_jobs(a,gen_random_uuid()::text,jsonb_build_array(x||'{"duration":8,"expected_total":23}'));
  if r->>'code' <> 'quote_changed' then raise exception 'stale quote %',r; end if;
  r:=public.create_jobs(a,gen_random_uuid()::text,jsonb_build_array(x||'{"model_key":"video.omni-1.2-flash-extend","duration":8,"resolution":"720p"}'));
  if r->>'code' <> 'bad_source' then raise exception 'extend source %',r; end if;
 if (public.create_jobs(a,k,jsonb_build_array(x))->>'replayed') is distinct from 'true' then raise exception 'not replayed'; end if;
 r:=public.create_jobs(a,gen_random_uuid()::text,'[{"model_key":"image.fpi.nano-banana-3","aspect_ratio":"1:1","prompt":"private validation"}]');
 if r->>'ok' is distinct from 'true' then raise exception 'valid image %',r->>'code'; end if;
end $test$;
select 'validation passed' as result;
rollback;
