-- Test/development operation for Flow Studio user management and redeem codes.
-- Applied manually to the connected test Supabase project. Do not run in production blindly.
set local lock_timeout = '5s';

-- This operation is applied after the payment/job foundation. Keep the starter columns here as
-- guarded prerequisites because create_jobs below depends on them and this file is run manually.
alter table public.app_settings add column if not exists starter_enabled boolean not null default true;
alter table public.wallets
  add column if not exists free_images integer not null default 3,
  add column if not exists free_videos integer not null default 2,
  add column if not exists free_images_revision bigint not null default 0,
  add column if not exists free_videos_revision bigint not null default 0;
alter table public.wallets
  drop constraint if exists wallets_free_images_check,
  drop constraint if exists wallets_free_videos_check,
  add constraint wallets_free_images_check check (free_images between 0 and 3),
  add constraint wallets_free_videos_check check (free_videos between 0 and 2);
alter table public.jobs drop constraint if exists jobs_credits_check;
alter table public.jobs add constraint jobs_credits_check check (credits >= 0);
alter table public.jobs
  add column if not exists free_output_kind text,
  add column if not exists free_output_revision bigint;
alter table public.jobs drop constraint if exists jobs_free_output_kind_check;
alter table public.jobs add constraint jobs_free_output_kind_check
  check (free_output_kind is null or free_output_kind in ('image', 'video'));

create or replace function public.jobs_keep_submitted_inputs()
returns trigger language plpgsql set search_path = public as $$
begin
  if new.user_id is distinct from old.user_id or new.kind is distinct from old.kind
     or new.model_key is distinct from old.model_key or new.provider is distinct from old.provider
     or new.provider_service is distinct from old.provider_service or new.provider_quality is distinct from old.provider_quality
     or new.provider_model is distinct from old.provider_model or new.prompt is distinct from old.prompt
     or new.aspect_ratio is distinct from old.aspect_ratio or new.credits is distinct from old.credits
     or new.provider_inputs is distinct from old.provider_inputs or new.idempotency_key is distinct from old.idempotency_key
     or new.free_output_kind is distinct from old.free_output_kind or new.free_output_revision is distinct from old.free_output_revision then
    raise exception 'A job''s provider, model, prompt, price, inputs and allowance are fixed at submit' using errcode = 'FS002';
  end if;
  return new;
end $$;
revoke all on function public.jobs_keep_submitted_inputs() from public, anon, authenticated;
do $$
begin
  if not exists (select 1 from pg_trigger where tgrelid = 'public.jobs'::regclass and tgname = 'jobs_keep_submitted_inputs') then
    create trigger jobs_keep_submitted_inputs before update on public.jobs
      for each row execute function public.jobs_keep_submitted_inputs();
  end if;
end $$;

create table if not exists public.user_profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  status text not null default 'active' check (status in ('active', 'suspended')),
  suspended_at timestamptz,
  suspended_reason text,
  max_concurrent_jobs integer check (max_concurrent_jobs is null or max_concurrent_jobs between 1 and 100),
  max_jobs_per_minute integer check (max_jobs_per_minute is null or max_jobs_per_minute between 1 and 600),
  last_active_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists user_profiles_status_idx on public.user_profiles(status);
grant all on public.user_profiles to service_role;
alter table public.user_profiles enable row level security;
do $$ begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'user_profiles' and policyname = 'Users read own profile') then
    create policy "Users read own profile" on public.user_profiles for select to authenticated using (user_id = (select auth.uid()));
  end if;
end $$;

alter table public.app_settings
  add column if not exists chat_purchase_enabled boolean not null default false,
  add column if not exists telegram_purchase_url text not null default '',
  add column if not exists messenger_purchase_url text not null default '';

alter table public.credit_ledger drop constraint if exists credit_ledger_kind_check;
alter table public.credit_ledger add constraint credit_ledger_kind_check check (kind in ('grant', 'reserve', 'settle', 'refund', 'adjust', 'redeem'));

create table if not exists public.redeem_codes (
  id uuid primary key default gen_random_uuid(),
  code text not null unique check (code = upper(code)),
  credits integer not null check (credits > 0),
  max_uses integer not null default 1 check (max_uses >= 1),
  used_count integer not null default 0 check (used_count >= 0 and used_count <= max_uses),
  expires_at timestamptz,
  status text not null default 'active' check (status in ('active', 'revoked')),
  channel text,
  note text,
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  revoked_at timestamptz,
  revoked_by uuid references auth.users(id)
);
create index if not exists redeem_codes_status_idx on public.redeem_codes(status, created_at desc);
create index if not exists redeem_codes_note_idx on public.redeem_codes(note);
grant all on public.redeem_codes to service_role;
alter table public.redeem_codes enable row level security;

