-- Materialize the locked IDs once per pass before updating any lease.
-- Retain provider, owner, lease and stale-dispatch checks.
CREATE OR REPLACE FUNCTION public.claim_jobs(_worker text, _limit integer, _lease_seconds integer)
 RETURNS SETOF public.jobs
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  return query
  with picked as materialized (
      select id from public.jobs
      where status in ('queued', 'running') and next_run_at <= now()
        and (lease_expires_at is null or lease_expires_at < now())
      order by next_run_at, id limit greatest(1, least(_limit, 50)) for update skip locked
  )
  update public.jobs as j set locked_by = _worker,
      lease_expires_at = now() + make_interval(secs => _lease_seconds), updated_at = now()
    from picked
    where j.id = picked.id
    returning j.*;
end;
$function$;

CREATE OR REPLACE FUNCTION public.claim_own_jobs(_user uuid, _worker text, _limit integer, _lease_seconds integer)
 RETURNS SETOF public.jobs
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if _user is null or _worker is null or length(_worker) = 0 then return; end if;

  -- Own work stuck mid-dispatch may or may not have reached the provider: never resend, hold for review.
  update public.jobs set status = 'needs_review', dispatch_state = 'uncertain',
      error_code = 'dispatch_uncertain',
      error_message = 'The request may or may not have reached the provider. Held for review instead of resending.',
      locked_by = null, lease_expires_at = null, updated_at = now()
    where user_id = _user and provider = 'topapi' and status = 'dispatching' and lease_expires_at < now();

  return query
  with picked as materialized (
      select id from public.jobs
      where user_id = _user and provider = 'topapi'
        and status in ('queued', 'running') and next_run_at <= now()
        and (lease_expires_at is null or lease_expires_at < now())
      order by next_run_at, id limit greatest(1, least(_limit, 3)) for update skip locked
  )
  update public.jobs as j set locked_by = _worker,
      lease_expires_at = now() + make_interval(secs => greatest(60, least(_lease_seconds, 900))), updated_at = now()
    from picked
    where j.id = picked.id
    returning j.*;
end;
$function$;

REVOKE EXECUTE ON FUNCTION public.claim_jobs(text,integer,integer), public.claim_own_jobs(uuid,text,integer,integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_jobs(text,integer,integer), public.claim_own_jobs(uuid,text,integer,integer) TO service_role;
