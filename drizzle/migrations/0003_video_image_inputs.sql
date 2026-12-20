create table public.video_inputs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  path text not null unique,
  mime text not null check (mime in ('image/jpeg', 'image/png', 'image/webp')),
  bytes integer not null check (bytes between 1 and 8388608),
  created_at timestamptz not null default now(),
  constraint video_inputs_own_folder check (path like user_id::text || '/%')
);
create index video_inputs_user on public.video_inputs (user_id, created_at desc);
grant select (id, user_id, mime, bytes, created_at) on public.video_inputs to authenticated;
grant all on public.video_inputs to service_role;
alter table public.video_inputs enable row level security;
create policy "Users read own video inputs" on public.video_inputs for select to authenticated using (auth.uid() = user_id);

-- An uploaded input is never edited: a job that names it always gets the same file.
create or replace function public.video_inputs_no_update()
returns trigger language plpgsql set search_path = public as $$
begin
  raise exception 'Video inputs cannot be changed after upload' using errcode = 'FS003';
end $$;
revoke all on function public.video_inputs_no_update() from public, anon, authenticated;
create trigger video_inputs_no_update before update on public.video_inputs
  for each row execute function public.video_inputs_no_update();

create index jobs_input_images on public.jobs using gin ((provider_inputs -> 'images'));

-- The shape TopAPI video inputs may take: text only, or a documented image mode with the exact image count.
create or replace function public.topapi_video_inputs_ok(i jsonb)
returns boolean language plpgsql immutable set search_path = public as $$
declare m text; n integer; e jsonb;
begin
  if i is null or jsonb_typeof(i) <> 'object' then return false; end if;
  if coalesce(i->>'duration', '') <> '10' then return false; end if;
  if coalesce(i->>'voice', 'aria') not in ('aria', 'helio') then return false; end if;
  if char_length(coalesce(i->>'voice_description', '')) > 600 then return false; end if;
  m := coalesce(i->>'video_image_mode', '');
  if m = 'text' then return not (i ? 'images'); end if;
  if m not in ('startFrame', 'startAndEnd', 'reference') then return false; end if;
  if jsonb_typeof(i->'images') is distinct from 'array' then return false; end if;
  n := jsonb_array_length(i->'images');
  if (m = 'startFrame' and n <> 1) or (m = 'startAndEnd' and n <> 2) or (m = 'reference' and n not between 1 and 5) then return false; end if;
  for e in select * from jsonb_array_elements(i->'images') loop
    if jsonb_typeof(e) <> 'string' or (e #>> '{}') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then return false; end if;
  end loop;
  return true;
end $$;

alter table public.jobs drop constraint jobs_topapi_video_shape;
alter table public.jobs
  add constraint jobs_topapi_video_shape check (
    not (kind = 'video' and provider = 'topapi')
    or (provider_service = 'veo' and provider_model = 'omniFlash'
        and aspect_ratio in ('16:9', '9:16')
        and public.topapi_video_inputs_ok(provider_inputs))),
  add constraint jobs_images_topapi_video_only check (
    not (provider_inputs ? 'images') or (kind = 'video' and provider = 'topapi'));

create or replace function public.video_input_in_use(_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.jobs j
    where j.status in ('queued', 'dispatching', 'running', 'needs_review')
      and (j.provider_inputs -> 'images') ? _id::text)
$$;

create or replace function public.register_video_input(_user uuid, _path text, _mime text, _bytes integer)
returns jsonb language plpgsql security definer set search_path = public as $$
declare n integer; new_id uuid;
begin
  if _user is null then return jsonb_build_object('ok', false, 'code', 'bad_request'); end if;
  perform pg_advisory_xact_lock(hashtext('video_inputs:' || _user::text));
  select count(*) into n from public.video_inputs where user_id = _user and created_at > now() - interval '24 hours';
  if n >= 40 then return jsonb_build_object('ok', false, 'code', 'too_many_inputs'); end if;
  insert into public.video_inputs (user_id, path, mime, bytes) values (_user, _path, _mime, _bytes) returning id into new_id;
  return jsonb_build_object('ok', true, 'id', new_id);
end $$;

create or replace function public.delete_video_input(_user uuid, _id uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare p text;
begin
  select path into p from public.video_inputs where id = _id and user_id = _user for update;
  if not found then return jsonb_build_object('ok', false, 'code', 'not_found'); end if;
  if public.video_input_in_use(_id) then return jsonb_build_object('ok', false, 'code', 'in_use'); end if;
  delete from public.video_inputs where id = _id;
  return jsonb_build_object('ok', true, 'path', p);
end $$;

-- Clears inputs nobody is using any more. An input named by a waiting, running or held job is never touched.
create or replace function public.purge_video_inputs(_limit integer)
returns setof text language plpgsql security definer set search_path = public as $$
begin
  return query
    with gone as (
      select vi.id from public.video_inputs vi
      where vi.created_at < now() - interval '24 hours' and not public.video_input_in_use(vi.id)
      order by vi.created_at
      limit greatest(1, least(coalesce(_limit, 50), 200))
      for update skip locked
    )
    delete from public.video_inputs d using gone where d.id = gone.id returning d.path;
end $$;

revoke all on function public.topapi_video_inputs_ok(jsonb) from public, anon, authenticated;
revoke all on function public.video_input_in_use(uuid) from public, anon, authenticated;
revoke all on function public.register_video_input(uuid, text, text, integer) from public, anon, authenticated;
revoke all on function public.delete_video_input(uuid, uuid) from public, anon, authenticated;
revoke all on function public.purge_video_inputs(integer) from public, anon, authenticated;
grant execute on function public.topapi_video_inputs_ok(jsonb) to service_role;
grant execute on function public.video_input_in_use(uuid) to service_role;
grant execute on function public.register_video_input(uuid, text, text, integer) to service_role;
grant execute on function public.delete_video_input(uuid, uuid) to service_role;
grant execute on function public.purge_video_inputs(integer) to service_role;

create or replace function public.create_jobs(_user uuid, _batch_key text, _items jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  s public.app_settings; w public.wallets; mp public.model_prices;
  n integer; active_n integer; recent_n integer; total integer := 0; bal integer;
  item jsonb; i integer := 0; jid uuid; ids uuid[] := '{}'; p text; ar text; v text; vd text; vi jsonb;
  m text; imgs jsonb; cnt integer; owned integer;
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
      m := coalesce(item->>'video_image_mode', 'text');
      vi := jsonb_build_object('duration', 10, 'video_image_mode', m);
      if m <> 'text' then vi := vi || jsonb_build_object('images', item->'images'); end if;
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
