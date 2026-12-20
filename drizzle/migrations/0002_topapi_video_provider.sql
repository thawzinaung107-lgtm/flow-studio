alter table public.app_settings add column topapi_video_enabled boolean not null default false;

alter table public.model_prices add constraint model_prices_image_provider check (kind = 'video' or provider = 'topapi');
update public.model_prices set label = 'Flow2API · ' || label where provider = 'flow2api' and label not like 'Flow2API%';
insert into public.model_prices (model_key, kind, label, blurb, provider, provider_service, provider_quality, provider_model, credits, sort)
  values ('video.topapi.omni-flash-10s', 'video', 'TopAPI · Omni Flash · 10s', '10-second clip with sound, wide or tall', 'topapi', 'veo', null, 'omniFlash', 70, 150);

alter table public.jobs add column provider_inputs jsonb not null default '{}'::jsonb;
alter table public.jobs
  add constraint jobs_provider_known check (provider in ('topapi', 'flow2api')),
  add constraint jobs_image_provider check (kind = 'video' or provider = 'topapi'),
  add constraint jobs_inputs_object check (jsonb_typeof(provider_inputs) = 'object'),
  add constraint jobs_flow_video_shape check (provider <> 'flow2api' or (aspect_ratio is null and provider_inputs = '{}'::jsonb)),
  add constraint jobs_topapi_video_shape check (
    not (kind = 'video' and provider = 'topapi')
    or (provider_service = 'veo' and provider_model = 'omniFlash'
        and aspect_ratio in ('16:9', '9:16')
        and (provider_inputs->>'duration') = '10'
        and (provider_inputs->>'video_image_mode') = 'text'
        and coalesce(provider_inputs->>'voice', 'aria') in ('aria', 'helio')
        and char_length(coalesce(provider_inputs->>'voice_description', '')) <= 600));

-- What a job asks for is fixed when it is submitted: provider, model, prompt, price and inputs.
create or replace function public.jobs_keep_submitted_inputs()
returns trigger language plpgsql set search_path = public as $$
begin
  if new.user_id is distinct from old.user_id or new.kind is distinct from old.kind
     or new.model_key is distinct from old.model_key or new.provider is distinct from old.provider
     or new.provider_service is distinct from old.provider_service
     or new.provider_quality is distinct from old.provider_quality
     or new.provider_model is distinct from old.provider_model
     or new.prompt is distinct from old.prompt or new.aspect_ratio is distinct from old.aspect_ratio
     or new.credits is distinct from old.credits or new.provider_inputs is distinct from old.provider_inputs
     or new.idempotency_key is distinct from old.idempotency_key then
    raise exception 'A job''s provider, model, prompt, price and inputs are fixed at submit' using errcode = 'FS002';
  end if;
  return new;
end $$;
revoke all on function public.jobs_keep_submitted_inputs() from public, anon, authenticated;
create trigger jobs_keep_submitted_inputs before update on public.jobs
  for each row execute function public.jobs_keep_submitted_inputs();

