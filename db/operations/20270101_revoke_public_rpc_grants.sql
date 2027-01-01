-- Align live ACLs with the Editor operations: SECURITY DEFINER helpers are
-- service-role only. Idempotent and safe to re-run after a deploy or restore.
begin;
set local lock_timeout = '4s';

do $$
begin
  if to_regprocedure('public.reserve_editor_image_failover(uuid,uuid,uuid,timestamptz)') is not null then
    execute 'revoke all on function public.reserve_editor_image_failover(uuid,uuid,uuid,timestamptz) from public,anon,authenticated';
    execute 'grant execute on function public.reserve_editor_image_failover(uuid,uuid,uuid,timestamptz) to service_role';
  end if;
  -- Event trigger function installed by Supabase hardening; still SECURITY DEFINER.
  if to_regprocedure('public.rls_auto_enable()') is not null then
    execute 'revoke all on function public.rls_auto_enable() from public,anon,authenticated';
    execute 'grant execute on function public.rls_auto_enable() to service_role';
  end if;
end $$;

notify pgrst,'reload schema';
commit;
