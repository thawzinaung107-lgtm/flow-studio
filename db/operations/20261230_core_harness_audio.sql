-- Core Harness audio providers. Secrets remain in Vault; all mutations are admin/service-role RPCs.
begin;
set local lock_timeout = '5s';

create table if not exists public.audio_provider_settings (
 id boolean primary key default true check (id),
 vibi_enabled boolean not null default false, vibi_default_voice_id text not null default '',
 vibi_default_model_id text not null default 'eleven_v3',
 mysandbox_suno_enabled boolean not null default false, mysandbox_suno_default_model text not null default 'v6-mini',
 music_primary text not null default 'mysandbox_suno' check (music_primary in ('mysandbox_suno','topapi')),
 music_fallback_enabled boolean not null default true, updated_at timestamptz, version bigint not null default 0
);
insert into public.audio_provider_settings(id) values(true) on conflict do nothing;
alter table public.audio_provider_settings enable row level security;
revoke all on public.audio_provider_settings from public, anon, authenticated, service_role;
grant select, update on public.audio_provider_settings to service_role;

alter table public.editor_projects alter column audio_path drop not null;
alter table public.editor_projects alter column audio_bytes set default 0;
alter table public.editor_projects add column if not exists voiceover_mode text not null default 'upload' check (voiceover_mode in ('ai','upload','off'));
alter table public.editor_projects add column if not exists bgm_mode text not null default 'off' check (bgm_mode in ('ai','upload','off'));
alter table public.editor_projects add column if not exists topic_prompt text;
alter table public.editor_projects add column if not exists bgm_prompt text;
alter table public.editor_projects add column if not exists bgm_path text;
alter table public.editor_projects add column if not exists bgm_volume_db numeric not null default -22 check (bgm_volume_db between -36 and 0);
alter table public.editor_projects add column if not exists harness_stage text not null default 'setup' check (harness_stage in ('setup','storyboard','produce','export','done','failed'));
alter table public.editor_projects add column if not exists harness_meta jsonb not null default '{}'::jsonb;

create or replace function public.get_audio_provider_secret() returns jsonb language sql security definer set search_path='' as $$
 select jsonb_build_object('version',s.version,'music_primary',s.music_primary,'music_fallback_enabled',s.music_fallback_enabled,
 'vibi',jsonb_build_object('enabled',s.vibi_enabled,'default_voice_id',s.vibi_default_voice_id,'default_model_id',s.vibi_default_model_id,'configured',v.decrypted_secret is not null,'secret',v.decrypted_secret),
 'mysandbox_suno',jsonb_build_object('enabled',s.mysandbox_suno_enabled,'default_model',s.mysandbox_suno_default_model,'configured',m.decrypted_secret is not null,'secret',m.decrypted_secret))
 from public.audio_provider_settings s left join vault.decrypted_secrets v on v.name='flow-studio/vibi/api-key' left join vault.decrypted_secrets m on m.name='flow-studio/mysandbox-suno/api-key' where s.id $$;

create or replace function public.save_audio_provider_secret(_actor uuid,_provider text,_secret text,_enabled boolean,_voice text,_model text,_version bigint) returns jsonb language plpgsql security definer set search_path='' as $$
declare v bigint; sid uuid; nm text; begin
 if public.has_role(_actor,'admin') is not true then raise insufficient_privilege; end if;
 if _provider not in ('vibi','mysandbox_suno') or coalesce(length(trim(_secret)),0)<10 then raise exception 'Invalid request'; end if;
 select version into strict v from public.audio_provider_settings where id for update; if v is distinct from _version then return jsonb_build_object('ok',false,'code','stale'); end if;
 nm:=case _provider when 'vibi' then 'flow-studio/vibi/api-key' else 'flow-studio/mysandbox-suno/api-key' end; select id into sid from vault.secrets where name=nm;
 if sid is null then perform vault.create_secret(trim(_secret),nm,_provider||' API key',null); else perform vault.update_secret(sid,trim(_secret),nm,_provider||' API key',null); end if;
 if _provider='vibi' then update public.audio_provider_settings set vibi_enabled=_enabled,vibi_default_voice_id=coalesce(_voice,''),vibi_default_model_id=coalesce(_model,'eleven_v3'),version=version+1,updated_at=now() where id; else update public.audio_provider_settings set mysandbox_suno_enabled=_enabled,mysandbox_suno_default_model=coalesce(_model,'v6-mini'),version=version+1,updated_at=now() where id; end if;
 return jsonb_build_object('ok',true); end $$;

create or replace function public.update_audio_provider_settings(_actor uuid,_provider text,_enabled boolean,_voice text,_model text,_music_primary text,_fallback boolean,_version bigint) returns jsonb language plpgsql security definer set search_path='' as $$
declare v bigint; begin if public.has_role(_actor,'admin') is not true then raise insufficient_privilege; end if;
 if _music_primary not in ('mysandbox_suno','topapi') then raise exception 'Invalid request'; end if;
 select version into strict v from public.audio_provider_settings where id for update; if v is distinct from _version then return jsonb_build_object('ok',false,'code','stale'); end if;
 update public.audio_provider_settings set vibi_enabled=case when _provider='vibi' then _enabled else vibi_enabled end,vibi_default_voice_id=case when _provider='vibi' then coalesce(_voice,'') else vibi_default_voice_id end,vibi_default_model_id=case when _provider='vibi' then coalesce(_model,'eleven_v3') else vibi_default_model_id end,mysandbox_suno_enabled=case when _provider='mysandbox_suno' then _enabled else mysandbox_suno_enabled end,mysandbox_suno_default_model=case when _provider='mysandbox_suno' then coalesce(_model,'v6-mini') else mysandbox_suno_default_model end,music_primary=_music_primary,music_fallback_enabled=_fallback,version=version+1,updated_at=now() where id; return jsonb_build_object('ok',true); end $$;

create or replace function public.remove_audio_provider_secret(_actor uuid,_provider text,_version bigint) returns jsonb language plpgsql security definer set search_path='' as $$
declare v bigint; nm text; begin if public.has_role(_actor,'admin') is not true then raise insufficient_privilege; end if; if _provider not in ('vibi','mysandbox_suno') then raise exception 'Invalid request'; end if;
 select version into strict v from public.audio_provider_settings where id for update; if v is distinct from _version then return jsonb_build_object('ok',false,'code','stale'); end if; nm:=case _provider when 'vibi' then 'flow-studio/vibi/api-key' else 'flow-studio/mysandbox-suno/api-key' end; delete from vault.secrets where name=nm;
 if _provider='vibi' then update public.audio_provider_settings set vibi_enabled=false where id; else update public.audio_provider_settings set mysandbox_suno_enabled=false where id; end if; update public.audio_provider_settings set version=version+1,updated_at=now() where id; return jsonb_build_object('ok',true); end $$;
revoke all on function public.get_audio_provider_secret(),public.save_audio_provider_secret(uuid,text,text,boolean,text,text,bigint),public.update_audio_provider_settings(uuid,text,boolean,text,text,text,boolean,bigint),public.remove_audio_provider_secret(uuid,text,bigint) from public,anon,authenticated;
grant execute on function public.get_audio_provider_secret(),public.save_audio_provider_secret(uuid,text,text,boolean,text,text,bigint),public.update_audio_provider_settings(uuid,text,boolean,text,text,text,boolean,bigint),public.remove_audio_provider_secret(uuid,text,bigint) to service_role;
commit; notify pgrst,'reload schema';