create table if not exists public.redeem_code_redemptions (
  id uuid primary key default gen_random_uuid(),
  code_id uuid not null references public.redeem_codes(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  ledger_entry_id bigint not null references public.credit_ledger(id),
  redeemed_at timestamptz not null default now(),
  unique (code_id, user_id)
);
create index if not exists redeem_redemptions_user_idx on public.redeem_code_redemptions(user_id, redeemed_at desc);
grant all on public.redeem_code_redemptions to service_role;
alter table public.redeem_code_redemptions enable row level security;
do $$ begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'redeem_code_redemptions' and policyname = 'Users read own redemptions') then
    create policy "Users read own redemptions" on public.redeem_code_redemptions for select to authenticated using (user_id = (select auth.uid()));
  end if;
end $$;

create table if not exists public.redeem_attempts (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  ip text not null default '',
  attempted_at timestamptz not null default now()
);
create index if not exists redeem_attempts_window_idx on public.redeem_attempts(user_id, ip, attempted_at desc);
grant all on public.redeem_attempts to service_role;
alter table public.redeem_attempts enable row level security;

create or replace function public.flow_redeem_code()
returns text language sql volatile security definer set search_path = public as $$
  select 'SF-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 4)) || '-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 4));
$$;
revoke all on function public.flow_redeem_code() from public, anon, authenticated;
grant execute on function public.flow_redeem_code() to service_role;

create or replace function public.admin_list_users(
  _actor uuid, _search text default '', _filter text default 'all', _sort text default 'created_at', _page integer default 1, _page_size integer default 25
) returns jsonb language plpgsql security definer set search_path = public as $$
declare result jsonb; total integer; offset_n integer := greatest(0, (_page - 1) * least(greatest(_page_size, 1), 100));
begin
  if not public.has_role(_actor, 'admin') then return jsonb_build_object('ok', false, 'code', 'forbidden'); end if;
  select count(*) into total from auth.users u
    left join public.user_profiles p on p.user_id = u.id
    where (coalesce(_search, '') = '' or u.email ilike '%' || btrim(_search) || '%' or u.id::text = btrim(_search))
      and (_filter = 'all' or (_filter = 'active' and coalesce(p.status, 'active') = 'active') or (_filter = 'suspended' and p.status = 'suspended') or (_filter = 'operators' and public.has_role(u.id, 'admin')));
  select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) into result from (
    select u.id as user_id, coalesce(u.email, '') as email, case when public.has_role(u.id, 'admin') then 'admin' else 'user' end as role,
      coalesce(p.status, 'active') as status, coalesce(w.balance, 0) as balance,
      coalesce(w.free_images, 0) as free_images, coalesce(w.free_videos, 0) as free_videos,
      (select count(*) from public.jobs j where j.user_id = u.id) as total_jobs,
      u.created_at, u.last_sign_in_at as last_active
    from auth.users u
    left join public.user_profiles p on p.user_id = u.id
    left join public.wallets w on w.user_id = u.id
    where (coalesce(_search, '') = '' or u.email ilike '%' || btrim(_search) || '%' or u.id::text = btrim(_search))
      and (_filter = 'all' or (_filter = 'active' and coalesce(p.status, 'active') = 'active') or (_filter = 'suspended' and p.status = 'suspended') or (_filter = 'operators' and public.has_role(u.id, 'admin')))
    order by
      case when _sort = 'balance' then coalesce(w.balance, 0) end desc nulls last,
      case when _sort = 'last_active' then u.last_sign_in_at end desc nulls last,
      case when _sort = 'created_at' or _sort not in ('balance', 'last_active') then u.created_at end desc
    offset offset_n limit least(greatest(_page_size, 1), 100)
  ) x;
  return jsonb_build_object('ok', true, 'users', result, 'total', total, 'page', greatest(_page, 1), 'page_size', least(greatest(_page_size, 1), 100));
end $$;

