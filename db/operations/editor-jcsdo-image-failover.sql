-- Run after scene-fpi-controls.sql and the Editor operations. Inert until opted in.
begin;
set local lock_timeout = '4s';

alter table public.model_prices
  drop constraint model_prices_provider_check,
  drop constraint model_prices_image_provider,
  add constraint model_prices_provider_check check (
    provider in ('topapi','flow2api') or
    (provider='jcsdo' and kind='image' and model_key='image.jpi.nano-banana-2'
      and provider_model is not distinct from 'model-5c508b68-dfb0-463c-bc6f-5753459b7141'
      and provider_quality is not distinct from '1k' and credits=1)),
  add constraint model_prices_image_provider check (
    kind='video' or provider in ('topapi','jcsdo') or
    (provider='flow2api' and provider_model is not null and model_key='image.fpi.'||provider_model
     and provider_model in ('nano-banana-3','gemini-3.1-flash-image','gemini-3.1-flash-lite-image')));

alter table public.jobs
  drop constraint jobs_provider_known,
  drop constraint jobs_image_provider,
  add constraint jobs_provider_known check (
    provider in ('topapi','flow2api') or
    (provider='jcsdo' and kind='image' and model_key='image.jpi.nano-banana-2'
      and provider_model is not distinct from 'model-5c508b68-dfb0-463c-bc6f-5753459b7141'
      and provider_quality is not distinct from '1k' and provider_inputs='{}'::jsonb
      and aspect_ratio is not null and aspect_ratio in ('16:9','9:16','1:1')
      and batch_key ~ '^editor-jpi-[0-9a-f-]{36}$')),
  add constraint jobs_image_provider check (
    kind='video' or provider in ('topapi','jcsdo') or
    (provider='flow2api' and provider_model is not null and model_key='image.fpi.'||provider_model
     and provider_model in ('nano-banana-3','gemini-3.1-flash-image','gemini-3.1-flash-lite-image')));

insert into public.model_prices
  (model_key,kind,label,blurb,provider,provider_model,provider_quality,credits,sort,active)
values ('image.jpi.nano-banana-2','image','Editor image recovery · JPI',
        'Only for refunded Editor overloads','jcsdo','model-5c508b68-dfb0-463c-bc6f-5753459b7141','1k',1,200,false)
on conflict (model_key) do nothing;

-- Lock the project before reserving. No new job can escape without its slot,
-- even if the feeder crashes or two processes observe the same failed job.
create or replace function public.reserve_editor_image_failover(
  _user uuid, _project uuid, _source uuid, _revision timestamptz
) returns text language plpgsql security definer set search_path='' as $$
declare
  p public.editor_projects;
  j public.jobs;
  idx integer;
  key text := 'editor-jpi-' || _source::text;
  response jsonb;
  replacement uuid;
begin
  select * into p from public.editor_projects
    where user_id=_user and id=_project and status='generating' and scene_mode='image'
      and updated_at=_revision and jsonb_typeof(scene_jobs->'slots')='array'
    for update;
  if not found then return 'stale'; end if;

  select (ord-1)::integer into idx
    from jsonb_array_elements_text(p.scene_jobs->'slots') with ordinality s(id,ord)
    where id=_source::text;
  if idx is null or idx not between 0 and 59 then return 'skip'; end if;

  select * into j from public.jobs
    where id=_source and user_id=_user and kind='image' and provider in ('topapi','flow2api')
      and status='failed' and error_code='PROVIDER_OVERLOADED'
      and dispatch_state <> 'uncertain' and result_path is null and finished_at is not null
      and aspect_ratio in ('16:9','9:16','1:1')
      and (batch_key='editor-'||(p.scene_jobs->>'runId')||'-'||idx::text
           or batch_key ~ ('^editor-'||_project::text||'-image-[0-9]{13}$'))
    for share;
  if not found then return 'skip'; end if;
  if not exists (
    select 1 from public.credit_ledger
    where job_id=j.id and user_id=_user and kind='refund' and delta=j.credits and mode='live'
  ) then return 'skip'; end if;
  if j.credits=0 and not exists (
    select 1 from public.wallets where user_id=_user and free_images>0
      and j.free_output_kind='image' and free_images_revision=j.free_output_revision
  ) then return 'skip'; end if;
  if not exists (select 1 from public.model_prices where model_key='image.jpi.nano-banana-2'
      and provider='jcsdo' and active for share) then return 'disabled'; end if;

  -- The original request and reservation stay immutable. The normal credit
  -- function rejects a changed quote, including a depleted free allowance.
  response := public.create_jobs(_user,key,jsonb_build_array(jsonb_build_object(
    'model_key','image.jpi.nano-banana-2','prompt',j.prompt,
    'aspect_ratio',j.aspect_ratio,'expected_total',least(j.credits,1))));
  if response->>'ok' is distinct from 'true' then
    if response->>'code' in ('concurrency_limit','rate_limit') and response->>'limit' is distinct from '0'
      then return 'wait'; end if;
    return 'skip';
  end if;
  replacement := (response->'job_ids'->>0)::uuid;
  if not exists(select 1 from public.jobs where id=replacement and user_id=_user
      and provider='jcsdo' and batch_key=key and prompt=j.prompt and aspect_ratio=j.aspect_ratio)
    then raise exception 'Invalid Editor replacement'; end if;
  update public.editor_projects set
    scene_jobs=jsonb_set(p.scene_jobs,array['slots',idx::text],to_jsonb(replacement),false),
    updated_at=greatest(clock_timestamp(),p.updated_at+interval '1 millisecond')
    where id=p.id and user_id=_user;
  return 'reserved';
end $$;

revoke all on function public.reserve_editor_image_failover(uuid,uuid,uuid,timestamptz)
  from public,anon,authenticated;
grant execute on function public.reserve_editor_image_failover(uuid,uuid,uuid,timestamptz) to service_role;
notify pgrst,'reload schema';
commit;