create or replace function public.create_jobs(_user uuid, _batch_key text, _items jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  s public.app_settings; w public.wallets; mp public.model_prices;
  n integer; active_n integer; recent_n integer; total integer := 0; bal integer;
  item jsonb; i integer := 0; jid uuid; ids uuid[] := '{}'; p text; ar text; v text; vd text; vi jsonb;
begin
  if _user is null or _batch_key is null or char_length(_batch_key) not between 8 and 64 then
    return jsonb_build_object('ok', false, 'code', 'bad_request');
  end if;
  if jsonb_typeof(_items) <> 'array' then return jsonb_build_object('ok', false, 'code', 'bad_request'); end if;
  n := jsonb_array_length(_items);
  select * into s from public.app_settings where id;
  if n < 1 or n > s.max_batch_size then
    return jsonb_build_object('ok', false, 'code', 'batch_size', 'limit', s.max_batch_size);
  end if;

  insert into public.wallets (user_id) values (_user) on conflict do nothing;
  select * into w from public.wallets where user_id = _user for update; -- serialises all submits per user

  select coalesce(array_agg(id order by idempotency_key), '{}') into ids
    from public.jobs where user_id = _user and batch_key = _batch_key;
  if cardinality(ids) > 0 then
    return jsonb_build_object('ok', true, 'replayed', true, 'job_ids', to_jsonb(ids), 'balance', w.balance);
  end if;

  if not s.commercial_terms_verified then return jsonb_build_object('ok', false, 'code', 'generation_disabled'); end if;

  select count(*) into active_n from public.jobs
    where user_id = _user and status in ('queued', 'dispatching', 'running');
  if active_n + n > s.max_active_jobs_per_user then
    return jsonb_build_object('ok', false, 'code', 'concurrency_limit', 'limit', s.max_active_jobs_per_user, 'active', active_n);
  end if;
  select count(*) into recent_n from public.jobs
    where user_id = _user and created_at > now() - interval '1 minute';
  if recent_n + n > s.max_jobs_per_minute then
    return jsonb_build_object('ok', false, 'code', 'rate_limit', 'limit', s.max_jobs_per_minute);
  end if;

  for item in select * from jsonb_array_elements(_items) loop
    select * into mp from public.model_prices where model_key = item->>'model_key' and active;
    if not found then return jsonb_build_object('ok', false, 'code', 'unknown_model'); end if;
    if (mp.kind = 'image' and not s.image_generation_enabled) or (mp.kind = 'video' and not s.video_generation_enabled)
       or (mp.kind = 'video' and mp.provider = 'topapi' and not s.topapi_video_enabled) then
      return jsonb_build_object('ok', false, 'code', 'generation_disabled');
    end if;
    p := btrim(coalesce(item->>'prompt', ''));
    if char_length(p) not between 1 and 4000 then return jsonb_build_object('ok', false, 'code', 'bad_prompt'); end if;
    if mp.kind = 'image' and coalesce(item->>'aspect_ratio', '') not in ('1:1', '16:9', '9:16', '4:3') then
      return jsonb_build_object('ok', false, 'code', 'bad_aspect_ratio');
    end if;
    if mp.kind = 'video' and mp.provider = 'topapi' then
      if coalesce(item->>'aspect_ratio', '') not in ('16:9', '9:16') then
        return jsonb_build_object('ok', false, 'code', 'bad_aspect_ratio');
      end if;
      if coalesce(item->>'voice', '') not in ('', 'aria', 'helio')
         or char_length(btrim(coalesce(item->>'voice_description', ''))) > 600 then
        return jsonb_build_object('ok', false, 'code', 'bad_voice');
      end if;
    end if;
    total := total + mp.credits;
  end loop;

  if w.balance < total then
    return jsonb_build_object('ok', false, 'code', 'insufficient_credits', 'needed', total, 'balance', w.balance);
  end if;

  bal := w.balance; ids := '{}';
  for item in select * from jsonb_array_elements(_items) loop
    select * into mp from public.model_prices where model_key = item->>'model_key' and active;
    p := btrim(item->>'prompt');
    ar := null; vi := '{}'::jsonb;
    if mp.kind = 'image' then
      ar := item->>'aspect_ratio';
    elsif mp.provider = 'topapi' then
      ar := item->>'aspect_ratio';
      v := coalesce(item->>'voice', ''); vd := btrim(coalesce(item->>'voice_description', ''));
      vi := jsonb_build_object('duration', 10, 'video_image_mode', 'text');
      if v <> '' then vi := vi || jsonb_build_object('voice', v); end if;
      if vd <> '' then vi := vi || jsonb_build_object('voice_description', vd); end if;
    end if;
    insert into public.jobs (user_id, batch_key, idempotency_key, kind, model_key, model_label, provider,
        provider_service, provider_quality, provider_model, prompt, aspect_ratio, credits, provider_inputs)
      values (_user, _batch_key, _batch_key || ':' || lpad(i::text, 3, '0'), mp.kind, mp.model_key, mp.label, mp.provider,
        mp.provider_service, mp.provider_quality, mp.provider_model, p, ar, mp.credits, vi)
      returning id into jid;
    bal := bal - mp.credits;
    insert into public.credit_ledger (user_id, kind, delta, balance_after, job_id, note)
      values (_user, 'reserve', -mp.credits, bal, jid, 'Reserved for ' || mp.label);
    ids := ids || jid; i := i + 1;
  end loop;
  update public.wallets set balance = bal, updated_at = now() where user_id = _user;
  return jsonb_build_object('ok', true, 'replayed', false, 'job_ids', to_jsonb(ids), 'total', total, 'balance', bal);
end $$;
revoke all on function public.create_jobs(uuid, text, jsonb) from public, anon, authenticated;
grant execute on function public.create_jobs(uuid, text, jsonb) to service_role;
