-- Independent Flow Supabase. Run atomically after scene-pack.sql.
-- A zero-cost job permanently records that its funding was a starter output.
set local lock_timeout='5s';
do $$
begin
  if (select md5(prosrc) from pg_proc where oid='public.create_jobs(uuid,text,jsonb)'::regprocedure)
      is distinct from '140d4b95af936c151a2e4cdb8384c64f'
    or (select md5(prosrc) from pg_proc where oid='public.finalize_job(uuid,text,text,text,text,text,integer)'::regprocedure)
      is distinct from 'd5e3852824e248aed0b6d3225f7176b0' then
    raise exception 'Billing functions changed. Review before applying.';
  end if;
end $$;

alter table public.app_settings add column starter_enabled boolean not null default true;
alter table public.wallets
  add column free_images integer not null default 3 check (free_images between 0 and 3),
  add column free_videos integer not null default 2 check (free_videos between 0 and 2);
alter table public.jobs drop constraint jobs_credits_check,
  add constraint jobs_credits_check check (credits >= 0);

create or replace function public.create_jobs(_user uuid, _batch_key text, _items jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  s public.app_settings; w public.wallets; mp public.model_prices;
  n integer; active_n integer; recent_n integer; total integer := 0; bal integer;
  item jsonb; i integer := 0; jid uuid; ids uuid[] := '{}'; p text; ar text; v text; vd text; vi jsonb;
  costs integer[] := array[]::integer[]; cost integer;
  m text; imgs jsonb; cnt integer; owned integer;
begin
  if _user is null or _batch_key is null or char_length(_batch_key) not between 8 and 64 then
    return jsonb_build_object('ok', false, 'code', 'bad_request');
  end if;
  if jsonb_typeof(_items) is distinct from 'array' then return jsonb_build_object('ok', false, 'code', 'bad_request'); end if;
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
    select * into mp from public.model_prices where model_key = item->>'model_key' and active for share;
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
    m := coalesce(item->>'video_image_mode', 'text');
    imgs := coalesce(item->'images', '[]'::jsonb);
    if jsonb_typeof(imgs) <> 'array' then return jsonb_build_object('ok', false, 'code', 'bad_images'); end if;
    cnt := jsonb_array_length(imgs);
    if mp.kind = 'video' and mp.provider = 'topapi' then
      if coalesce(item->>'aspect_ratio', '') not in ('16:9', '9:16') then
        return jsonb_build_object('ok', false, 'code', 'bad_aspect_ratio');
      end if;
      if coalesce(item->>'voice', '') not in ('', 'aria', 'helio')
         or char_length(btrim(coalesce(item->>'voice_description', ''))) > 600 then
        return jsonb_build_object('ok', false, 'code', 'bad_voice');
      end if;
      if m not in ('text', 'startFrame', 'startAndEnd', 'reference')
         or (m = 'text' and cnt <> 0) or (m = 'startFrame' and cnt <> 1)
         or (m = 'startAndEnd' and cnt <> 2) or (m = 'reference' and cnt not between 1 and 5) then
        return jsonb_build_object('ok', false, 'code', 'bad_images');
      end if;
      if cnt > 0 then
        if exists (select 1 from jsonb_array_elements(imgs) e
                   where jsonb_typeof(e) <> 'string'
                      or (e #>> '{}') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') then
          return jsonb_build_object('ok', false, 'code', 'bad_images');
        end if;
        -- Every image must be this person's own upload; the rows are held so a clean-up can't remove them mid-submit.
        select count(*) into owned from (
          select x.id from public.video_inputs x
          where x.user_id = _user and x.id in (select (e #>> '{}')::uuid from jsonb_array_elements(imgs) e)
          for share) held;
        if owned <> cnt then return jsonb_build_object('ok', false, 'code', 'bad_images'); end if;
      end if;
    elsif m <> 'text' or cnt <> 0 then
      return jsonb_build_object('ok', false, 'code', 'bad_images');
    end if;
    -- Only mutate the locked wallet snapshot until every item and the total are valid.
    cost := mp.credits;
    if s.starter_enabled and mp.kind = 'image' and w.free_images > 0 then
      w.free_images := w.free_images - 1;
      cost := 0;
    elsif s.starter_enabled and mp.kind = 'video' and w.free_videos > 0 then
      w.free_videos := w.free_videos - 1;
      cost := 0;
    end if;
    costs := array_append(costs, cost);
    total := total + cost;
  end loop;

  -- Compare only. Neither the quote nor any other browser field sets a price.
  if (_items->0) ? 'expected_total' and (_items->0->'expected_total') is distinct from to_jsonb(total) then
    return jsonb_build_object('ok', false, 'code', 'quote_changed');
  end if;
  if w.balance < total then
    return jsonb_build_object('ok', false, 'code', 'insufficient_credits', 'needed', total, 'balance', w.balance);
  end if;

  bal := w.balance; ids := '{}';
  for item in select * from jsonb_array_elements(_items) loop
    select * into mp from public.model_prices where model_key = item->>'model_key' and active for share;
    cost := costs[i+1];
    p := btrim(item->>'prompt');
    ar := null; vi := '{}'::jsonb;
    if mp.kind = 'image' then
      ar := item->>'aspect_ratio';
    elsif mp.provider = 'topapi' then
      ar := item->>'aspect_ratio';
      v := coalesce(item->>'voice', ''); vd := btrim(coalesce(item->>'voice_description', ''));
      m := coalesce(item->>'video_image_mode', 'text');
      vi := jsonb_build_object('duration', 10, 'video_image_mode', m);
      if m <> 'text' then vi := vi || jsonb_build_object('images', item->'images'); end if;
      if v <> '' then vi := vi || jsonb_build_object('voice', v); end if;
      if vd <> '' then vi := vi || jsonb_build_object('voice_description', vd); end if;
    end if;
    insert into public.jobs (user_id, batch_key, idempotency_key, kind, model_key, model_label, provider,
        provider_service, provider_quality, provider_model, prompt, aspect_ratio, credits, provider_inputs)
      values (_user, _batch_key, _batch_key || ':' || lpad(i::text, 3, '0'), mp.kind, mp.model_key, mp.label, mp.provider,
        mp.provider_service, mp.provider_quality, mp.provider_model, p, ar, cost, vi)
      returning id into jid;
    bal := bal - cost;
    insert into public.credit_ledger (user_id, kind, delta, balance_after, job_id, note)
      values (_user, 'reserve', -cost, bal, jid,
        case when cost = 0 then 'Free ' || mp.kind || ' reserved for ' else 'Reserved for ' end || mp.label);
    ids := ids || jid; i := i + 1;
  end loop;
  update public.wallets set balance = bal, free_images = w.free_images, free_videos = w.free_videos, updated_at = now() where user_id = _user;
  return jsonb_build_object('ok', true, 'replayed', false, 'job_ids', to_jsonb(ids), 'total', total, 'balance', bal);
end $$;

create or replace function public.finalize_job(
  _job uuid, _outcome text, _error_code text default null, _error_message text default null,
  _result_path text default null, _result_mime text default null, _result_bytes integer default null)
returns text language plpgsql security definer set search_path = '' as $$
declare j public.jobs; bal integer;
begin
  if _outcome is null or _outcome not in ('succeeded', 'failed', 'canceled') then raise exception 'bad outcome'; end if;
  select * into j from public.jobs where id = _job for update;
  if not found then return 'not_found'; end if;
  if j.status in ('succeeded', 'failed', 'canceled') then return 'already_final'; end if;
  if _outcome = 'succeeded' then
    select balance into bal from public.wallets where user_id = j.user_id for update;
    insert into public.credit_ledger (user_id, kind, delta, balance_after, job_id, note)
      values (j.user_id, 'settle', 0, bal, j.id, case when j.credits = 0 then 'Free ' || j.kind || ' used for ' else 'Charged for ' end || j.model_label);
  else
    update public.wallets set balance = balance + j.credits,
      free_images = free_images + case when j.credits = 0 and j.kind = 'image' then 1 else 0 end,
      free_videos = free_videos + case when j.credits = 0 and j.kind = 'video' then 1 else 0 end,
      updated_at = now()
      where user_id = j.user_id returning balance into bal;
    insert into public.credit_ledger (user_id, kind, delta, balance_after, job_id, note)
      values (j.user_id, 'refund', j.credits, bal, j.id, case when j.credits = 0 then 'Free ' || j.kind || ' returned for ' else 'Returned for ' end || j.model_label);
  end if;
  update public.jobs set status = _outcome, error_code = _error_code, error_message = left(_error_message, 500),
      result_path = _result_path, result_mime = _result_mime, result_bytes = _result_bytes,
      locked_by = null, lease_expires_at = null, finished_at = now(), updated_at = now()
    where id = _job;
  update public.sandbox_leases set released_at = now() where job_id = _job and released_at is null;
  return 'ok';
end $$;

revoke all on function public.create_jobs(uuid,text,jsonb), public.finalize_job(uuid,text,text,text,text,text,integer) from public, anon, authenticated;
grant execute on function public.create_jobs(uuid,text,jsonb), public.finalize_job(uuid,text,text,text,text,text,integer) to service_role;
notify pgrst, 'reload schema';

