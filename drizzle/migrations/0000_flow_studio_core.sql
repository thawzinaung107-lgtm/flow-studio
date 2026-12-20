
-- ───────────── Roles ─────────────
create type public.app_role as enum ('admin', 'user');

create table public.user_roles (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users(id) on delete cascade not null,
  role public.app_role not null,
  created_at timestamptz not null default now(),
  unique (user_id, role)
);
grant select on public.user_roles to authenticated;
grant all on public.user_roles to service_role;
alter table public.user_roles enable row level security;
create policy "Users read own roles" on public.user_roles for select to authenticated
  using (user_id = (select auth.uid()));

create or replace function public.has_role(_user_id uuid, _role public.app_role)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.user_roles where user_id = _user_id and role = _role)
$$;
revoke execute on function public.has_role(uuid, public.app_role) from public, anon;
grant execute on function public.has_role(uuid, public.app_role) to authenticated, service_role;

-- ───────────── Settings (single row) ─────────────
create table public.app_settings (
  id boolean primary key default true check (id),
  image_generation_enabled boolean not null default false,
  video_generation_enabled boolean not null default false,
  commercial_terms_verified boolean not null default false,
  max_active_jobs_per_user integer not null default 4 check (max_active_jobs_per_user between 1 and 100),
  max_jobs_per_minute integer not null default 10 check (max_jobs_per_minute between 1 and 600),
  max_batch_size integer not null default 10 check (max_batch_size between 1 and 50),
  updated_at timestamptz not null default now(),
  updated_by uuid
);
grant select on public.app_settings to anon, authenticated;
grant all on public.app_settings to service_role;
alter table public.app_settings enable row level security;
create policy "Anyone reads settings" on public.app_settings for select to anon, authenticated using (true);
insert into public.app_settings (id) values (true);

-- ───────────── Model catalog with illustrative prices ─────────────
create table public.model_prices (
  model_key text primary key,
  kind text not null check (kind in ('image', 'video')),
  label text not null,
  blurb text not null default '',
  provider text not null check (provider in ('topapi', 'flow2api')),
  provider_service text,
  provider_quality text,
  provider_model text,
  credits integer not null check (credits > 0),
  sort integer not null default 0,
  active boolean not null default true
);
grant select on public.model_prices to anon, authenticated;
grant all on public.model_prices to service_role;
alter table public.model_prices enable row level security;
create policy "Anyone reads active models" on public.model_prices for select to anon, authenticated using (active);
insert into public.model_prices (model_key, kind, label, blurb, provider, provider_service, provider_quality, provider_model, credits, sort) values
  ('image.chatgpt.medium', 'image', 'ChatGPT Image · Medium', 'Balanced detail, strong text rendering', 'topapi', 'chatgpt', 'medium', null, 8, 10),
  ('image.grok.standard', 'image', 'Grok Image · Standard', 'Fastest drafts', 'topapi', 'grok', 'standard', null, 4, 20),
  ('image.grok.medium', 'image', 'Grok Image · Medium', 'Everyday quality', 'topapi', 'grok', 'medium', null, 6, 30),
  ('image.grok.plus', 'image', 'Grok Image · Plus', 'Sharper detail', 'topapi', 'grok', 'plus', null, 9, 40),
  ('image.grok.quality', 'image', 'Grok Image · Quality', 'Highest fidelity', 'topapi', 'grok', 'quality', null, 12, 50),
  ('video.veo-3.1-lite', 'video', 'Veo 3.1 · Lite', 'Quick motion studies', 'flow2api', null, null, 'veo-3.1-lite', 40, 110),
  ('video.veo-3.1-fast', 'video', 'Veo 3.1 · Fast', 'Good balance of speed and look', 'flow2api', null, null, 'veo-3.1-fast', 60, 120),
  ('video.veo-3.1-quality', 'video', 'Veo 3.1 · Quality', 'Best motion and lighting', 'flow2api', null, null, 'veo-3.1-quality', 120, 130),
  ('video.omni-1.2-flash', 'video', 'Omni 1.2 · Flash', 'Fast general-purpose clips', 'flow2api', null, null, 'omni-1.2-flash', 50, 140);

