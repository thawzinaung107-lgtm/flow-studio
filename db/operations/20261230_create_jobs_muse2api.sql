-- Replace the current billing RPC with the Muse2API-aware version.
-- This is the complete create_jobs implementation from the current scene/Flow controls,
-- with Muse validation and snapshotting added without changing other providers.
begin;
set local lock_timeout = '5s';

create or replace function public.create_jobs(_user uuid, _batch_key text, _items jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  s public.app_settings; w public.wallets; mp public.model_prices; up public.user_profiles;
  n integer; active_n integer; recent_n integer; total integer := 0; bal integer; active_limit integer; minute_limit integer;
  item jsonb; i integer := 0; jid uuid; ids uuid[] := '{}'; p text; ar text; v text; vd text; vi jsonb;
  costs integer[] := array[]::integer[]; free_kinds text[] := array[]::text[]; free_revisions bigint[] := array[]::bigint[];
  cost integer; m text; imgs jsonb; cnt integer; owned integer; free_kind text; free_revision bigint;
begin
  if _user is null or _batch_key is null or char_length(_batch_key) not between 8 and 64 then
    return jsonb_build_object('ok', false, 'code', 'bad_request');
  end if;
  if jsonb_typeof(_items) is distinct from 'array' then
    return jsonb_build_object('ok', false, 'code', 'bad_request');
  end if;
  n := jsonb_array_length(_items);
  select * into s from public.app_settings where id;
  select * into up from public.user_profiles where user_id = _user;
  if up.status = 'suspended' then return jsonb_build_object('ok', false, 'code', 'suspended'); end if;
  active_limit := coalesce(up.max_concurrent_jobs, s.max_active_jobs_per_user);
  minute_limit := coalesce(up.max_jobs_per_minute, s.max_jobs_per_minute);
  if n < 1 or n > s.max_batch_size then
    return jsonb_build_object('ok', false, 'code', 'batch_size', 'limit', s.max_batch_size);
  end if;

  insert into public.wallets (user_id) values (_user) on conflict do nothing;
  select * into w from public.wallets where user_id = _user for update;
  select coalesce(array_agg(id order by idempotency_key), '{}') into ids
    from public.jobs where user_id = _user and batch_key = _batch_key;
  if cardinality(ids) > 0 then
    return jsonb_build_object('ok', true, 'replayed', true, 'job_ids', to_jsonb(ids), 'balance', w.balance);
  end if;
  if not s.commercial_terms_verified then return jsonb_build_object('ok', false, 'code', 'generation_disabled'); end if;

  select count(*) into active_n from public.jobs
    where user_id = _user and status in ('queued', 'dispatching', 'running');
  if active_n + n > active_limit then
    return jsonb_build_object('ok', false, 'code', 'concurrency_limit', 'limit', active_limit, 'active', active_n);
  end if;
  select count(*) into recent_n from public.jobs
    where user_id = _user and created_at > now() - interval '1 minute';
  if recent_n + n > minute_limit then
    return jsonb_build_object('ok', false, 'code', 'rate_limit', 'limit', minute_limit);
  end if;

  for item in select * from jsonb_array_elements(_items) loop
    select * into mp from public.model_prices where model_key = item->>'model_key' and active for share;
    if not found then return jsonb_build_object('ok', false, 'code', 'unknown_model'); end if;
    if (mp.kind = 'image' and not s.image_generation_enabled)
       or (mp.kind = 'video' and not s.video_generation_enabled)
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

    if mp.kind = 'video' then
      if mp.provider = 'muse2api' then
        if coalesce(item->>'aspect_ratio', '') not in ('16:9', '9:16', '1:1') then
          return jsonb_build_object('ok', false, 'code', 'bad_aspect_ratio');
        end if;
      elsif mp.provider = 'flow2api' then
        item := item || jsonb_build_object('aspect_ratio', coalesce(item->>'aspect_ratio', '16:9'));
        vi := public.scene_flow_options(item);
        if public.scene_flow_valid(mp.provider_model, vi) is not true then
          return jsonb_build_object('ok', false, 'code', 'bad_controls');
        end if;
        if mp.provider_model = 'omni-1.2-flash-extend' and not exists (
          select 1 from public.jobs j where j.id = (vi->>'source_job')::uuid and j.user_id = _user and j.status = 'succeeded'
            and j.provider = 'flow2api' and j.provider_model in ('omni-1.2-flash', 'omni-1.2-flash-extend')
            and j.aspect_ratio = item->>'aspect_ratio' and j.provider_inputs ? 'duration'
        ) then return jsonb_build_object('ok', false, 'code', 'bad_source'); end if;
      end if;

      if mp.provider = 'muse2api' then
        if item ?| array['voice', 'voice_description'] then
          return jsonb_build_object('ok', false, 'code', 'bad_voice');
        end if;
        if item - array['model_key', 'prompt', 'aspect_ratio', 'expected_total', 'video_image_mode', 'images'] <> '{}'::jsonb
           or m <> 'text' or cnt <> 0 then
          return jsonb_build_object('ok', false, 'code', 'bad_images');
        end if;
      else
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
          select count(*) into owned from (
            select x.id from public.video_inputs x
            where x.user_id = _user and x.id in (select (e #>> '{}')::uuid from jsonb_array_elements(imgs) e)
            for share) held;
          if owned <> cnt then return jsonb_build_object('ok', false, 'code', 'bad_images'); end if;
        end if;
      end if;
    elsif mp.provider = 'muse2api' then
      if item ?| array['voice', 'voice_description'] then
        return jsonb_build_object('ok', false, 'code', 'bad_voice');
      end if;
      if item - array['model_key', 'prompt', 'aspect_ratio', 'expected_total'] <> '{}'::jsonb then
        return jsonb_build_object('ok', false, 'code', 'bad_images');
      end if;
    elsif m <> 'text' or cnt <> 0 then
      return jsonb_build_object('ok', false, 'code', 'bad_images');
    end if;

    vi := case when mp.provider = 'flow2api' then public.scene_flow_options(item) else '{}'::jsonb end;
    cost := public.scene_flow_credit_cost(mp.model_key, mp.credits, vi);
    free_kind := null; free_revision := null;
    if s.starter_enabled and mp.kind = 'image' and w.free_images > 0 then
      w.free_images := w.free_images - 1; cost := 0; free_kind := 'image'; free_revision := w.free_images_revision;
    elsif s.starter_enabled and mp.kind = 'video' and w.free_videos > 0 then
      w.free_videos := w.free_videos - 1; cost := 0; free_kind := 'video'; free_revision := w.free_videos_revision;
    end if;
    costs := array_append(costs, cost);
    free_kinds := array_append(free_kinds, free_kind);
    free_revisions := array_append(free_revisions, free_revision);
    total := total + cost;
  end loop;

  if (_items->0) ? 'expected_total' and (_items->0->'expected_total') is distinct from to_jsonb(total) then
    return jsonb_build_object('ok', false, 'code', 'quote_changed');
  end if;
  if w.balance < total then
    return jsonb_build_object('ok', false, 'code', 'insufficient_credits', 'needed', total, 'balance', w.balance);
  end if;

  bal := w.balance; ids := '{}'; i := 0;
  for item in select * from jsonb_array_elements(_items) loop
    select * into mp from public.model_prices where model_key = item->>'model_key' and active for share;
    cost := costs[i + 1]; free_kind := free_kinds[i + 1]; free_revision := free_revisions[i + 1];
    p := btrim(item->>'prompt'); ar := null; vi := '{}'::jsonb;
    if mp.kind = 'image' then
      ar := item->>'aspect_ratio';
    elsif mp.provider = 'muse2api' then
      ar := item->>'aspect_ratio';
      vi := '{}'::jsonb;
    elsif mp.provider = 'flow2api' then
      ar := coalesce(item->>'aspect_ratio', '16:9');
      vi := public.scene_flow_options(item);
    elsif mp.provider = 'topapi' then
      ar := item->>'aspect_ratio'; v := coalesce(item->>'voice', ''); vd := btrim(coalesce(item->>'voice_description', ''));
      m := coalesce(item->>'video_image_mode', 'text');
      vi := jsonb_build_object('duration', 10, 'video_image_mode', m);
      if m <> 'text' then vi := vi || jsonb_build_object('images', item->'images'); end if;
      if v <> '' then vi := vi || jsonb_build_object('voice', v); end if;
      if vd <> '' then vi := vi || jsonb_build_object('voice_description', vd); end if;
    end if;
    insert into public.jobs (user_id, batch_key, idempotency_key, kind, model_key, model_label, provider,
        provider_service, provider_quality, provider_model, prompt, aspect_ratio, credits, provider_inputs,
        free_output_kind, free_output_revision)
      values (_user, _batch_key, _batch_key || ':' || lpad(i::text, 3, '0'), mp.kind, mp.model_key, mp.label, mp.provider,
        mp.provider_service, mp.provider_quality, mp.provider_model, p, ar, cost, vi, free_kind, free_revision)
      returning id into jid;
    bal := bal - cost;
    insert into public.credit_ledger (user_id, kind, delta, balance_after, job_id, note, mode)
      values (_user, 'reserve', -cost, bal, jid,
        case when cost = 0 then 'Free ' || mp.kind || ' reserved for ' else 'Reserved for ' end || mp.label, 'live');
    ids := ids || jid; i := i + 1;
  end loop;
  update public.wallets set balance = bal, free_images = w.free_images, free_videos = w.free_videos, updated_at = now() where user_id = _user;
  return jsonb_build_object('ok', true, 'replayed', false, 'job_ids', to_jsonb(ids), 'total', total, 'balance', bal);
end
$$;

revoke all on function public.create_jobs(uuid, text, jsonb) from public, anon, authenticated;
grant execute on function public.create_jobs(uuid, text, jsonb) to service_role;
notify pgrst, 'reload schema';
commit;
