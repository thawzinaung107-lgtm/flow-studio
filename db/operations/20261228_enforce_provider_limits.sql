-- Apply after 20261228_provider_vault.sql and 20261228_premium_video.sql.
begin;
set local lock_timeout = '5s';

alter table public.provider_key_settings
  add column if not exists spent_date date not null default ((now() at time zone 'utc')::date);

create or replace function public.get_provider_secret(_provider text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare s record; v record;
begin
 if _provider not in ('topapi','jcsdo') then raise exception 'Unknown provider'; end if;
 select * into s from public.provider_key_settings where provider=_provider;
 select decrypted_secret,created_at,updated_at into v from vault.decrypted_secrets
 where name='flow-studio/'||_provider||'/api-key' limit 1;
 return jsonb_build_object(
   'configured', v.decrypted_secret is not null, 'secret', v.decrypted_secret,
   'updatedAt', coalesce(v.updated_at,v.created_at), 'version', coalesce(s.version,0),
   'enabled', s.enabled is true, 'lowBalance', coalesce(s.low_balance,10000),
   'maxCost', s.max_cost, 'dailyLimit', s.daily_limit,
   'spent', case when s.spent_date < (now() at time zone 'utc')::date then 0 else coalesce(s.spent,0) end
 );
end $$;

create or replace function public.create_premium_job(_user uuid,_request jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
 s public.app_settings; u public.user_profiles; w public.wallets; mp public.model_prices; rates public.premium_prices;
 pk public.provider_key_settings;
 today_utc date := (now() at time zone 'utc')::date;
 effective_spent integer;
 upstream_cost numeric;
 k text := 'premium-' || ((_request->>'batchKey')::uuid)::text;
 p text := btrim(_request->>'prompt'); ar text := _request->>'ratio'; mode text := _request->>'mode';
 sec int := (_request->>'duration')::int; res text := _request->>'resolution'; imgs jsonb := _request->'images';
 cost int; option_key text; model text:=_request->>'model'; jid uuid; cnt int; owned int;
begin
 if _user is null or k is null or p is null or length(p) not between 1 and 4000 or jsonb_typeof(imgs) is distinct from 'array' then return '{"ok":false,"code":"bad_request"}'; end if;
 select * into strict s from public.app_settings where id;
 select * into u from public.user_profiles where user_id=_user;
 if u.status='suspended' then return '{"ok":false,"code":"suspended"}'; end if;
 select * into w from public.wallets where user_id=_user for update;
 if not found then return '{"ok":false,"code":"insufficient_credits"}'; end if;
 if exists(select 1 from public.jobs where user_id=_user and batch_key=k and provider='jcsdo' and model_key like 'premium.%') then return '{"ok":true,"code":"replayed"}'; end if;
 if (s.commercial_terms_verified) is not true then return '{"ok":false,"code":"generation_disabled"}'; end if;
 if (select count(*) from public.jobs where user_id=_user and status in ('queued','dispatching','running')) >= coalesce(u.max_concurrent_jobs,s.max_active_jobs_per_user) then return '{"ok":false,"code":"concurrency_limit"}'; end if;
 if (select count(*) from public.jobs where user_id=_user and created_at>now()-interval '1 minute') >= coalesce(u.max_jobs_per_minute,s.max_jobs_per_minute) then return '{"ok":false,"code":"rate_limit"}'; end if;
 select * into strict rates from public.premium_prices where id for share;
 select * into mp from public.model_prices where model_key='premium.'||(_request->>'model') and provider='jcsdo' and model_key like 'premium.%' for share;
 cnt := jsonb_array_length(imgs);
 if not found or (model=any(rates.enabled)) is not true or (case mp.kind when 'image' then s.image_generation_enabled else s.video_generation_enabled end) is not true then return '{"ok":false,"code":"generation_disabled"}';end if;
 if not coalesce((case model
  when 'seedance' then sec between 4 and 30 and mode='t2v' and res in ('480p','720p','1080p') and ar in ('16:9','9:16','1:1','4:3','3:4')
  when 'lite' then sec between 1 and 15 and mode in ('t2v','i2v') and res in ('480p','720p','1080p') and ar in ('16:9','9:16','1:1','4:3','3:4')
  when 'grok' then sec in (6,10,15) and mode in ('t2v','i2v','r2v','startend') and cnt<=5 and res in ('480p','720p','1080p') and ar in ('16:9','9:16','1:1','4:3','3:4','3:2','2:3')
  when 'mini' then sec between 4 and 15 and mode in ('t2v','i2v','r2v','motion') and cnt<=10 and res='auto' and ar in ('16:9','9:16','1:1','4:3','3:4','21:9')
  when 'kling' then sec=8 and res='1080p' and ar='auto' and mode='i2v'
  when 'gpt' then sec=1 and mode in ('t2i','i2i') and cnt<=16 and res='1k' and ar in ('16:9','9:16','1:1')
  when 'flux' then sec=1 and mode in ('t2i','i2i') and cnt<=4 and res='1k' and ar in ('16:9','9:16','1:1','4:3','3:4')
  when 'grokimg' then sec=1 and mode in ('t2i','i2i') and cnt<=5 and res in ('1k','2k') and ar in ('16:9','9:16','1:1','4:3','3:4','21:9')
 end) and (case when mode in ('t2i','t2v') then cnt=0 when mode='startend' then cnt=2 when mode in ('i2v','motion') then cnt=1 else cnt>0 end)
 and (mode='motion')=(_request->>'motionId' is not null) and (_request->>'maxCost')::numeric>0,false) then return '{"ok":false,"code":"bad_controls"}';end if;

 -- Serialize reservations across all wallets. Replays above never reserve twice.
 select * into pk from public.provider_key_settings where provider = 'jcsdo' for update;
 if pk.enabled is not true then return '{"ok":false,"code":"generation_disabled"}'; end if;
 effective_spent := case when pk.spent_date = today_utc then pk.spent else 0 end;
 upstream_cost := ceil((_request->>'maxCost')::numeric);
 if (pk.max_cost is not null and upstream_cost > pk.max_cost)
    or (pk.daily_limit is not null and effective_spent + upstream_cost > pk.daily_limit) then
   return '{"ok":false,"code":"generation_disabled"}';
 end if;

 option_key:=case model when 'seedance' then 'p'||rtrim(res,'p') when 'grokimg' then 'grokimg_'||res||'_'||mode when 'lite' then 'lite_'||res when 'grok' then 'grok_'||res else model end;
 cost:=(rates.prices->>option_key)::int;
 if model in ('seedance','lite') then cost:=cost*sec; end if;
 if model='lite' then cost:=cost+(rates.prices->>'lite_base')::int; end if;
 if ((_request->>'maxCost')::numeric*(rates.finance->>'usdMmk')::numeric*(rates.finance->>'packUsd')::numeric <= cost*(rates.finance->>'packCredits')::numeric*(rates.finance->>'mmkPerCredit')::numeric) is not true then return '{"ok":false,"code":"quote_changed"}';end if;
 if cost is null or cost is distinct from (_request->>'expectedTotal')::int then return '{"ok":false,"code":"quote_changed"}'; end if;
 if w.balance<cost then return '{"ok":false,"code":"insufficient_credits"}'; end if;
 if cnt>0 then
   select count(*) into owned from (select id from public.video_inputs where user_id=_user and id in (select value::uuid from jsonb_array_elements_text(imgs)) for share) held;
   if owned<>cnt then return '{"ok":false,"code":"bad_images"}'; end if;
 end if;
 insert into public.jobs(user_id,batch_key,idempotency_key,kind,model_key,model_label,provider,provider_model,prompt,aspect_ratio,credits,provider_inputs)
 values(_user,k,k||':000',mp.kind,mp.model_key,mp.label,'jcsdo',mp.provider_model,p,ar,cost,jsonb_build_object('mode',mode,'duration',sec,'resolution',res,'images',imgs,'motionId',_request->>'motionId','maxCost',(_request->>'maxCost')::numeric)) returning id into jid;
 update public.wallets set balance=balance-cost,updated_at=now() where user_id=_user;
 insert into public.credit_ledger(user_id,kind,delta,balance_after,job_id,note,mode) values(_user,'reserve',-cost,w.balance-cost,jid,'Reserved for '||mp.label,'live');
 update public.provider_key_settings
 set spent = effective_spent + upstream_cost::integer, spent_date = today_utc
 where provider = 'jcsdo';
 return '{"ok":true,"code":"queued"}';
end $$;

revoke all on function public.get_provider_secret(text), public.create_premium_job(uuid,jsonb)
  from public, anon, authenticated;
grant execute on function public.get_provider_secret(text), public.create_premium_job(uuid,jsonb)
  to service_role;

notify pgrst, 'reload schema';
commit;