create or replace function public.admin_user_detail(_actor uuid, _user uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare profile jsonb; wallet jsonb; user_row jsonb; jobs jsonb; orders jsonb; ledger jsonb; redemptions jsonb;
begin
  if not public.has_role(_actor, 'admin') then return jsonb_build_object('ok', false, 'code', 'forbidden'); end if;
  select jsonb_build_object('user_id', u.id, 'email', coalesce(u.email, ''), 'created_at', u.created_at, 'last_active', u.last_sign_in_at,
    'role', case when public.has_role(u.id, 'admin') then 'admin' else 'user' end, 'status', coalesce(p.status, 'active'),
    'suspended_at', p.suspended_at, 'suspended_reason', p.suspended_reason,
    'max_concurrent_jobs', p.max_concurrent_jobs, 'max_jobs_per_minute', p.max_jobs_per_minute)
    into user_row from auth.users u left join public.user_profiles p on p.user_id = u.id where u.id = _user;
  if user_row is null then return jsonb_build_object('ok', false, 'code', 'not_found'); end if;
  select to_jsonb(w) into wallet from public.wallets w where w.user_id = _user;
  select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) into jobs from (select id,status,model_label,credits,created_at from public.jobs where user_id=_user order by created_at desc limit 25) x;
  select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) into orders from (select id,plan_name,credits,amount_mmk,mode,status,created_at,reviewed_at from public.payment_orders where user_id=_user order by created_at desc limit 25) x;
  select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) into ledger from (select id,kind,delta,balance_after,note,mode,created_at from public.credit_ledger where user_id=_user order by id desc limit 100) x;
  select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) into redemptions from (select r.id,r.code_id,r.redeemed_at,c.code,c.credits,c.channel,c.note from public.redeem_code_redemptions r join public.redeem_codes c on c.id=r.code_id where r.user_id=_user order by r.redeemed_at desc limit 50) x;
  return jsonb_build_object('ok', true, 'user', user_row, 'wallet', coalesce(wallet, '{}'::jsonb), 'jobs', jobs, 'orders', orders, 'ledger', ledger, 'redemptions', redemptions);
end $$;

