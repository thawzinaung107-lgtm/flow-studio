-- Requires Supabase Vault. Only non-secret editor configuration belongs in public.
begin;
set local lock_timeout = '5s';

create table if not exists public.editor_llm_settings (
  id boolean primary key default true check (id),
  enabled boolean not null default false,
  base_url text not null default 'https://api.openai.com/v1'
    check (base_url ~ '^https://' and char_length(base_url) <= 500),
  model text not null default '' check (char_length(model) <= 200),
  updated_at timestamptz,
  version bigint not null default 0
);
insert into public.editor_llm_settings (id) values (true) on conflict do nothing;
alter table public.editor_llm_settings enable row level security;
revoke all on public.editor_llm_settings from public, anon, authenticated, service_role;
grant select, update on public.editor_llm_settings to service_role;

create or replace function public.get_editor_llm_secret() returns jsonb
language sql security definer set search_path = '' as $$
  select jsonb_build_object(
    'configured', v.decrypted_secret is not null, 'secret', v.decrypted_secret,
    'baseUrl', s.base_url, 'model', s.model, 'enabled', s.enabled,
    'updatedAt', s.updated_at, 'version', s.version
  ) from public.editor_llm_settings s
  left join vault.decrypted_secrets v on v.name = 'flow-studio/editor-llm/api-key'
  where s.id
$$;

create or replace function public.save_editor_llm_secret(
  _actor uuid, _secret text, _base_url text, _model text, _enabled boolean, _version bigint
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  current_version bigint;
  secret_id uuid;
  key_name constant text := 'flow-studio/editor-llm/api-key';
begin
  if public.has_role(_actor, 'admin') is not true then raise insufficient_privilege; end if;
  if coalesce(length(trim(_secret)), 0) < 10 or _base_url is null
     or _base_url !~ '^https://[^/@?#[:space:]]+(/[^@?#[:space:]]*)?$'
     or position(trim(_secret) in _base_url) > 0 or position(trim(_secret) in _model) > 0 then
    raise exception 'Invalid request';
  end if;
  select version into strict current_version from public.editor_llm_settings where id for update;
  if current_version is distinct from _version then
    return jsonb_build_object('ok', false, 'code', 'stale');
  end if;
  select id into secret_id from vault.secrets where name = key_name;
  if secret_id is null then
    perform vault.create_secret(trim(_secret), key_name, 'Editor LLM API key', null);
  else
    perform vault.update_secret(secret_id, trim(_secret), key_name, 'Editor LLM API key', null);
  end if;
  update public.editor_llm_settings set base_url = _base_url, model = trim(_model), enabled = _enabled,
    updated_at = now(), version = version + 1 where id;
  insert into public.admin_audit_log (actor_id, action, target, detail)
    values (_actor, 'editor_llm.save', 'editor-llm', jsonb_build_object('version', current_version + 1));
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.update_editor_llm_settings(
  _actor uuid, _base_url text, _model text, _enabled boolean, _version bigint
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare current_version bigint;
begin
  if public.has_role(_actor, 'admin') is not true then raise insufficient_privilege; end if;
  if _base_url is null or _base_url !~ '^https://[^/@?#[:space:]]+(/[^@?#[:space:]]*)?$' then
    raise exception 'Invalid request';
  end if;
  select version into strict current_version from public.editor_llm_settings where id for update;
  if current_version is distinct from _version then
    return jsonb_build_object('ok', false, 'code', 'stale');
  end if;
  update public.editor_llm_settings set base_url = _base_url, model = trim(_model), enabled = _enabled,
    updated_at = now(), version = version + 1 where id;
  insert into public.admin_audit_log (actor_id, action, target, detail)
    values (_actor, 'editor_llm.update', 'editor-llm', jsonb_build_object('version', current_version + 1));
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.remove_editor_llm_secret(_actor uuid, _version bigint)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare current_version bigint;
begin
  if public.has_role(_actor, 'admin') is not true then raise insufficient_privilege; end if;
  select version into strict current_version from public.editor_llm_settings where id for update;
  if current_version is distinct from _version then
    return jsonb_build_object('ok', false, 'code', 'stale');
  end if;
  delete from vault.secrets where name = 'flow-studio/editor-llm/api-key';
  update public.editor_llm_settings set enabled = false, updated_at = now(), version = version + 1 where id;
  insert into public.admin_audit_log (actor_id, action, target, detail)
    values (_actor, 'editor_llm.remove', 'editor-llm', jsonb_build_object('version', current_version + 1));
  return jsonb_build_object('ok', true);
end $$;

revoke all on function public.get_editor_llm_secret(),
  public.save_editor_llm_secret(uuid,text,text,text,boolean,bigint),
  public.update_editor_llm_settings(uuid,text,text,boolean,bigint),
  public.remove_editor_llm_secret(uuid,bigint) from public, anon, authenticated;
grant execute on function public.get_editor_llm_secret(),
  public.save_editor_llm_secret(uuid,text,text,text,boolean,bigint),
  public.update_editor_llm_settings(uuid,text,text,boolean,bigint),
  public.remove_editor_llm_secret(uuid,bigint) to service_role;
commit;
notify pgrst, 'reload schema';
