-- Dashboard-managed TopAPI key. Exactly one fixed row, holding ciphertext only: the server
-- encrypts the key (AES-256-GCM) before it ever reaches the database. No routine takes a name.
create table public.provider_credentials (
  provider text primary key check (provider = 'topapi'),
  ciphertext text not null check (ciphertext ~ '^v1\.[A-Za-z0-9+/=]{40,1200}$'),
  changed_at timestamptz not null default now(),
  changed_by uuid not null
);
alter table public.provider_credentials enable row level security;
-- No policies and no grants: only the definer routines below can touch the row.
revoke all on public.provider_credentials from public, anon, authenticated, service_role;

create or replace function public.topapi_key_status()
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'dashboard', exists (select 1 from public.provider_credentials c where c.provider = 'topapi'),
    'changed_at', (select c.changed_at from public.provider_credentials c where c.provider = 'topapi')
  );
$$;

create or replace function public.topapi_key_read()
returns text language sql stable security definer set search_path = '' as $$
  select c.ciphertext from public.provider_credentials c where c.provider = 'topapi';
$$;

create or replace function public.topapi_key_attempt(_admin uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare n integer; oldest timestamptz;
begin
  if _admin is null or not public.has_role(_admin, 'admin'::public.app_role) then
    return jsonb_build_object('ok', false, 'code', 'forbidden');
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('flow_studio_topapi_api_key'));
  select count(*), min(a.created_at) into n, oldest
    from public.admin_audit_log a
    where a.action = 'topapi_key.test' and a.created_at > pg_catalog.now() - interval '10 minutes';
  if n >= 10 then
    return jsonb_build_object('ok', false, 'code', 'rate_limited',
      'retry_after_seconds', greatest(1, ceil(extract(epoch from (oldest + interval '10 minutes' - pg_catalog.now())))::integer));
  end if;
  insert into public.admin_audit_log (actor_id, action, target) values (_admin, 'topapi_key.test', 'topapi');
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.topapi_key_save(_admin uuid, _ciphertext text, _allow_pending boolean default false)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare had boolean; n integer;
begin
  if _admin is null or not public.has_role(_admin, 'admin'::public.app_role) then
    return jsonb_build_object('ok', false, 'code', 'forbidden');
  end if;
  if _ciphertext is null or _ciphertext !~ '^v1\.[A-Za-z0-9+/=]{40,1200}$' then
    return jsonb_build_object('ok', false, 'code', 'bad_key');
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('flow_studio_topapi_api_key'));
  select count(*) into n from public.jobs j where j.provider = 'topapi' and j.status in ('dispatching', 'running');
  if n > 0 and not coalesce(_allow_pending, false) then
    return jsonb_build_object('ok', false, 'code', 'pending_jobs', 'count', n);
  end if;
  select exists (select 1 from public.provider_credentials c where c.provider = 'topapi') into had;
  insert into public.provider_credentials (provider, ciphertext, changed_at, changed_by)
    values ('topapi', _ciphertext, pg_catalog.now(), _admin)
    on conflict (provider) do update
      set ciphertext = excluded.ciphertext, changed_at = excluded.changed_at, changed_by = excluded.changed_by;
  insert into public.admin_audit_log (actor_id, action, target)
    values (_admin, case when had then 'topapi_key.replace' else 'topapi_key.save' end, 'topapi');
  return jsonb_build_object('ok', true, 'replaced', had);
end $$;

create or replace function public.topapi_key_remove(_admin uuid, _allow_pending boolean default false)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare n integer; gone integer;
begin
  if _admin is null or not public.has_role(_admin, 'admin'::public.app_role) then
    return jsonb_build_object('ok', false, 'code', 'forbidden');
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('flow_studio_topapi_api_key'));
  select count(*) into n from public.jobs j where j.provider = 'topapi' and j.status in ('dispatching', 'running');
  if n > 0 and not coalesce(_allow_pending, false) then
    return jsonb_build_object('ok', false, 'code', 'pending_jobs', 'count', n);
  end if;
  delete from public.provider_credentials c where c.provider = 'topapi';
  get diagnostics gone = row_count;
  if gone = 0 then
    return jsonb_build_object('ok', false, 'code', 'not_set');
  end if;
  insert into public.admin_audit_log (actor_id, action, target) values (_admin, 'topapi_key.remove', 'topapi');
  return jsonb_build_object('ok', true);
end $$;

revoke all on function public.topapi_key_status() from public, anon, authenticated;
revoke all on function public.topapi_key_read() from public, anon, authenticated;
revoke all on function public.topapi_key_attempt(uuid) from public, anon, authenticated;
revoke all on function public.topapi_key_save(uuid, text, boolean) from public, anon, authenticated;
revoke all on function public.topapi_key_remove(uuid, boolean) from public, anon, authenticated;
grant execute on function public.topapi_key_status() to service_role;
grant execute on function public.topapi_key_read() to service_role;
grant execute on function public.topapi_key_attempt(uuid) to service_role;
grant execute on function public.topapi_key_save(uuid, text, boolean) to service_role;
grant execute on function public.topapi_key_remove(uuid, boolean) to service_role;