-- ───────────── Wallets and ledger ─────────────
create table public.wallets (
  user_id uuid primary key,
  balance integer not null default 0 check (balance >= 0),
  updated_at timestamptz not null default now()
);
grant select on public.wallets to authenticated;
grant all on public.wallets to service_role;
alter table public.wallets enable row level security;
create policy "Users read own wallet" on public.wallets for select to authenticated
  using (user_id = (select auth.uid()));

create table public.credit_ledger (
  id bigint generated always as identity primary key,
  user_id uuid not null,
  kind text not null check (kind in ('grant', 'reserve', 'settle', 'refund')),
  delta integer not null,
  balance_after integer not null check (balance_after >= 0),
  job_id uuid,
  order_id uuid,
  note text not null default '',
  created_at timestamptz not null default now()
);
create index credit_ledger_user_idx on public.credit_ledger (user_id, created_at desc);
create unique index credit_ledger_reserve_once on public.credit_ledger (job_id) where kind = 'reserve';
create unique index credit_ledger_close_once on public.credit_ledger (job_id) where kind in ('settle', 'refund');
create unique index credit_ledger_grant_once on public.credit_ledger (order_id) where kind = 'grant';
grant select on public.credit_ledger to authenticated;
grant all on public.credit_ledger to service_role;
alter table public.credit_ledger enable row level security;
create policy "Users read own ledger" on public.credit_ledger for select to authenticated
  using (user_id = (select auth.uid()));

-- ───────────── Sandboxes (video) ─────────────
create table public.sandboxes (
  id uuid primary key default gen_random_uuid(),
  alias text not null unique check (alias ~ '^[a-z0-9][a-z0-9-]{1,30}$'),
  env_key text not null unique check (env_key ~ '^[A-Z0-9_]{1,32}$'),
  status text not null default 'offline' check (status in ('active', 'draining', 'offline')),
  max_concurrency integer not null default 1 check (max_concurrency between 1 and 50),
  daily_job_budget integer check (daily_job_budget is null or daily_job_budget > 0),
  health text not null default 'unknown' check (health in ('unknown', 'healthy', 'unhealthy')),
  last_heartbeat_at timestamptz,
  last_ok_at timestamptz,
  consecutive_failures integer not null default 0,
  last_error text,
  models jsonb not null default '[]'::jsonb,
  notes text not null default '',
  created_at timestamptz not null default now()
);
grant all on public.sandboxes to service_role;
alter table public.sandboxes enable row level security;

-- ───────────── Jobs ─────────────
create table public.jobs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  batch_key text not null,
  idempotency_key text not null,
  kind text not null check (kind in ('image', 'video')),
  model_key text not null references public.model_prices(model_key),
  model_label text not null,
  provider text not null,
  provider_service text,
  provider_quality text,
  provider_model text,
  prompt text not null check (char_length(prompt) between 1 and 4000),
  aspect_ratio text check (aspect_ratio is null or aspect_ratio in ('1:1', '16:9', '9:16', '4:3')),
  credits integer not null check (credits > 0),
  status text not null default 'queued'
    check (status in ('queued', 'dispatching', 'running', 'needs_review', 'succeeded', 'failed', 'canceled')),
  dispatch_state text not null default 'none' check (dispatch_state in ('none', 'sending', 'confirmed', 'uncertain')),
  provider_job_id text,
  sandbox_id uuid references public.sandboxes(id),
  attempts integer not null default 0,
  poll_count integer not null default 0,
  next_run_at timestamptz not null default now(),
  locked_by text,
  lease_expires_at timestamptz,
  error_code text,
  error_message text,
  result_path text,
  result_mime text,
  result_bytes integer,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  dispatched_at timestamptz,
  finished_at timestamptz,
  unique (user_id, idempotency_key)
);
create index jobs_user_created_idx on public.jobs (user_id, created_at desc);
create index jobs_user_batch_idx on public.jobs (user_id, batch_key);
create index jobs_work_idx on public.jobs (next_run_at) where status in ('queued', 'running');
create index jobs_status_idx on public.jobs (status);
create index jobs_model_key_idx on public.jobs (model_key);
create index jobs_sandbox_idx on public.jobs (sandbox_id);
grant select (id, user_id, batch_key, kind, model_key, model_label, prompt, aspect_ratio, credits, status,
  error_code, error_message, result_path, result_mime, result_bytes, created_at, updated_at, finished_at)
  on public.jobs to authenticated;
