-- A person's own open, signed-in app may move their own TopAPI jobs forward. Same atomic claim and
-- lease as claim_jobs, limited to one owner and to TopAPI, so it cannot hand out anyone else's work
-- or any Flow2API job, and it can never collide with the background worker or a second tab.
create or replace function public.claim_own_jobs(_user uuid, _worker text, _limit integer, _lease_seconds integer)
returns setof public.jobs language plpgsql security definer set search_path = public as $$
begin
  if _user is null or _worker is null or length(_worker) = 0 then return; end if;

  -- Own work stuck mid-dispatch may or may not have reached the provider: never resend, hold for review.
  update public.jobs set status = 'needs_review', dispatch_state = 'uncertain',
      error_code = 'dispatch_uncertain',
      error_message = 'The request may or may not have reached the provider. Held for review instead of resending.',
      locked_by = null, lease_expires_at = null, updated_at = now()
    where user_id = _user and provider = 'topapi' and status = 'dispatching' and lease_expires_at < now();

  return query
  update public.jobs set locked_by = _worker,
      lease_expires_at = now() + make_interval(secs => greatest(60, least(_lease_seconds, 900))), updated_at = now()
    where id in (
      select id from public.jobs
      where user_id = _user and provider = 'topapi'
        and status in ('queued', 'running') and next_run_at <= now()
        and (lease_expires_at is null or lease_expires_at < now())
      order by next_run_at for update skip locked limit greatest(1, least(_limit, 3)))
    returning *;
end $$;

revoke execute on function public.claim_own_jobs(uuid, text, integer, integer) from public, anon, authenticated;
grant execute on function public.claim_own_jobs(uuid, text, integer, integer) to service_role;

create index if not exists jobs_owner_topapi_active_idx on public.jobs (user_id, next_run_at)
  where provider = 'topapi' and status in ('queued', 'dispatching', 'running');
