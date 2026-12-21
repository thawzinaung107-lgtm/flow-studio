-- Isolated, rollback-only queue regression. Requires an idle, starter-enabled database.
do $$
declare
  u uuid := gen_random_uuid();
  v uuid := gen_random_uuid();
  account uuid;
  result jsonb;
  item jsonb := '{"model_key":"image.chatgpt.medium","prompt":"Queue lease test","aspect_ratio":"1:1","expected_total":0}';
begin
  if exists (select from public.jobs where status in ('queued','dispatching','running')) then
    raise exception 'Run this test on an idle database';
  end if;
  begin
    foreach account in array array[u,v] loop
      result := public.create_jobs(account, gen_random_uuid()::text, jsonb_build_array(item,item,item));
      if result->>'ok' is distinct from 'true' or result->>'total' is distinct from '0' then
        raise exception 'Starter fixtures unavailable';
      end if;
    end loop;
    if (select count(*) from public.claim_own_jobs(u,'owner',1,90)) <> 1
       or exists (select from public.jobs where locked_by='owner' and user_id<>u) then
      raise exception 'Owner claim exceeded its limit or scope';
    end if;
    if (select count(*) from public.claim_jobs('scheduled',2,90)) <> 2 then
      raise exception 'Scheduled claim exceeded its limit or skipped available jobs';
    end if;
    if (select count(*) from public.claim_jobs('remaining',5,90)) <> 3 then
      raise exception 'Unexpected remaining job count';
    end if;
    if exists (select from public.claim_own_jobs(v,'second-tab',3,90)) then
      raise exception 'Active leases claimed twice';
    end if;
    raise exception using errcode='FS908', message='Discard queue fixtures';
  exception when sqlstate 'FS908' then null;
  end;
  if exists (select from public.jobs where user_id in (u,v))
     or exists (select from public.wallets where user_id in (u,v)) then
    raise exception 'Queue fixtures were not discarded';
  end if;
end $$;