grant all on public.jobs to service_role;
alter table public.jobs enable row level security;
create policy "Users read own jobs" on public.jobs for select to authenticated
  using (user_id = (select auth.uid()));

create table public.sandbox_leases (
  id uuid primary key default gen_random_uuid(),
  sandbox_id uuid not null references public.sandboxes(id) on delete cascade,
  job_id uuid not null unique references public.jobs(id) on delete cascade,
  acquired_at timestamptz not null default now(),
  expires_at timestamptz not null,
  released_at timestamptz
);
create index sandbox_leases_sandbox_idx on public.sandbox_leases (sandbox_id, acquired_at desc);
grant all on public.sandbox_leases to service_role;
alter table public.sandbox_leases enable row level security;

-- ───────────── Saved prompts ─────────────
create table public.saved_prompts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid(),
  title text not null check (char_length(title) between 1 and 80),
  prompt text not null check (char_length(prompt) between 1 and 4000),
  kind text not null default 'image' check (kind in ('image', 'video')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index saved_prompts_user_idx on public.saved_prompts (user_id, created_at desc);
grant select, insert, update, delete on public.saved_prompts to authenticated;
grant all on public.saved_prompts to service_role;
alter table public.saved_prompts enable row level security;
create policy "Users read own prompts" on public.saved_prompts for select to authenticated using (user_id = (select auth.uid()));
create policy "Users add own prompts" on public.saved_prompts for insert to authenticated with check (user_id = (select auth.uid()));
create policy "Users edit own prompts" on public.saved_prompts for update to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "Users delete own prompts" on public.saved_prompts for delete to authenticated using (user_id = (select auth.uid()));

-- ───────────── Plans, orders, subscription periods ─────────────
create table public.plans (
  id uuid primary key default gen_random_uuid(),
  key text not null unique,
  name text not null,
  kind text not null check (kind in ('subscription', 'pack')),
  credits integer not null check (credits > 0),
  price_minor integer not null check (price_minor >= 0),
  currency text not null default 'USD',
  period_days integer check ((kind = 'subscription' and period_days > 0) or (kind = 'pack' and period_days is null)),
  blurb text not null default '',
  sort integer not null default 0,
  active boolean not null default true
);
grant select on public.plans to anon, authenticated;
grant all on public.plans to service_role;
alter table public.plans enable row level security;
create policy "Anyone reads active plans" on public.plans for select to anon, authenticated using (active);
insert into public.plans (key, name, kind, credits, price_minor, currency, period_days, blurb, sort) values
  ('creator-30', 'Creator', 'subscription', 800, 900, 'USD', 30, 'One 30-day period. Does not renew by itself.', 10),
  ('studio-30', 'Studio', 'subscription', 2500, 2400, 'USD', 30, 'One 30-day period. Does not renew by itself.', 20),
  ('pack-spark', 'Spark pack', 'pack', 200, 500, 'USD', null, 'One-time credits.', 110),
  ('pack-reel', 'Reel pack', 'pack', 600, 1200, 'USD', null, 'One-time credits.', 120),
  ('pack-feature', 'Feature pack', 'pack', 1500, 2500, 'USD', null, 'One-time credits.', 130);

create table public.payment_orders (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  user_email text not null default '',
  plan_id uuid not null references public.plans(id),
  plan_key text not null,
  plan_name text not null,
  kind text not null check (kind in ('subscription', 'pack')),
  credits integer not null check (credits > 0),
  price_minor integer not null,
  currency text not null,
  period_days integer,
  payer_reference text not null default '' check (char_length(payer_reference) <= 200),
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected', 'canceled')),
  reviewed_by uuid,
  reviewed_at timestamptz,
  review_note text not null default '',
  created_at timestamptz not null default now()
);
create index payment_orders_user_idx on public.payment_orders (user_id, created_at desc);
create index payment_orders_status_idx on public.payment_orders (status, created_at);
create index payment_orders_plan_idx on public.payment_orders (plan_id);
grant select on public.payment_orders to authenticated;
grant all on public.payment_orders to service_role;
alter table public.payment_orders enable row level security;
create policy "Users read own orders" on public.payment_orders for select to authenticated using (user_id = (select auth.uid()));

create table public.subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  order_id uuid not null unique references public.payment_orders(id),
  plan_key text not null,
  plan_name text not null,
  credits_granted integer not null,
  period_start timestamptz not null,
  period_end timestamptz not null,
  created_at timestamptz not null default now()
);
create index subscriptions_user_idx on public.subscriptions (user_id, period_end desc);
grant select on public.subscriptions to authenticated;
grant all on public.subscriptions to service_role;
alter table public.subscriptions enable row level security;
create policy "Users read own subscriptions" on public.subscriptions for select to authenticated using (user_id = (select auth.uid()));