create or replace function public.admin_adjust_credits(_actor uuid, _user uuid, _delta integer, _reason text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare bal integer; new_bal integer; entry bigint; reason text := btrim(coalesce(_reason, ''));
begin
  if not public.has_role(_actor, 'admin') then return jsonb_build_object('ok', false, 'code', 'forbidden'); end if;
  if not exists(select 1 from auth.users where id = _user) then return jsonb_build_object('ok', false, 'code', 'not_found'); end if;
  if _delta is null or _delta = 0 or reason = '' then return jsonb_build_object('ok', false, 'code', 'bad_request'); end if;
  insert into public.wallets(user_id) values (_user) on conflict do nothing;
  select balance into bal from public.wallets where user_id=_user for update;
  new_bal := bal + _delta;
  if new_bal < 0 then return jsonb_build_object('ok', false, 'code', 'negative_balance', 'balance', bal); end if;
  update public.wallets set balance=new_bal, updated_at=now() where user_id=_user;
  insert into public.credit_ledger(user_id,kind,delta,balance_after,note,mode) values (_user,'adjust',_delta,new_bal,left(reason,300),'live') returning id into entry;
  insert into public.admin_audit_log(actor_id,action,target,detail) values (_actor,'user.credit_adjust',_user::text,jsonb_build_object('user_id',_user,'delta',_delta,'reason',left(reason,300)));
  return jsonb_build_object('ok',true,'balance',new_bal,'ledger_entry_id',entry);
end $$;

create or replace function public.admin_set_user_status(_actor uuid, _user uuid, _action text, _reason text default '')
returns jsonb language plpgsql security definer set search_path = public as $$
declare target_role public.app_role; reason text := btrim(coalesce(_reason,''));
begin
  if not public.has_role(_actor,'admin') then return jsonb_build_object('ok',false,'code','forbidden'); end if;
  if _actor = _user then return jsonb_build_object('ok',false,'code','self_protection'); end if;
  if not exists(select 1 from auth.users where id = _user) then return jsonb_build_object('ok',false,'code','not_found'); end if;
  if _action is null or _action not in ('suspend','unsuspend') or (_action='suspend' and reason='') then return jsonb_build_object('ok',false,'code','bad_request'); end if;
  if public.has_role(_user,'admin') then return jsonb_build_object('ok',false,'code','operator_protected'); end if;
  insert into public.user_profiles(user_id) values(_user) on conflict do nothing;
  update public.user_profiles set status=case when _action='suspend' then 'suspended' else 'active' end,
    suspended_at=case when _action='suspend' then now() else null end,
    suspended_reason=case when _action='suspend' then left(reason,300) else null end, updated_at=now() where user_id=_user;
  insert into public.admin_audit_log(actor_id,action,target,detail) values(_actor,'user.'||_action,_user::text,jsonb_build_object('user_id',_user,'reason',left(reason,300)));
  return jsonb_build_object('ok',true,'status',case when _action='suspend' then 'suspended' else 'active' end);
end $$;

create or replace function public.admin_set_user_role(_actor uuid, _user uuid, _role public.app_role)
returns jsonb language plpgsql security definer set search_path = public as $$
begin
  if not public.has_role(_actor,'admin') then return jsonb_build_object('ok',false,'code','forbidden'); end if;
  if not exists(select 1 from auth.users where id = _user) then return jsonb_build_object('ok',false,'code','not_found'); end if;
  if _role is null then return jsonb_build_object('ok',false,'code','bad_request'); end if;
  if _actor = _user and _role <> 'admin' then return jsonb_build_object('ok',false,'code','self_protection'); end if;
  if _role='admin' then insert into public.user_roles(user_id,role) values(_user,'admin') on conflict do nothing;
  else delete from public.user_roles where user_id=_user and role='admin'; end if;
  insert into public.admin_audit_log(actor_id,action,target,detail) values(_actor,'user.role',_user::text,jsonb_build_object('role',_role));
  return jsonb_build_object('ok',true,'role',_role);
end $$;

create or replace function public.admin_set_user_limits(_actor uuid, _user uuid, _max_concurrent integer, _max_per_minute integer)
returns jsonb language plpgsql security definer set search_path = public as $$
begin
  if not public.has_role(_actor,'admin') then return jsonb_build_object('ok',false,'code','forbidden'); end if;
  if not exists(select 1 from auth.users where id = _user) then return jsonb_build_object('ok',false,'code','not_found'); end if;
  if _max_concurrent is not null and (_max_concurrent < 1 or _max_concurrent > 100) then return jsonb_build_object('ok',false,'code','bad_request'); end if;
  if _max_per_minute is not null and (_max_per_minute < 1 or _max_per_minute > 600) then return jsonb_build_object('ok',false,'code','bad_request'); end if;
  insert into public.user_profiles(user_id) values(_user) on conflict do nothing;
  update public.user_profiles set max_concurrent_jobs=_max_concurrent,max_jobs_per_minute=_max_per_minute,updated_at=now() where user_id=_user;
  insert into public.admin_audit_log(actor_id,action,target,detail) values(_actor,'user.limits',_user::text,jsonb_build_object('max_concurrent_jobs',_max_concurrent,'max_jobs_per_minute',_max_per_minute));
  return jsonb_build_object('ok',true);
end $$;

create or replace function public.admin_set_free_outputs(_actor uuid, _user uuid, _free_images integer, _free_videos integer, _reason text default '')
returns jsonb language plpgsql security definer set search_path = public as $$
declare reason text := btrim(coalesce(_reason,''));
begin
  if not public.has_role(_actor,'admin') then return jsonb_build_object('ok',false,'code','forbidden'); end if;
  if not exists(select 1 from auth.users where id = _user) then return jsonb_build_object('ok',false,'code','not_found'); end if;
  if _free_images is null or _free_videos is null or _free_images not between 0 and 3 or _free_videos not between 0 and 2 or reason='' then return jsonb_build_object('ok',false,'code','bad_request'); end if;
  insert into public.wallets(user_id) values(_user) on conflict do nothing;
  update public.wallets set free_images=_free_images,free_videos=_free_videos,
    free_images_revision=free_images_revision + case when free_images is distinct from _free_images then 1 else 0 end,
    free_videos_revision=free_videos_revision + case when free_videos is distinct from _free_videos then 1 else 0 end,
    updated_at=now() where user_id=_user;
  insert into public.admin_audit_log(actor_id,action,target,detail) values(_actor,'user.free_outputs',_user::text,jsonb_build_object('free_images',_free_images,'free_videos',_free_videos,'reason',left(reason,300)));
  return jsonb_build_object('ok',true,'free_images',_free_images,'free_videos',_free_videos);
end $$;

create or replace function public.admin_create_redeem_codes(_actor uuid, _credits integer, _quantity integer default 1, _max_uses integer default 1, _expires_at timestamptz default null, _channel text default null, _note text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare i integer; c text; rows jsonb := '[]'::jsonb;
begin
  if not public.has_role(_actor,'admin') then return jsonb_build_object('ok',false,'code','forbidden'); end if;
  if _credits is null or _quantity is null or _max_uses is null or _credits < 1 or _quantity not between 1 and 100 or _max_uses < 1 then return jsonb_build_object('ok',false,'code','bad_request'); end if;
  for i in 1.._quantity loop
    loop c := public.flow_redeem_code(); exit when not exists(select 1 from public.redeem_codes where code=c); end loop;
    insert into public.redeem_codes(code,credits,max_uses,expires_at,channel,note,created_by) values(c,_credits,_max_uses,_expires_at,nullif(left(_channel,30),''),nullif(left(_note,300),''),_actor);
    rows := rows || jsonb_build_array(jsonb_build_object('code',c,'credits',_credits,'max_uses',_max_uses,'expires_at',_expires_at,'channel',_channel,'note',_note));
  end loop;
  insert into public.admin_audit_log(actor_id,action,target,detail) values(_actor,'codes.create','redeem_codes',jsonb_build_object('credits',_credits,'quantity',_quantity,'max_uses',_max_uses,'channel',_channel,'note',_note));
  return jsonb_build_object('ok',true,'codes',rows);
end $$;

create or replace function public.admin_revoke_redeem_code(_actor uuid, _code text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare id uuid; changed boolean;
begin
  if not public.has_role(_actor,'admin') then return jsonb_build_object('ok',false,'code','forbidden'); end if;
  update public.redeem_codes set status='revoked',revoked_at=now(),revoked_by=_actor where code=upper(btrim(_code)) and status='active' returning redeem_codes.id into id;
  if id is null then return jsonb_build_object('ok',false,'code','not_found'); end if;
  insert into public.admin_audit_log(actor_id,action,target,detail) values(_actor,'codes.revoke',id::text,jsonb_build_object('code',upper(btrim(_code))));
  return jsonb_build_object('ok',true);
end $$;

create or replace function public.redeem_code(_user uuid, _code text, _ip text default '')
returns jsonb language plpgsql security definer set search_path = public as $$
declare normalized text := upper(btrim(coalesce(_code,''))); ip_addr text := left(coalesce(_ip,''),100); failures integer; c public.redeem_codes; existing uuid; bal integer; new_bal integer; entry bigint;
begin
  if not exists(select 1 from auth.users where id=_user) then return jsonb_build_object('ok',false,'code','invalid'); end if;
  if exists(select 1 from public.user_profiles where user_id=_user and status='suspended') then return jsonb_build_object('ok',false,'code','suspended'); end if;
  select count(*) into failures from public.redeem_attempts where attempted_at > now()-interval '10 minutes' and (user_id=_user or (ip_addr<>'' and ip=ip_addr));
  if failures >= 5 then return jsonb_build_object('ok',false,'code','rate_limited'); end if;

  -- Lock the wallet first, then the code. Every redemption for one user therefore has a
  -- consistent lock order, while the code lock serializes its use counter across users.
  insert into public.wallets(user_id) values(_user) on conflict do nothing;
  select balance into bal from public.wallets where user_id=_user for update;
  select * into c from public.redeem_codes where code=normalized for update;
  if c.id is null then
    insert into public.redeem_attempts(user_id,ip) values(_user,ip_addr);
    return jsonb_build_object('ok',false,'code','invalid');
  end if;
  select id into existing from public.redeem_code_redemptions where code_id=c.id and user_id=_user limit 1;
  if existing is not null then
    insert into public.redeem_attempts(user_id,ip) values(_user,ip_addr);
    return jsonb_build_object('ok',false,'code','already_redeemed');
  end if;
  if c.status <> 'active' then
    insert into public.redeem_attempts(user_id,ip) values(_user,ip_addr);
    return jsonb_build_object('ok',false,'code','revoked');
  end if;
  if c.expires_at is not null and c.expires_at<=now() then
    insert into public.redeem_attempts(user_id,ip) values(_user,ip_addr);
    return jsonb_build_object('ok',false,'code','expired');
  end if;
  if c.used_count >= c.max_uses then
    insert into public.redeem_attempts(user_id,ip) values(_user,ip_addr);
    return jsonb_build_object('ok',false,'code','used_up');
  end if;
  update public.redeem_codes set used_count=used_count+1 where id=c.id returning * into c;
  new_bal := bal + c.credits;
  update public.wallets set balance=new_bal,updated_at=now() where user_id=_user;
  insert into public.credit_ledger(user_id,kind,delta,balance_after,note,mode) values(_user,'redeem',c.credits,new_bal,'Redeemed code '||c.code,'live') returning id into entry;
  insert into public.redeem_code_redemptions(code_id,user_id,ledger_entry_id) values(c.id,_user,entry);
  return jsonb_build_object('ok',true,'credits',c.credits,'balance',new_bal,'code',c.code);
end $$;

create or replace function public.admin_update_chat_purchase_settings(_actor uuid, _enabled boolean, _telegram text default '', _messenger text default '')
returns jsonb language plpgsql security definer set search_path = public as $$
begin
  if not public.has_role(_actor,'admin') then return jsonb_build_object('ok',false,'code','forbidden'); end if;
  update public.app_settings set chat_purchase_enabled=coalesce(_enabled,false),telegram_purchase_url=left(coalesce(_telegram,''),500),messenger_purchase_url=left(coalesce(_messenger,''),500),updated_at=now(),updated_by=_actor where id=true;
  insert into public.admin_audit_log(actor_id,action,target,detail) values(_actor,'payments.chat_purchase','app_settings',jsonb_build_object('enabled',_enabled,'telegram',left(coalesce(_telegram,''),500),'messenger',left(coalesce(_messenger,''),500)));
  return jsonb_build_object('ok',true);
end $$;

revoke all on function public.admin_list_users(uuid,text,text,text,integer,integer), public.admin_user_detail(uuid,uuid), public.admin_adjust_credits(uuid,uuid,integer,text), public.admin_set_user_status(uuid,uuid,text,text), public.admin_set_user_role(uuid,uuid,public.app_role), public.admin_set_user_limits(uuid,uuid,integer,integer), public.admin_set_free_outputs(uuid,uuid,integer,integer,text), public.admin_create_redeem_codes(uuid,integer,integer,integer,timestamptz,text,text), public.admin_revoke_redeem_code(uuid,text), public.redeem_code(uuid,text,text), public.admin_update_chat_purchase_settings(uuid,boolean,text,text) from public, anon, authenticated;
grant execute on function public.admin_list_users(uuid,text,text,text,integer,integer), public.admin_user_detail(uuid,uuid), public.admin_adjust_credits(uuid,uuid,integer,text), public.admin_set_user_status(uuid,uuid,text,text), public.admin_set_user_role(uuid,uuid,public.app_role), public.admin_set_user_limits(uuid,uuid,integer,integer), public.admin_set_free_outputs(uuid,uuid,integer,integer,text), public.admin_create_redeem_codes(uuid,integer,integer,integer,timestamptz,text,text), public.admin_revoke_redeem_code(uuid,text), public.redeem_code(uuid,text,text), public.admin_update_chat_purchase_settings(uuid,boolean,text,text) to service_role;

-- Preserve the current starter-aware billing function while adding status and per-user limits.
create or replace function public.create_jobs(_user uuid, _batch_key text, _items jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  s public.app_settings; w public.wallets; mp public.model_prices; up public.user_profiles;
  n integer; active_n integer; recent_n integer; total integer := 0; bal integer; active_limit integer; minute_limit integer;
  item jsonb; i integer := 0; jid uuid; ids uuid[] := '{}'; p text; ar text; v text; vd text; vi jsonb;
  costs integer[] := array[]::integer[]; free_kinds text[] := array[]::text[]; free_revisions bigint[] := array[]::bigint[];
  cost integer; m text; imgs jsonb; cnt integer; owned integer; free_kind text; free_revision bigint;
begin
  if _user is null or _batch_key is null or char_length(_batch_key) not between 8 and 64 then return jsonb_build_object('ok', false, 'code', 'bad_request'); end if;
  if jsonb_typeof(_items) is distinct from 'array' then return jsonb_build_object('ok', false, 'code', 'bad_request'); end if;
  n := jsonb_array_length(_items); select * into s from public.app_settings where id;
  select * into up from public.user_profiles where user_id=_user;
  if up.status = 'suspended' then return jsonb_build_object('ok', false, 'code', 'suspended'); end if;
  active_limit := coalesce(up.max_concurrent_jobs, s.max_active_jobs_per_user); minute_limit := coalesce(up.max_jobs_per_minute, s.max_jobs_per_minute);
  if n < 1 or n > s.max_batch_size then return jsonb_build_object('ok', false, 'code', 'batch_size', 'limit', s.max_batch_size); end if;
  insert into public.wallets (user_id) values (_user) on conflict do nothing;
  select * into w from public.wallets where user_id = _user for update;
  select coalesce(array_agg(id order by idempotency_key), '{}') into ids from public.jobs where user_id = _user and batch_key = _batch_key;
  if cardinality(ids) > 0 then return jsonb_build_object('ok', true, 'replayed', true, 'job_ids', to_jsonb(ids), 'balance', w.balance); end if;
  if not s.commercial_terms_verified then return jsonb_build_object('ok', false, 'code', 'generation_disabled'); end if;
  select count(*) into active_n from public.jobs where user_id = _user and status in ('queued', 'dispatching', 'running');
  if active_n + n > active_limit then return jsonb_build_object('ok', false, 'code', 'concurrency_limit', 'limit', active_limit, 'active', active_n); end if;
  select count(*) into recent_n from public.jobs where user_id = _user and created_at > now() - interval '1 minute';
  if recent_n + n > minute_limit then return jsonb_build_object('ok', false, 'code', 'rate_limit', 'limit', minute_limit); end if;
  for item in select * from jsonb_array_elements(_items) loop
    select * into mp from public.model_prices where model_key = item->>'model_key' and active for share;
    if not found then return jsonb_build_object('ok', false, 'code', 'unknown_model'); end if;
    if (mp.kind = 'image' and not s.image_generation_enabled) or (mp.kind = 'video' and not s.video_generation_enabled) or (mp.kind = 'video' and mp.provider = 'topapi' and not s.topapi_video_enabled) then return jsonb_build_object('ok', false, 'code', 'generation_disabled'); end if;
    p := btrim(coalesce(item->>'prompt', '')); if char_length(p) not between 1 and 4000 then return jsonb_build_object('ok', false, 'code', 'bad_prompt'); end if;
    if mp.kind = 'image' and coalesce(item->>'aspect_ratio', '') not in ('1:1', '16:9', '9:16', '4:3') then return jsonb_build_object('ok', false, 'code', 'bad_aspect_ratio'); end if;
    m := coalesce(item->>'video_image_mode', 'text'); imgs := coalesce(item->'images', '[]'::jsonb); if jsonb_typeof(imgs) <> 'array' then return jsonb_build_object('ok', false, 'code', 'bad_images'); end if; cnt := jsonb_array_length(imgs);
    if mp.kind = 'video' and mp.provider = 'topapi' then
      if coalesce(item->>'aspect_ratio', '') not in ('16:9', '9:16') then return jsonb_build_object('ok', false, 'code', 'bad_aspect_ratio'); end if;
      if coalesce(item->>'voice', '') not in ('', 'aria', 'helio') or char_length(btrim(coalesce(item->>'voice_description', ''))) > 600 then return jsonb_build_object('ok', false, 'code', 'bad_voice'); end if;
      if m not in ('text', 'startFrame', 'startAndEnd', 'reference') or (m = 'text' and cnt <> 0) or (m = 'startFrame' and cnt <> 1) or (m = 'startAndEnd' and cnt <> 2) or (m = 'reference' and cnt not between 1 and 5) then return jsonb_build_object('ok', false, 'code', 'bad_images'); end if;
      if cnt > 0 then
        if exists (select 1 from jsonb_array_elements(imgs) e where jsonb_typeof(e) <> 'string' or (e #>> '{}') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') then return jsonb_build_object('ok', false, 'code', 'bad_images'); end if;
        select count(*) into owned from (select x.id from public.video_inputs x where x.user_id = _user and x.id in (select (e #>> '{}')::uuid from jsonb_array_elements(imgs) e) for share) held;
        if owned <> cnt then return jsonb_build_object('ok', false, 'code', 'bad_images'); end if;
      end if;
    elsif m <> 'text' or cnt <> 0 then return jsonb_build_object('ok', false, 'code', 'bad_images'); end if;
    cost := mp.credits; free_kind := null; free_revision := null;
    if s.starter_enabled and mp.kind = 'image' and w.free_images > 0 then
      w.free_images := w.free_images - 1; cost := 0; free_kind := 'image'; free_revision := w.free_images_revision;
    elsif s.starter_enabled and mp.kind = 'video' and w.free_videos > 0 then
      w.free_videos := w.free_videos - 1; cost := 0; free_kind := 'video'; free_revision := w.free_videos_revision;
    end if;
    costs := array_append(costs, cost); free_kinds := array_append(free_kinds, free_kind); free_revisions := array_append(free_revisions, free_revision); total := total + cost;
  end loop;
  if (_items->0) ? 'expected_total' and (_items->0->'expected_total') is distinct from to_jsonb(total) then return jsonb_build_object('ok', false, 'code', 'quote_changed'); end if;
  if w.balance < total then return jsonb_build_object('ok', false, 'code', 'insufficient_credits', 'needed', total, 'balance', w.balance); end if;
  bal := w.balance; ids := '{}';
  for item in select * from jsonb_array_elements(_items) loop
    select * into mp from public.model_prices where model_key = item->>'model_key' and active for share; cost := costs[i+1]; free_kind := free_kinds[i+1]; free_revision := free_revisions[i+1]; p := btrim(item->>'prompt'); ar := null; vi := '{}'::jsonb;
    if mp.kind = 'image' then ar := item->>'aspect_ratio'; elsif mp.provider = 'topapi' then ar := item->>'aspect_ratio'; v := coalesce(item->>'voice', ''); vd := btrim(coalesce(item->>'voice_description', '')); m := coalesce(item->>'video_image_mode', 'text'); vi := jsonb_build_object('duration', 10, 'video_image_mode', m); if m <> 'text' then vi := vi || jsonb_build_object('images', item->'images'); end if; if v <> '' then vi := vi || jsonb_build_object('voice', v); end if; if vd <> '' then vi := vi || jsonb_build_object('voice_description', vd); end if; end if;
    insert into public.jobs (user_id,batch_key,idempotency_key,kind,model_key,model_label,provider,provider_service,provider_quality,provider_model,prompt,aspect_ratio,credits,provider_inputs,free_output_kind,free_output_revision) values (_user,_batch_key,_batch_key || ':' || lpad(i::text,3,'0'),mp.kind,mp.model_key,mp.label,mp.provider,mp.provider_service,mp.provider_quality,mp.provider_model,p,ar,cost,vi,free_kind,free_revision) returning id into jid;
    bal := bal - cost; insert into public.credit_ledger(user_id,kind,delta,balance_after,job_id,note,mode) values(_user,'reserve',-cost,bal,jid,case when cost=0 then 'Free '||mp.kind||' reserved for ' else 'Reserved for ' end||mp.label,'live'); ids := ids || jid; i := i + 1;
  end loop;
  update public.wallets set balance=bal,free_images=w.free_images,free_videos=w.free_videos,updated_at=now() where user_id=_user;
  return jsonb_build_object('ok',true,'replayed',false,'job_ids',to_jsonb(ids),'total',total,'balance',bal);
end $$;

create or replace function public.finalize_job(
  _job uuid, _outcome text, _error_code text default null, _error_message text default null,
  _result_path text default null, _result_mime text default null, _result_bytes integer default null)
returns text language plpgsql security definer set search_path = '' as $$
declare j public.jobs; bal integer; restore_free boolean := false;
begin
  if _outcome is null or _outcome not in ('succeeded', 'failed', 'canceled') then raise exception 'bad outcome'; end if;
  select * into j from public.jobs where id = _job for update;
  if not found then return 'not_found'; end if;
  if j.status in ('succeeded', 'failed', 'canceled') then return 'already_final'; end if;
  if _outcome = 'succeeded' then
    select balance into bal from public.wallets where user_id = j.user_id for update;
    insert into public.credit_ledger (user_id, kind, delta, balance_after, job_id, note, mode)
      values (j.user_id, 'settle', 0, bal, j.id, case when j.credits = 0 then 'Free ' || j.kind || ' used for ' else 'Charged for ' end || j.model_label, 'live');
  else
    if j.free_output_kind = 'image' then
      update public.wallets set balance = balance + j.credits,
        free_images = case when free_images_revision = j.free_output_revision then least(3, free_images + 1) else free_images end,
        updated_at = now() where user_id = j.user_id returning balance into bal;
    elsif j.free_output_kind = 'video' then
      update public.wallets set balance = balance + j.credits,
        free_videos = case when free_videos_revision = j.free_output_revision then least(2, free_videos + 1) else free_videos end,
        updated_at = now() where user_id = j.user_id returning balance into bal;
    else
      update public.wallets set balance = balance + j.credits, updated_at = now()
        where user_id = j.user_id returning balance into bal;
    end if;
    insert into public.credit_ledger (user_id, kind, delta, balance_after, job_id, note, mode)
      values (j.user_id, 'refund', j.credits, bal, j.id, case when j.credits = 0 then 'Free ' || j.kind || ' returned for ' else 'Returned for ' end || j.model_label, 'live');
  end if;
  update public.jobs set status = _outcome, error_code = _error_code, error_message = left(_error_message, 500),
      result_path = _result_path, result_mime = _result_mime, result_bytes = _result_bytes,
      locked_by = null, lease_expires_at = null, finished_at = now(), updated_at = now() where id = _job;
  update public.sandbox_leases set released_at = now() where job_id = _job and released_at is null;
  return 'ok';
end $$;

revoke all on function public.create_jobs(uuid,text,jsonb), public.finalize_job(uuid,text,text,text,text,text,integer) from public, anon, authenticated;
grant execute on function public.create_jobs(uuid,text,jsonb), public.finalize_job(uuid,text,text,text,text,text,integer) to service_role;
notify pgrst, 'reload schema';
