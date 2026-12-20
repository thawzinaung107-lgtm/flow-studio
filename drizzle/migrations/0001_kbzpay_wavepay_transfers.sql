
alter table public.app_settings
  add column payments_mode text not null default 'test' check (payments_mode in ('test', 'live'));

create table public.payment_methods (
  key text primary key check (key in ('kbzpay', 'wavepay')),
  label text not null,
  account_name text not null default '' check (char_length(account_name) <= 80),
  account_number text not null default '' check (char_length(account_number) <= 40),
  enabled boolean not null default false,
  sort integer not null default 0,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  constraint payment_methods_enabled_needs_recipient
    check (not enabled or (btrim(account_name) <> '' and btrim(account_number) <> ''))
);
grant all on public.payment_methods to service_role;
alter table public.payment_methods enable row level security;
insert into public.payment_methods (key, label, sort) values ('kbzpay', 'KBZPay', 10), ('wavepay', 'WavePay', 20);

alter table public.plans
  add column price_mmk integer not null default 0 check (price_mmk >= 0),
  add column price_mmk_confirmed boolean not null default false;
update public.plans set price_mmk = case key
  when 'creator-30' then 19000 when 'studio-30' then 49000
  when 'pack-spark' then 10000 when 'pack-reel' then 25000 when 'pack-feature' then 52000
  else 0 end;
update public.plans set blurb = 'One 30-day period. Does not renew by itself.' where kind = 'subscription';
comment on column public.plans.price_minor is 'DEPRECATED: replaced by price_mmk';
comment on column public.plans.currency is 'DEPRECATED: all prices are whole MMK in price_mmk';

alter table public.payment_orders
  alter column price_minor set default 0,
  alter column currency set default 'MMK',
  add column mode text not null default 'test' check (mode in ('test', 'live')),
  add column method text check (method is null or method in ('kbzpay', 'wavepay')),
  add column amount_mmk integer not null default 0 check (amount_mmk >= 0),
  add column reference_normalized text,
  add column proof_path text,
  add column proof_mime text,
  add column proof_bytes integer,
  add column proof_uploaded_at timestamptz,
  add column proof_synthetic boolean not null default false;
comment on column public.payment_orders.price_minor is 'DEPRECATED: replaced by amount_mmk';
comment on column public.payment_orders.currency is 'DEPRECATED: all orders are whole MMK in amount_mmk';
create unique index payment_orders_reference_once
  on public.payment_orders (mode, method, reference_normalized)
  where reference_normalized is not null and status in ('pending', 'approved');
create index payment_orders_mode_status_idx on public.payment_orders (mode, status, created_at);

alter table public.wallets add column test_balance integer not null default 0 check (test_balance >= 0);
alter table public.credit_ledger add column mode text not null default 'live' check (mode in ('test', 'live'));
alter table public.subscriptions add column mode text not null default 'live' check (mode in ('test', 'live'));

-- What still stops live payments. Empty means ready.
create or replace function public.payments_live_blockers()
returns text[] language sql stable security definer set search_path = public as $$
  select array_remove(array[
    case when not exists (select 1 from public.payment_methods
      where enabled and btrim(account_name) <> '' and btrim(account_number) <> '') then 'no_method' end,
    case when not exists (select 1 from public.plans where active) then 'no_plan' end,
    case when exists (select 1 from public.plans where active and (price_mmk <= 0 or not price_mmk_confirmed)) then 'unconfirmed_price' end
  ], null)
$$;

create or replace function public.enforce_live_payments()
returns trigger language plpgsql security definer set search_path = public as $$
declare b text[];
begin
  if (select payments_mode from public.app_settings where id) = 'live' then
    b := public.payments_live_blockers();
    if cardinality(b) > 0 then
      raise exception 'live payments need: %', array_to_string(b, ', ') using errcode = 'FS001';
    end if;
  end if;
  return null;
end $$;
create trigger enforce_live_payments_settings after insert or update or delete on public.app_settings
  for each statement execute function public.enforce_live_payments();
create trigger enforce_live_payments_methods after insert or update or delete on public.payment_methods
  for each statement execute function public.enforce_live_payments();
create trigger enforce_live_payments_plans after insert or update or delete on public.plans
  for each statement execute function public.enforce_live_payments();

