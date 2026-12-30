-- Idempotent: browser clients may read owned projects but never mutate trusted state.
set local lock_timeout = '5s';
alter table public.editor_projects enable row level security;
revoke insert, update, delete, truncate, references, trigger on public.editor_projects from public, anon, authenticated;
revoke select on public.editor_projects from public, anon;
grant select on public.editor_projects to authenticated;
grant all on public.editor_projects to service_role;
do $$ declare p record; begin
  for p in select policyname from pg_policies where schemaname='public' and tablename='editor_projects' loop
    execute format('drop policy %I on public.editor_projects', p.policyname);
  end loop;
end $$;
create policy "editor_projects owner select" on public.editor_projects
  for select to authenticated using (auth.uid() = user_id);

-- Service-managed limits: lowering a limit takes effect on the next reservation.
create table if not exists public.editor_harness_limits (
  action text primary key check (action in ('plan','vo','bgm')),
  daily_limit integer not null check (daily_limit between 0 and 100000)
);
insert into public.editor_harness_limits(action,daily_limit) values ('plan',30),('vo',15),('bgm',15)
  on conflict (action) do nothing;
create table if not exists public.editor_harness_daily_usage (
  user_id uuid not null references auth.users(id) on delete cascade,
  action text not null references public.editor_harness_limits(action),
  usage_day date not null,
  attempts integer not null check (attempts > 0),
  primary key (user_id,action,usage_day)
);
alter table public.editor_harness_limits enable row level security;
alter table public.editor_harness_daily_usage enable row level security;
revoke all on public.editor_harness_limits, public.editor_harness_daily_usage from public, anon, authenticated;
grant all on public.editor_harness_limits, public.editor_harness_daily_usage to service_role;

create or replace function public.reserve_editor_harness_attempt(_user uuid, _action text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare lim integer; reserved integer;
begin
  if _user is null or not exists(select 1 from auth.users where id=_user) then
    return jsonb_build_object('ok',false,'code','unauthorized');
  end if;
  if exists(select 1 from auth.users where id=_user and (deleted_at is not null or banned_until > now())) then
    return jsonb_build_object('ok',false,'code','suspended');
  end if;
  -- Missing profile is active, matching create_jobs/create_premium_job semantics.
  -- Lock existing account state against a concurrent suspension transaction.
  perform 1 from public.user_profiles where user_id=_user for share;
  if exists(select 1 from public.user_profiles where user_id=_user and status='suspended') then
    return jsonb_build_object('ok',false,'code','suspended');
  end if;
  select daily_limit into lim from public.editor_harness_limits where action=_action;
  if lim is null then return jsonb_build_object('ok',false,'code','unavailable'); end if;
  if lim=0 then return jsonb_build_object('ok',false,'code','rate_limited'); end if;
  insert into public.editor_harness_daily_usage(user_id,action,usage_day,attempts)
    values(_user,_action,(now() at time zone 'UTC')::date,1)
    on conflict(user_id,action,usage_day) do update
      set attempts=editor_harness_daily_usage.attempts+1
      where editor_harness_daily_usage.attempts < lim
    returning attempts into reserved;
  if reserved is null then return jsonb_build_object('ok',false,'code','rate_limited'); end if;
  return jsonb_build_object('ok',true);
end $$;
revoke all on function public.reserve_editor_harness_attempt(uuid,text) from public, anon, authenticated;
grant execute on function public.reserve_editor_harness_attempt(uuid,text) to service_role;
