-- Apply only after reviewing. Secrets are encrypted in Supabase Vault; this operation never stores plaintext in public tables.
begin;
set local lock_timeout='5s';
create table if not exists public.provider_key_settings (
 provider text primary key check(provider in ('topapi','jcsdo')),
 enabled boolean not null default true,
 low_balance integer not null default 10000 check(low_balance>=0),
 max_cost integer check(max_cost is null or max_cost>0),
 daily_limit integer check(daily_limit is null or daily_limit>0),
 spent integer not null default 0 check(spent>=0),
 updated_at timestamptz,
 version bigint not null default 0
);
insert into public.provider_key_settings(provider) values('topapi'),('jcsdo') on conflict do nothing;
alter table public.provider_key_settings enable row level security;
revoke all on public.provider_key_settings from public,anon,authenticated;
grant select,update on public.provider_key_settings to service_role;

create or replace function public.get_provider_secret(_provider text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare s record; v record; begin
 if _provider not in ('topapi','jcsdo') then raise exception 'Unknown provider'; end if;
 select * into s from public.provider_key_settings where provider=_provider;
 select decrypted_secret,created_at,updated_at into v from vault.decrypted_secrets where name='flow-studio/'||_provider||'/api-key' limit 1;
 return jsonb_build_object('configured',v.decrypted_secret is not null,'secret',v.decrypted_secret,'updatedAt',coalesce(v.updated_at,v.created_at),'version',coalesce(s.version,0),'enabled',coalesce(s.enabled,true),'lowBalance',coalesce(s.low_balance,10000),'maxCost',s.max_cost,'dailyLimit',s.daily_limit,'spent',coalesce(s.spent,0));
end $$;

create or replace function public.save_provider_secret(_actor uuid,_provider text,_secret text,_version bigint) returns jsonb
language plpgsql security definer set search_path='' as $$
declare s record; secret_id uuid; begin
 if public.has_role(_actor,'admin') is not true or _provider not in ('topapi','jcsdo') or length(trim(_secret))<10 then raise exception 'Invalid request';end if;
 select * into s from public.provider_key_settings where provider=_provider for update;
 if s.version is distinct from _version then return jsonb_build_object('ok',false,'code','stale');end if;
 select vs.id into secret_id from vault.secrets vs where name='flow-studio/'||_provider||'/api-key' limit 1;
 if secret_id is null then perform vault.create_secret(trim(_secret),'flow-studio/'||_provider||'/api-key','API key for '||_provider,null); else perform vault.update_secret(secret_id,trim(_secret),'flow-studio/'||_provider||'/api-key','API key for '||_provider,null);end if;
 update public.provider_key_settings set updated_at=now(),version=version+1 where provider=_provider;
 insert into public.admin_audit_log(actor_id,action,target,detail) values(_actor,'provider_key.save',_provider,jsonb_build_object('version',s.version+1));return jsonb_build_object('ok',true);
end $$;

create or replace function public.remove_provider_secret(_actor uuid,_provider text,_version bigint) returns jsonb
language plpgsql security definer set search_path='' as $$
declare s record; begin
 if public.has_role(_actor,'admin') is not true or _provider not in ('topapi','jcsdo') then raise exception 'Invalid request';end if;
 select * into s from public.provider_key_settings where provider=_provider for update;if s.version is distinct from _version then return jsonb_build_object('ok',false,'code','stale');end if;
 delete from vault.secrets where name='flow-studio/'||_provider||'/api-key'; update public.provider_key_settings set enabled=false,updated_at=now(),version=version+1 where provider=_provider;
 insert into public.admin_audit_log(actor_id,action,target,detail) values(_actor,'provider_key.remove',_provider,jsonb_build_object('version',s.version+1));return jsonb_build_object('ok',true);
end $$;

create or replace function public.update_provider_settings(_actor uuid,_provider text,_version bigint,_enabled boolean,_low_balance integer,_max_cost integer,_daily_limit integer) returns jsonb
language plpgsql security definer set search_path='' as $$
declare s record;begin
 if public.has_role(_actor,'admin') is not true or _provider not in ('topapi','jcsdo') or _low_balance<0 or (_max_cost is not null and _max_cost<1) or (_daily_limit is not null and _daily_limit<1) then raise exception 'Invalid request';end if;
 select * into s from public.provider_key_settings where provider=_provider for update;if s.version is distinct from _version then return jsonb_build_object('ok',false,'code','stale');end if;
 update public.provider_key_settings set enabled=_enabled,low_balance=_low_balance,max_cost=_max_cost,daily_limit=_daily_limit,updated_at=now(),version=version+1 where provider=_provider;return jsonb_build_object('ok',true);
end $$;
revoke all on function public.get_provider_secret(text),public.save_provider_secret(uuid,text,text,bigint),public.remove_provider_secret(uuid,text,bigint),public.update_provider_settings(uuid,text,bigint,boolean,integer,integer,integer) from public,anon,authenticated;
grant execute on function public.get_provider_secret(text),public.save_provider_secret(uuid,text,text,bigint),public.remove_provider_secret(uuid,text,bigint),public.update_provider_settings(uuid,text,bigint,boolean,integer,integer,integer) to service_role;
notify pgrst,'reload schema';commit;