create or replace function public.set_payments_mode(_admin uuid, _mode text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare b text[];
begin
  if not public.has_role(_admin, 'admin') then return jsonb_build_object('ok', false, 'code', 'forbidden'); end if;
  if _mode not in ('test', 'live') then return jsonb_build_object('ok', false, 'code', 'bad_request'); end if;
  if _mode = 'live' then
    b := public.payments_live_blockers();
    if cardinality(b) > 0 then
      return jsonb_build_object('ok', false, 'code', 'not_ready', 'blockers', to_jsonb(b));
    end if;
  end if;
  update public.app_settings set payments_mode = _mode, updated_at = now(), updated_by = _admin where id;
  insert into public.admin_audit_log (actor_id, action, target, detail)
    values (_admin, 'payments.mode', _mode, '{}'::jsonb);
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.save_payment_method(_admin uuid, _key text, _name text, _number text, _enabled boolean)
returns jsonb language plpgsql security definer set search_path = public as $$
declare n text := btrim(coalesce(_name, '')); num text := btrim(coalesce(_number, ''));
begin
  if not public.has_role(_admin, 'admin') then return jsonb_build_object('ok', false, 'code', 'forbidden'); end if;
  if not exists (select 1 from public.payment_methods where key = _key) then return jsonb_build_object('ok', false, 'code', 'unknown_method'); end if;
  if char_length(n) > 80 then return jsonb_build_object('ok', false, 'code', 'bad_name'); end if;
  if num <> '' and num !~ '^[0-9+ -]{6,20}$' then return jsonb_build_object('ok', false, 'code', 'bad_number'); end if;
  if _enabled and (n = '' or num = '') then return jsonb_build_object('ok', false, 'code', 'incomplete'); end if;
  begin
    update public.payment_methods set account_name = n, account_number = num, enabled = _enabled,
      updated_at = now(), updated_by = _admin where key = _key;
  exception when sqlstate 'FS001' then
    return jsonb_build_object('ok', false, 'code', 'live_requires');
  end;
  insert into public.admin_audit_log (actor_id, action, target, detail)
    values (_admin, 'payments.method', _key, jsonb_build_object('enabled', _enabled, 'has_recipient', n <> '' and num <> ''));
  return jsonb_build_object('ok', true);
end $$;

-- The old USD order path is retired.
create or replace function public.create_payment_order(_user uuid, _email text, _plan uuid, _reference text)
returns jsonb language plpgsql security definer set search_path = public as $$
begin
  return jsonb_build_object('ok', false, 'code', 'retired');
end $$;

create or replace function public.create_transfer_order(_user uuid, _email text, _plan uuid, _method text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare pl public.plans; pm public.payment_methods; m text; pending_n integer; oid uuid;
begin
  if _user is null then return jsonb_build_object('ok', false, 'code', 'bad_request'); end if;
  select * into pl from public.plans where id = _plan and active;
  if not found then return jsonb_build_object('ok', false, 'code', 'unknown_plan'); end if;
  select * into pm from public.payment_methods where key = _method;
  if not found then return jsonb_build_object('ok', false, 'code', 'unknown_method'); end if;
  select payments_mode into m from public.app_settings where id;
  if pl.price_mmk <= 0 then return jsonb_build_object('ok', false, 'code', 'price_unset'); end if;
  if m = 'live' then
    if not pm.enabled or btrim(pm.account_name) = '' or btrim(pm.account_number) = '' then
      return jsonb_build_object('ok', false, 'code', 'method_unavailable');
    end if;
    if not pl.price_mmk_confirmed then return jsonb_build_object('ok', false, 'code', 'price_unset'); end if;
  end if;
  perform pg_advisory_xact_lock(hashtext('order:' || _user::text));
  select count(*) into pending_n from public.payment_orders where user_id = _user and status = 'pending';
  if pending_n >= 3 then return jsonb_build_object('ok', false, 'code', 'too_many_pending'); end if;
  insert into public.payment_orders (user_id, user_email, plan_id, plan_key, plan_name, kind, credits,
      period_days, mode, method, amount_mmk)
    values (_user, coalesce(_email, ''), pl.id, pl.key, pl.name, pl.kind, pl.credits, pl.period_days, m, pm.key, pl.price_mmk)
    returning id into oid;
  return jsonb_build_object('ok', true, 'order_id', oid, 'amount_mmk', pl.price_mmk, 'mode', m);
end $$;

create or replace function public.submit_payment_proof(
  _user uuid, _order uuid, _reference text, _path text, _mime text, _bytes integer, _synthetic boolean)
returns jsonb language plpgsql security definer set search_path = public as $$
declare o public.payment_orders; ref text;
begin
  select * into o from public.payment_orders where id = _order and user_id = _user for update;
  if not found then return jsonb_build_object('ok', false, 'code', 'not_found'); end if;
  if o.status <> 'pending' then return jsonb_build_object('ok', false, 'code', 'not_pending'); end if;
  if o.method is null then return jsonb_build_object('ok', false, 'code', 'legacy_order'); end if;
  if o.mode = 'live' and _synthetic then return jsonb_build_object('ok', false, 'code', 'synthetic_not_allowed'); end if;
  if o.mode = 'test' and not _synthetic then return jsonb_build_object('ok', false, 'code', 'test_requires_synthetic'); end if;
  ref := upper(regexp_replace(coalesce(_reference, ''), '[^A-Za-z0-9]', '', 'g'));
  if char_length(ref) not between 6 and 40 then return jsonb_build_object('ok', false, 'code', 'bad_reference'); end if;
  if _path is null or _path not like _user::text || '/%'
     or _mime is null or _mime not in ('image/jpeg', 'image/png', 'image/webp')
     or _bytes is null or _bytes not between 1 and 5242880 then
    return jsonb_build_object('ok', false, 'code', 'bad_proof');
  end if;
  begin
    update public.payment_orders set payer_reference = left(btrim(_reference), 200), reference_normalized = ref,
        proof_path = _path, proof_mime = _mime, proof_bytes = _bytes, proof_uploaded_at = now(), proof_synthetic = _synthetic
      where id = _order;
  exception when unique_violation then
    return jsonb_build_object('ok', false, 'code', 'duplicate_reference');
  end;
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.review_payment_order(_order uuid, _admin uuid, _approve boolean, _note text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare o public.payment_orders; bal integer; ps timestamptz;
begin
  if not public.has_role(_admin, 'admin') then return jsonb_build_object('ok', false, 'code', 'forbidden'); end if;
  select * into o from public.payment_orders where id = _order for update;
  if not found then return jsonb_build_object('ok', false, 'code', 'not_found'); end if;
  if o.status <> 'pending' then return jsonb_build_object('ok', false, 'code', 'not_pending', 'status', o.status); end if;
  if o.user_id = _admin then return jsonb_build_object('ok', false, 'code', 'self_review'); end if;
  if not _approve and btrim(coalesce(_note, '')) = '' then return jsonb_build_object('ok', false, 'code', 'note_required'); end if;
  if _approve then
    if o.method is null or o.amount_mmk <= 0 then return jsonb_build_object('ok', false, 'code', 'legacy_order'); end if;
    if o.proof_path is null or o.reference_normalized is null then return jsonb_build_object('ok', false, 'code', 'proof_required'); end if;
    if o.mode = 'live' and o.proof_synthetic then return jsonb_build_object('ok', false, 'code', 'proof_required'); end if;
    insert into public.wallets (user_id) values (o.user_id) on conflict do nothing;
    if o.mode = 'live' then
      update public.wallets set balance = balance + o.credits, updated_at = now()
        where user_id = o.user_id returning balance into bal;
    else
      update public.wallets set test_balance = test_balance + o.credits, updated_at = now()
        where user_id = o.user_id returning test_balance into bal;
    end if;
    insert into public.credit_ledger (user_id, kind, delta, balance_after, order_id, note, mode)
      values (o.user_id, 'grant', o.credits, bal, o.id,
        case when o.mode = 'live' then 'Order approved: ' else 'Test order approved: ' end || o.plan_name, o.mode);
    if o.kind = 'subscription' then
      select greatest(now(), coalesce(max(period_end), now())) into ps
        from public.subscriptions where user_id = o.user_id and mode = o.mode;
      insert into public.subscriptions (user_id, order_id, plan_key, plan_name, credits_granted, period_start, period_end, mode)
        values (o.user_id, o.id, o.plan_key, o.plan_name, o.credits, ps, ps + make_interval(days => o.period_days), o.mode);
    end if;
  end if;
  update public.payment_orders set status = case when _approve then 'approved' else 'rejected' end,
      reviewed_by = _admin, reviewed_at = now(), review_note = left(btrim(coalesce(_note, '')), 300)
    where id = _order;
  insert into public.admin_audit_log (actor_id, action, target, detail)
    values (_admin, case when _approve then 'order.approve' else 'order.reject' end, _order::text,
      jsonb_build_object('credits', o.credits, 'user_id', o.user_id, 'mode', o.mode, 'method', o.method, 'amount_mmk', o.amount_mmk));
  return jsonb_build_object('ok', true, 'status', case when _approve then 'approved' else 'rejected' end);
end $$;

create or replace function public.admin_stats()
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'jobs_by_status', coalesce((select jsonb_object_agg(status, c) from (select status, count(*) c from public.jobs group by status) t), '{}'::jsonb),
    'jobs_24h', (select count(*) from public.jobs where created_at > now() - interval '24 hours'),
    'pending_orders', (select count(*) from public.payment_orders where status = 'pending'),
    'wallets', (select count(*) from public.wallets),
    'credits_outstanding', coalesce((select sum(balance) from public.wallets), 0),
    'credits_granted', coalesce((select sum(delta) from public.credit_ledger where kind = 'grant' and mode = 'live'), 0),
    'credits_spent', coalesce((select sum(j.credits) from public.jobs j where j.status = 'succeeded'), 0),
    'ledger_drift',
      abs(coalesce((select sum(balance) from public.wallets), 0) - coalesce((select sum(delta) from public.credit_ledger where mode = 'live'), 0))
      + abs(coalesce((select sum(test_balance) from public.wallets), 0) - coalesce((select sum(delta) from public.credit_ledger where mode = 'test'), 0))
  )
$$;

do $$
declare f text;
begin
  foreach f in array array[
    'public.payments_live_blockers()',
    'public.enforce_live_payments()',
    'public.set_payments_mode(uuid, text)',
    'public.save_payment_method(uuid, text, text, text, boolean)',
    'public.create_transfer_order(uuid, text, uuid, text)',
    'public.submit_payment_proof(uuid, uuid, text, text, text, integer, boolean)'] loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;
