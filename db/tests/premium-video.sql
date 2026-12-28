-- Synthetic user and settings only. No provider requests or persistent changes.
begin;
set local lock_timeout = '5s';
set local time zone 'Pacific/Kiritimati';
do $$
declare
 u uuid:=gen_random_uuid(); img uuid:=gen_random_uuid();
 today_utc date := (now() at time zone 'utc')::date;
 disabled jsonb := '{"ok":false,"code":"generation_disabled"}';
 req jsonb:=jsonb_build_object('batchKey',gen_random_uuid(),'prompt','scene','model','seedance','duration',5,'ratio','3:4','mode','t2v','resolution','720p','images','[]'::jsonb,'expectedTotal',20,'maxCost',99.1);
begin
 insert into auth.users(id,email,aud,role,created_at,updated_at)
 values(u,u::text||'@example.invalid','authenticated','authenticated',now(),now());
 insert into public.user_roles(user_id,role) values(u,'admin');
 insert into public.wallets(user_id,balance,free_videos) values(u,100,2)
 on conflict(user_id) do update set balance=100,free_videos=2;
 update public.app_settings set commercial_terms_verified=true, video_generation_enabled=true,
   max_active_jobs_per_user=4, max_jobs_per_minute=10 where id;
 update public.premium_prices set enabled='{}' where id;
 update public.provider_key_settings set enabled=true,max_cost=null,daily_limit=null,
   spent=7,spent_date=today_utc where provider='jcsdo';
 if public.create_premium_job(u,req) is distinct from disabled then raise exception 'unpriced';end if;
 perform public.save_premium_prices(u,'{"enabled":["seedance","kling"],"prices":{"p480":null,"p720":4,"p1080":null,"kling":55},"finance":{"usdMmk":5700,"packUsd":2.7,"packCredits":50000,"mmkPerCredit":20,"margin":50}}');
 if public.create_premium_job(u,req||'{"expectedTotal":19}')->>'code' is distinct from 'quote_changed' then raise exception 'stale price';end if;

 update public.provider_key_settings set enabled=false where provider='jcsdo';
 if public.create_premium_job(u,req) is distinct from disabled then raise exception 'provider disabled';end if;
 update public.provider_key_settings set enabled=true,max_cost=99 where provider='jcsdo';
 if public.create_premium_job(u,req) is distinct from disabled then raise exception 'request limit';end if;
 update public.provider_key_settings set max_cost=100,daily_limit=106 where provider='jcsdo';
 if public.create_premium_job(u,req) is distinct from disabled then raise exception 'daily limit';end if;
 if not exists(select 1 from public.wallets where user_id=u and balance=100)
    or not exists(select 1 from public.provider_key_settings where provider='jcsdo' and spent=7 and spent_date=today_utc)
    or exists(select 1 from public.jobs where user_id=u)
    or exists(select 1 from public.credit_ledger where user_id=u) then
   raise exception 'blocked submission changed billing or created a job';
 end if;

 -- Both limits allow equality. A replay still succeeds at the daily ceiling.
 update public.provider_key_settings set daily_limit=107 where provider='jcsdo';
 if public.create_premium_job(u,req)->>'code' is distinct from 'queued' then raise exception 'seedance';end if;
 if public.create_premium_job(u,req)->>'code' is distinct from 'replayed' then raise exception 'duplicate';end if;
 if not exists(select 1 from public.provider_key_settings where provider='jcsdo' and spent=107 and spent_date=today_utc)
    or (public.get_provider_secret('jcsdo')->>'spent')::integer is distinct from 107 then
   raise exception 'incorrect rounded spend or duplicate reservation';
 end if;

 -- Yesterday's 107 must not count against today's 100, even before the first job.
 update public.provider_key_settings set spent_date=today_utc-1,daily_limit=100 where provider='jcsdo';
 if (public.get_provider_secret('jcsdo')->>'spent')::integer is distinct from 0 then raise exception 'stale metadata';end if;
 req:=req||jsonb_build_object('batchKey',gen_random_uuid(),'model','kling','duration',8,'resolution','1080p','ratio','auto','mode','i2v','images',jsonb_build_array(img),'expectedTotal',55);
 if public.create_premium_job(u,req)->>'code' is distinct from 'bad_images' then raise exception 'missing input';end if;
 if not exists(select 1 from public.provider_key_settings where provider='jcsdo' and spent=107 and spent_date=today_utc-1) then
   raise exception 'failed validation changed spend';
 end if;
 insert into public.video_inputs(id,user_id,path,mime,bytes) values(img,u,u::text||'/example.png','image/png',10);
 if public.create_premium_job(u,req)->>'code' is distinct from 'queued' then raise exception 'kling';end if;
 if not exists(select 1 from public.provider_key_settings where provider='jcsdo' and spent=100 and spent_date=today_utc) then
   raise exception 'UTC rollover';
 end if;
 update public.provider_key_settings set daily_limit=null where provider='jcsdo';
 if public.create_premium_job(u,req||jsonb_build_object('batchKey',gen_random_uuid()))->>'code' is distinct from 'insufficient_credits' then raise exception 'overdraw';end if;
 if not exists(select 1 from public.wallets where user_id=u and balance=25 and free_videos=2) or (select count(*) from public.credit_ledger where user_id=u)<>2 then raise exception 'wallet';end if;
end $$;
rollback;
