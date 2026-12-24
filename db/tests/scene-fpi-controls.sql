-- Exercise the migration only in a transaction. No changes survive this test.
begin;
do $test$
declare
 a uuid; k text:=gen_random_uuid()::text; r jsonb; x jsonb;
begin
 select user_id into a from public.user_roles where role='admin' limit 1;
 if a is null then raise exception 'no admin'; end if;
 update public.model_prices set active=true where model_key in ('image.fpi.nano-banana-3','video.omni-1.2-flash-extend');
 x := jsonb_build_object('model_key','video.omni-1.2-flash','prompt','private validation','aspect_ratio','9:16','duration',5,'resolution','360p');
 r:=public.create_jobs(a,k,jsonb_build_array(x||'{"duration":16}'));
 if r->>'code' is distinct from 'bad_controls' then raise exception 'duration %',r->>'code'; end if;
 r:=public.create_jobs(a,k,jsonb_build_array(x||'{"video_image_mode":"reference","images":["00000000-0000-4000-8000-000000000000"]}'));
 if r->>'code' is distinct from 'bad_images' then raise exception 'owner %',r->>'code'; end if;
 r:=public.create_jobs(a,k,jsonb_build_array(x||'{"model_key":"video.omni-1.2-flash-extend","source_job":"00000000-0000-4000-8000-000000000000"}'));
 if r->>'code' is distinct from 'bad_source' then raise exception 'source %',r->>'code'; end if;
 r:=public.create_jobs(a,k,jsonb_build_array(x));
 if r->>'ok' is distinct from 'true' then raise exception 'valid video %',r->>'code'; end if;
 if not exists(select 1 from public.jobs where batch_key=k and credits in (0,30) and provider_inputs @> '{"duration":5,"resolution":"360p"}'::jsonb and aspect_ratio='9:16') then raise exception 'missing snapshot'; end if;
 if (public.create_jobs(a,k,jsonb_build_array(x))->>'replayed') is distinct from 'true' then raise exception 'not replayed'; end if;
 r:=public.create_jobs(a,gen_random_uuid()::text,'[{"model_key":"image.fpi.nano-banana-3","aspect_ratio":"1:1","prompt":"private validation"}]');
 if r->>'ok' is distinct from 'true' then raise exception 'valid image %',r->>'code'; end if;
end $test$;
select 'validation passed' as result;
rollback;
