-- After editor-jcsdo-image-failover and starter outputs. No paid option enabled on install.
begin;
set local lock_timeout='5s';
create table public.premium_prices (
  id boolean primary key default true check (id),
  prices jsonb not null default '{}' check(jsonb_typeof(prices)='object'),
  enabled text[] not null default '{}',
  finance jsonb not null default '{"usdMmk":5700,"packUsd":2.7,"packCredits":50000,"mmkPerCredit":20,"margin":50}' check(jsonb_typeof(finance)='object')
);
alter table public.premium_prices enable row level security;
revoke all on public.premium_prices from public,anon,authenticated;
grant select, update on public.premium_prices to service_role;
insert into public.premium_prices default values;

-- These two rows are FK anchors only. They must never be active in ordinary create_jobs.
alter table public.model_prices drop constraint model_prices_provider_check,
 add constraint model_prices_provider_check check (
  provider in ('topapi','flow2api') or (provider='jcsdo' and (
   (kind='image' and model_key='image.jpi.nano-banana-2' and provider_model is not distinct from 'model-5c508b68-dfb0-463c-bc6f-5753459b7141' and provider_quality is not distinct from '1k' and credits=1)
   or (not active and ((model_key='premium.seedance' and kind='video' and provider_model is not distinct from 'bytedance/seedance-2.5') or
     (model_key='premium.grok' and kind='video' and provider_model is not distinct from 'model-60368777-545f-4804-bf5c-4fcfa9fbd39d') or
     (model_key='premium.lite' and kind='video' and provider_model is not distinct from 'xai/grok-imagine-video-1.5-lite') or
     (model_key='premium.mini' and kind='video' and provider_model is not distinct from 'model-62d69b66-c20c-4c4f-835e-953199dc3096') or
     (model_key='premium.kling' and kind='video' and provider_model is not distinct from 'model-ee1de0db-6785-4813-b898-d4ff62e56857') or
     (model_key='premium.grokimg' and kind='image' and provider_model is not distinct from 'xai/grok-imagine-image-2.0') or
     (model_key='premium.gpt' and kind='image' and provider_model is not distinct from 'openai-compatible-image') or
     (model_key='premium.flux' and kind='image' and provider_model is not distinct from 'flux-2-klein-4b'))))));
insert into public.model_prices(model_key,kind,label,provider,provider_model,credits,active) values
 ('premium.seedance','video','Seedance 2.5','jcsdo','bytedance/seedance-2.5',1,false),
 ('premium.grok','video','Grok Imagine 1.5','jcsdo','model-60368777-545f-4804-bf5c-4fcfa9fbd39d',1,false),
 ('premium.lite','video','Grok Imagine 1.5 Lite','jcsdo','xai/grok-imagine-video-1.5-lite',1,false),
 ('premium.mini','video','Seedance 2.0 Mini','jcsdo','model-62d69b66-c20c-4c4f-835e-953199dc3096',1,false),
 ('premium.kling','video','Kling 3.0 Video','jcsdo','model-ee1de0db-6785-4813-b898-d4ff62e56857',1,false),
 ('premium.grokimg','image','Grok Imagine Image 2.0','jcsdo','xai/grok-imagine-image-2.0',1,false),
 ('premium.gpt','image','GPT Image 2','jcsdo','openai-compatible-image',1,false),
 ('premium.flux','image','FLUX.2 Klein','jcsdo','flux-2-klein-4b',1,false);
alter table public.jobs drop constraint jobs_aspect_ratio_check,
 add constraint jobs_aspect_ratio_check check(aspect_ratio is null or aspect_ratio in ('16:9','9:16','1:1','4:3') or (provider='jcsdo' and model_key like 'premium.%' and aspect_ratio in ('3:4','3:2','2:3','21:9','auto'))),
 drop constraint jobs_images_video_only,
 add constraint jobs_images_video_only check(not(provider_inputs ? 'images') or kind='video' or (provider='jcsdo' and model_key like 'premium.%')),
 drop constraint jobs_provider_known,
 add constraint jobs_provider_known check (
  provider in ('topapi','flow2api') or (provider='jcsdo' and (
   (kind='image' and model_key='image.jpi.nano-banana-2' and provider_model is not distinct from 'model-5c508b68-dfb0-463c-bc6f-5753459b7141' and provider_quality is not distinct from '1k' and provider_inputs='{}'::jsonb and aspect_ratio is not null and aspect_ratio in ('16:9','9:16','1:1') and batch_key ~ '^editor-jpi-[0-9a-f-]{36}$')
   or (credits>0 and batch_key ~ '^premium-[0-9a-f-]{36}$' and aspect_ratio is not null and ((model_key='premium.seedance' and kind='video' and provider_model is not distinct from 'bytedance/seedance-2.5') or
     (model_key='premium.grok' and kind='video' and provider_model is not distinct from 'model-60368777-545f-4804-bf5c-4fcfa9fbd39d') or
     (model_key='premium.lite' and kind='video' and provider_model is not distinct from 'xai/grok-imagine-video-1.5-lite') or
     (model_key='premium.mini' and kind='video' and provider_model is not distinct from 'model-62d69b66-c20c-4c4f-835e-953199dc3096') or
     (model_key='premium.kling' and kind='video' and provider_model is not distinct from 'model-ee1de0db-6785-4813-b898-d4ff62e56857') or
     (model_key='premium.grokimg' and kind='image' and provider_model is not distinct from 'xai/grok-imagine-image-2.0') or
     (model_key='premium.gpt' and kind='image' and provider_model is not distinct from 'openai-compatible-image') or
     (model_key='premium.flux' and kind='image' and provider_model is not distinct from 'flux-2-klein-4b'))))));

create function public.save_premium_prices(_actor uuid,_rates jsonb) returns void
language plpgsql security definer set search_path='' as $$
begin
 if public.has_role(_actor,'admin') is not true or jsonb_typeof(_rates->'prices') is distinct from 'object' or jsonb_typeof(_rates->'enabled') is distinct from 'array' then raise exception 'Invalid pricing request'; end if;
 if exists(select 1 from jsonb_each(_rates->'prices') where value <> 'null'::jsonb and (jsonb_typeof(value)<>'number' or value::text !~ '^[1-9][0-9]{0,4}$' or (value::text)::int>10000)) then raise exception 'Invalid price';end if;
 update public.premium_prices set prices=_rates->'prices',finance=_rates->'finance',enabled=array(select jsonb_array_elements_text(_rates->'enabled')) where id;
 if not found then raise exception 'Missing pricing'; end if;
 insert into public.admin_audit_log(actor_id,action,target,detail) values(_actor,'premium.update','premium',_rates);
end $$;

create function public.create_premium_job(_user uuid,_request jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
 s public.app_settings; u public.user_profiles; w public.wallets; mp public.model_prices; rates public.premium_prices;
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
 return '{"ok":true,"code":"queued"}';
end $$;
revoke all on function public.create_premium_job(uuid,jsonb),public.save_premium_prices(uuid,jsonb) from public,anon,authenticated;
grant execute on function public.create_premium_job(uuid,jsonb),public.save_premium_prices(uuid,jsonb) to service_role;
notify pgrst,'reload schema';
commit;