create table public.admin_audit_log (
  id bigint generated always as identity primary key,
  actor_id uuid not null,
  action text not null,
  target text not null default '',
  detail jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index admin_audit_log_created_idx on public.admin_audit_log (created_at desc);
grant all on public.admin_audit_log to service_role;
alter table public.admin_audit_log enable row level security;

-- ───────────── Private media ─────────────
create policy "Users read own media" on storage.objects for select to authenticated
  using (bucket_id = 'media' and (storage.foldername(name))[1] = (select auth.uid())::text);

-- ───────────── Server-only functions ─────────────
create or replace function public.create_jobs(_user uuid, _batch_key text, _items jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  s public.app_settings; w public.wallets; mp public.model_prices;
  n integer; active_n integer; recent_n integer; total integer := 0; bal integer;
  item jsonb; i integer := 0; jid uuid; ids uuid[] := '{}'; p text; ar text;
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
    if (mp.kind = 'image' and not s.image_generation_enabled) or (mp.kind = 'video' and not s.video_generation_enabled) then
      return jsonb_build_object('ok', false, 'code', 'generation_disabled');
    end if;
    p := btrim(coalesce(item->>'prompt', ''));
    if char_length(p) not between 1 and 4000 then return jsonb_build_object('ok', false, 'code', 'bad_prompt'); end if;
    if mp.kind = 'image' and coalesce(item->>'aspect_ratio', '') not in ('1:1', '16:9', '9:16', '4:3') then
      return jsonb_build_object('ok', false, 'code', 'bad_aspect_ratio');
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
    ar := case when mp.kind = 'image' then item->>'aspect_ratio' else null end;
    insert into public.jobs (user_id, batch_key, idempotency_key, kind, model_key, model_label, provider,
        provider_service, provider_quality, provider_model, prompt, aspect_ratio, credits)
      values (_user, _batch_key, _batch_key || ':' || lpad(i::text, 3, '0'), mp.kind, mp.model_key, mp.label, mp.provider,
        mp.provider_service, mp.provider_quality, mp.provider_model, p, ar, mp.credits)
      returning id into jid;
    bal := bal - mp.credits;
    insert into public.credit_ledger (user_id, kind, delta, balance_after, job_id, note)
      values (_user, 'reserve', -mp.credits, bal, jid, 'Reserved for ' || mp.label);
    ids := ids || jid; i := i + 1;
  end loop;
  update public.wallets set balance = bal, updated_at = now() where user_id = _user;
  return jsonb_build_object('ok', true, 'replayed', false, 'job_ids', to_jsonb(ids), 'total', total, 'balance', bal);
end $$;

-- Closes a job exactly once: 'succeeded' keeps the reserved credits, anything else returns them.
create or replace function public.finalize_job(
  _job uuid, _outcome text, _error_code text default null, _error_message text default null,
  _result_path text default null, _result_mime text default null, _result_bytes integer default null)
returns text language plpgsql security definer set search_path = public as $$
declare j public.jobs; bal integer;
begin
  if _outcome not in ('succeeded', 'failed', 'canceled') then raise exception 'bad outcome'; end if;
  select * into j from public.jobs where id = _job for update;
  if not found then return 'not_found'; end if;
  if j.status in ('succeeded', 'failed', 'canceled') then return 'already_final'; end if;
  if _outcome = 'succeeded' then
    select balance into bal from public.wallets where user_id = j.user_id for update;
    insert into public.credit_ledger (user_id, kind, delta, balance_after, job_id, note)
      values (j.user_id, 'settle', 0, bal, j.id, 'Charged for ' || j.model_label);
  else
    update public.wallets set balance = balance + j.credits, updated_at = now()
      where user_id = j.user_id returning balance into bal;
    insert into public.credit_ledger (user_id, kind, delta, balance_after, job_id, note)
      values (j.user_id, 'refund', j.credits, bal, j.id, 'Returned for ' || j.model_label);
  end if;
  update public.jobs set status = _outcome, error_code = _error_code, error_message = left(_error_message, 500),
      result_path = _result_path, result_mime = _result_mime, result_bytes = _result_bytes,
      locked_by = null, lease_expires_at = null, finished_at = now(), updated_at = now()
    where id = _job;
  update public.sandbox_leases set released_at = now() where job_id = _job and released_at is null;
  return 'ok';
end $$;

create or replace function public.cancel_job(_user uuid, _job uuid)
returns text language plpgsql security definer set search_path = public as $$
declare j public.jobs;
begin
  select * into j from public.jobs where id = _job and user_id = _user for update;
  if not found then return 'not_found'; end if;
  if j.status <> 'queued' or j.dispatch_state <> 'none' then return 'not_cancelable'; end if;
  return public.finalize_job(_job, 'canceled', 'canceled', 'Canceled before it started');
end $$;

create or replace function public.claim_jobs(_worker text, _limit integer, _lease_seconds integer)
returns setof public.jobs language plpgsql security definer set search_path = public as $$
begin
  return query
  update public.jobs set locked_by = _worker,
      lease_expires_at = now() + make_interval(secs => _lease_seconds), updated_at = now()
    where id in (
      select id from public.jobs
      where status in ('queued', 'running') and next_run_at <= now()
        and (lease_expires_at is null or lease_expires_at < now())
      order by next_run_at for update skip locked limit greatest(1, least(_limit, 50)))
    returning *;
end $$;

-- A job stuck mid-dispatch may or may not have reached the provider: never resend, hold for review.
create or replace function public.recover_stale_jobs()
returns integer language plpgsql security definer set search_path = public as $$
declare c integer;
begin
  with stale as (
    update public.jobs set status = 'needs_review', dispatch_state = 'uncertain',
        error_code = 'dispatch_uncertain',
        error_message = 'The request may or may not have reached the provider. Held for review instead of resending.',
        locked_by = null, lease_expires_at = null, updated_at = now()
      where status = 'dispatching' and lease_expires_at < now()
      returning id)
  select count(*) into c from stale;
  update public.sandbox_leases set released_at = now() where released_at is null and expires_at < now();
  return c;
end $$;

create or replace function public.acquire_sandbox(_job uuid, _model text, _lease_seconds integer)
returns table (sandbox_id uuid, alias text, env_key text)
language plpgsql security definer set search_path = public as $$
declare sid uuid;
begin
  perform pg_advisory_xact_lock(hashtext('flow_studio_sandbox_select'));
  update public.sandbox_leases l set released_at = now() where l.released_at is null and l.expires_at < now();
  select s.id into sid
    from public.sandboxes s
    cross join lateral (select count(*)::int as live from public.sandbox_leases l
                        where l.sandbox_id = s.id and l.released_at is null) x
    where s.status = 'active' and s.health = 'healthy'
      and s.last_ok_at > now() - interval '5 minutes'
      and s.models ? _model
      and x.live < s.max_concurrency
      and (s.daily_job_budget is null or (select count(*) from public.sandbox_leases d
            where d.sandbox_id = s.id and d.acquired_at >= date_trunc('day', now())) < s.daily_job_budget)
    order by x.live::numeric / s.max_concurrency, x.live, random()
    limit 1;
  if sid is null then return; end if;
  insert into public.sandbox_leases (sandbox_id, job_id, expires_at)
    values (sid, _job, now() + make_interval(secs => _lease_seconds))
    on conflict (job_id) do nothing;
  if not found then return; end if;
  return query select s.id, s.alias, s.env_key from public.sandboxes s where s.id = sid;
end $$;

create or replace function public.create_payment_order(_user uuid, _email text, _plan uuid, _reference text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare pl public.plans; pending_n integer; oid uuid;
begin
  select * into pl from public.plans where id = _plan and active;
  if not found then return jsonb_build_object('ok', false, 'code', 'unknown_plan'); end if;
  perform pg_advisory_xact_lock(hashtext('order:' || _user::text));
  select count(*) into pending_n from public.payment_orders where user_id = _user and status = 'pending';
  if pending_n >= 3 then return jsonb_build_object('ok', false, 'code', 'too_many_pending'); end if;
  insert into public.payment_orders (user_id, user_email, plan_id, plan_key, plan_name, kind, credits,
      price_minor, currency, period_days, payer_reference)
    values (_user, coalesce(_email, ''), pl.id, pl.key, pl.name, pl.kind, pl.credits, pl.price_minor,
      pl.currency, pl.period_days, left(coalesce(_reference, ''), 200))
    returning id into oid;
  return jsonb_build_object('ok', true, 'order_id', oid);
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
  if _approve then
    insert into public.wallets (user_id) values (o.user_id) on conflict do nothing;
    update public.wallets set balance = balance + o.credits, updated_at = now()
      where user_id = o.user_id returning balance into bal;
    insert into public.credit_ledger (user_id, kind, delta, balance_after, order_id, note)
      values (o.user_id, 'grant', o.credits, bal, o.id, 'Test-mode order approved: ' || o.plan_name);
    if o.kind = 'subscription' then
      select greatest(now(), coalesce(max(period_end), now())) into ps from public.subscriptions where user_id = o.user_id;
      insert into public.subscriptions (user_id, order_id, plan_key, plan_name, credits_granted, period_start, period_end)
        values (o.user_id, o.id, o.plan_key, o.plan_name, o.credits, ps, ps + make_interval(days => o.period_days));
    end if;
  end if;
  update public.payment_orders set status = case when _approve then 'approved' else 'rejected' end,
      reviewed_by = _admin, reviewed_at = now(), review_note = left(coalesce(_note, ''), 300)
    where id = _order;
  insert into public.admin_audit_log (actor_id, action, target, detail)
    values (_admin, case when _approve then 'order.approve' else 'order.reject' end, _order::text,
      jsonb_build_object('credits', o.credits, 'user_id', o.user_id));
  return jsonb_build_object('ok', true, 'status', case when _approve then 'approved' else 'rejected' end);
end $$;

create or replace function public.cancel_payment_order(_user uuid, _order uuid)
returns boolean language plpgsql security definer set search_path = public as $$
begin
  update public.payment_orders set status = 'canceled' where id = _order and user_id = _user and status = 'pending';
  return found;
end $$;

create or replace function public.admin_stats()
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'jobs_by_status', coalesce((select jsonb_object_agg(status, c) from (select status, count(*) c from public.jobs group by status) t), '{}'::jsonb),
    'jobs_24h', (select count(*) from public.jobs where created_at > now() - interval '24 hours'),
    'pending_orders', (select count(*) from public.payment_orders where status = 'pending'),
    'wallets', (select count(*) from public.wallets),
    'credits_outstanding', coalesce((select sum(balance) from public.wallets), 0),
    'credits_granted', coalesce((select sum(delta) from public.credit_ledger where kind = 'grant'), 0),
    'credits_spent', coalesce((select sum(j.credits) from public.jobs j where j.status = 'succeeded'), 0),
    'ledger_drift', coalesce((select sum(balance) from public.wallets), 0) - coalesce((select sum(delta) from public.credit_ledger), 0)
  )
$$;

do $$
declare f text;
begin
  foreach f in array array[
    'public.create_jobs(uuid, text, jsonb)',
    'public.finalize_job(uuid, text, text, text, text, text, integer)',
    'public.cancel_job(uuid, uuid)',
    'public.claim_jobs(text, integer, integer)',
    'public.recover_stale_jobs()',
    'public.acquire_sandbox(uuid, text, integer)',
    'public.create_payment_order(uuid, text, uuid, text)',
    'public.review_payment_order(uuid, uuid, boolean, text)',
    'public.cancel_payment_order(uuid, uuid)',
    'public.admin_stats()'] loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;
