-- Muse2API: singleton public metadata, Vault-only API key, admin/service-role mutations.
begin;
set local lock_timeout = '5s';
create table if not exists public.muse2api_settings (
 id boolean primary key default true check (id),
 enabled boolean not null default false,
 base_url text not null default 'https://example.invalid/v1'
   check (char_length(base_url) <= 500 and base_url ~ '^https://[^/@?#[:space:]]+(/[^@?#[:space:]]*)?$'),
 updated_at timestamptz,
 version bigint not null default 0
);
insert into public.muse2api_settings(id) values(true) on conflict do nothing;
alter table public.muse2api_settings enable row level security;
revoke all on public.muse2api_settings from public, anon, authenticated, service_role;
grant select on public.muse2api_settings to service_role;

create or replace function public.get_muse2api_config() returns jsonb
language sql security definer set search_path='' as $$
 select jsonb_build_object('enabled',s.enabled,'baseUrl',s.base_url,'updatedAt',s.updated_at,
 'version',s.version,'configured',exists(select from vault.secrets where name='flow-studio/muse2api/api-key'))
 from public.muse2api_settings s where s.id
$$;
create or replace function public.get_muse2api_key() returns jsonb
language sql security definer set search_path='' as $$
 select public.get_muse2api_config() || jsonb_build_object('secret',
 (select decrypted_secret from vault.decrypted_secrets where name='flow-studio/muse2api/api-key'))
$$;
create or replace function public.save_muse2api_config(
 _actor uuid, _secret text, _base_url text, _enabled boolean, _version bigint
) returns jsonb language plpgsql security definer set search_path='' as $$
declare v bigint; previous_url text; sid uuid; nm constant text := 'flow-studio/muse2api/api-key';
begin
 if public.has_role(_actor,'admin') is not true then raise insufficient_privilege; end if;
 if _base_url is null or length(_base_url)>500 or _enabled is null
    or _base_url !~ '^https://[^/@?#[:space:]]+(/[^@?#[:space:]]*)?$'
    or (_secret is not null and (length(trim(_secret)) not between 10 and 2048 or trim(_secret) !~ '^[!-~]+$' or position(trim(_secret) in _base_url)>0))
 then raise exception 'Invalid request'; end if;
 select version,base_url into strict v,previous_url from public.muse2api_settings where id for update;
 if v is distinct from _version then return jsonb_build_object('ok',false,'code','stale'); end if;
 select id into sid from vault.secrets where name=nm;
 if _secret is null and lower(regexp_replace(split_part(previous_url,'/',3),':443$','')) is distinct from lower(regexp_replace(split_part(_base_url,'/',3),':443$','')) and sid is not null then
   return jsonb_build_object('ok',false,'code','reenter_key');
 end if;
 if _enabled and _secret is null and sid is null then return jsonb_build_object('ok',false,'code','bad_key'); end if;
 if _secret is not null then
   if sid is null then perform vault.create_secret(trim(_secret),nm,'Muse2API API key',null);
   else perform vault.update_secret(sid,trim(_secret),nm,'Muse2API API key',null); end if;
 end if;
 update public.muse2api_settings set enabled=_enabled,base_url=_base_url,updated_at=now(),version=version+1 where id;
 insert into public.admin_audit_log(actor_id,action,target,detail)
 values(_actor,'muse2api.save','muse2api',jsonb_build_object('version',v+1));
 return jsonb_build_object('ok',true);
end $$;
create or replace function public.delete_muse2api_key(_actor uuid,_version bigint) returns jsonb
language plpgsql security definer set search_path='' as $$
declare v bigint;
begin
 if public.has_role(_actor,'admin') is not true then raise insufficient_privilege; end if;
 select version into strict v from public.muse2api_settings where id for update;
 if v is distinct from _version then return jsonb_build_object('ok',false,'code','stale'); end if;
 delete from vault.secrets where name='flow-studio/muse2api/api-key';
 update public.muse2api_settings set enabled=false,updated_at=now(),version=version+1 where id;
 insert into public.admin_audit_log(actor_id,action,target,detail)
 values(_actor,'muse2api.remove','muse2api',jsonb_build_object('version',v+1));
 return jsonb_build_object('ok',true);
end $$;
revoke all on function public.get_muse2api_config(),public.get_muse2api_key(),
 public.save_muse2api_config(uuid,text,text,boolean,bigint),public.delete_muse2api_key(uuid,bigint)
 from public,anon,authenticated;
grant execute on function public.get_muse2api_config(),public.get_muse2api_key(),
 public.save_muse2api_config(uuid,text,text,boolean,bigint),public.delete_muse2api_key(uuid,bigint) to service_role;

-- Preserve every existing provider rule (including deployment-specific rules).
do $$
declare item record; expr text; extra text;
begin
 for item in select * from (values ('model_prices','model_prices_provider_check'),('jobs','jobs_provider_known'),
   ('model_prices','model_prices_image_provider'),('jobs','jobs_image_provider')) as t(tbl,con) loop
   select pg_get_expr(c.conbin,c.conrelid) into strict expr from pg_constraint c
   where c.conrelid=('public.'||item.tbl)::regclass and c.conname=item.con;
   if position('muse2api' in expr)=0 then
     extra := case when item.tbl='jobs' then
       $rule$provider = 'muse2api' and batch_key ~ '^editor-[0-9a-f-]{36}-[0-9]+$'
       and provider_inputs = '{}'::jsonb and aspect_ratio is not null and
       ((model_key='muse.image' and kind='image' and provider_model is not distinct from 'muse-image' and aspect_ratio in ('16:9','9:16','1:1','4:3'))
       or (model_key='muse.video' and kind='video' and provider_model is not distinct from 'muse-video' and aspect_ratio in ('16:9','9:16','1:1')))$rule$
       else $rule$provider='muse2api' and ((model_key='muse.image' and kind='image' and provider_model is not distinct from 'muse-image') or (model_key='muse.video' and kind='video' and provider_model is not distinct from 'muse-video'))$rule$ end;
     execute format('alter table public.%I drop constraint %I',item.tbl,item.con);
     execute format('alter table public.%I add constraint %I check ((%s) or (%s))',item.tbl,item.con,expr,extra);
   end if;
 end loop;
end $$;
insert into public.model_prices(model_key,kind,provider,provider_model,label,credits,active) values
 ('muse.image','image','muse2api','muse-image','Muse Image',1,true),
 ('muse.video','video','muse2api','muse-video','Muse Video (5s)',5,true)
on conflict (model_key) do nothing;
commit;
notify pgrst,'reload schema';
