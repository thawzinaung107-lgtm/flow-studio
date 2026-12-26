-- Exercise with a fixture account only, in an isolated test database.
begin;
do $test$
declare
  u uuid; p uuid:=gen_random_uuid(); run uuid:=gen_random_uuid();
  source uuid; replacement uuid; rev timestamptz; result text; cost integer;
begin
  select user_id into strict u from public.user_roles where role='admin' limit 1;
  update public.app_settings set image_generation_enabled=true, commercial_terms_verified=true,
    starter_enabled=true, max_jobs_per_minute=100, max_active_jobs_per_user=20;
  insert into public.wallets(user_id,balance,free_images) values(u,12,0)
    on conflict(user_id) do update set balance=12,free_images=0;
  update public.model_prices set credits=1,active=true where model_key='image.chatgpt.medium';
  insert into public.editor_projects(id,user_id,status,scene_mode,style) values(p,u,'generating','image','educational');
  if has_function_privilege('authenticated','public.reserve_editor_image_failover(uuid,uuid,uuid,timestamptz)','execute')
    then raise exception 'RPC must be service only'; end if;
  foreach cost in array array[1,0] loop
    run:=gen_random_uuid();
    update public.wallets set free_images=1-cost where user_id=u;
    update public.model_prices set active=false where provider='jcsdo';
    source := (public.create_jobs(u,'editor-'||run||'-0',
      '[{"model_key":"image.chatgpt.medium","prompt":"A mountain","aspect_ratio":"9:16"}]')#>>'{job_ids,0}')::uuid;
    if source is null then raise exception 'Primary missing'; end if;
    update public.editor_projects set scene_jobs=jsonb_build_object('slots',jsonb_build_array(source,null),'runId',run)
      where id=p returning updated_at into rev;
    if public.reserve_editor_image_failover(u,p,source,rev)<>'skip' then raise exception 'Job still active'; end if;
    perform public.finalize_job(source,'failed','PROVIDER_OVERLOADED','Provider busy');
    if public.reserve_editor_image_failover(u,p,source,rev)<>'disabled' then raise exception 'Disabled'; end if;
    update public.model_prices set active=true where provider='jcsdo';
    if public.reserve_editor_image_failover(gen_random_uuid(),p,source,rev)<>'stale' then raise exception 'Wrong owner'; end if;
    update public.editor_projects set scene_mode='video' where id=p;
    if public.reserve_editor_image_failover(u,p,source,rev)<>'stale' then raise exception 'Video'; end if;
    update public.editor_projects set scene_mode='image' where id=p;
    update public.jobs set error_code='OTHER_FAILURE' where id=source;
    if public.reserve_editor_image_failover(u,p,source,rev)<>'skip' then raise exception 'Wrong failure'; end if;
    update public.jobs set error_code='PROVIDER_OVERLOADED' where id=source;
    update public.credit_ledger set delta=cost+1 where job_id=source and kind='refund';
    if public.reserve_editor_image_failover(u,p,source,rev)<>'skip' then raise exception 'Invalid refund'; end if;
    update public.credit_ledger set delta=cost where job_id=source and kind='refund';
    if cost=0 then
      update public.wallets set free_images=0 where user_id=u;
      if public.reserve_editor_image_failover(u,p,source,rev)<>'skip' then raise exception 'Free converted to paid'; end if;
      update public.wallets set free_images=1 where user_id=u;
    end if;
    result:=public.reserve_editor_image_failover(u,p,source,rev);
    if result<>'reserved' then raise exception 'Not reserved %',result; end if;
    if public.reserve_editor_image_failover(u,p,source,rev)<>'stale' then raise exception 'Stale worker'; end if;
    select (scene_jobs#>>'{slots,0}')::uuid,updated_at into replacement,rev from public.editor_projects where id=p;
    if not exists(select 1 from public.jobs where id=replacement and kind='image' and provider='jcsdo'
       and prompt='A mountain' and aspect_ratio='9:16' and credits=cost) then raise exception 'Bad snapshot'; end if;
    if (select count(*) from public.jobs where batch_key='editor-jpi-'||source)<>1 then raise exception 'Duplicate'; end if;
    perform public.finalize_job(replacement,'failed','PROVIDER_OVERLOADED','Busy');
    if public.reserve_editor_image_failover(u,p,replacement,rev)<>'skip' then raise exception 'Recursive retry'; end if;
    if (select balance from public.wallets where user_id=u)<>12 then raise exception 'Incorrect ledger balance'; end if;
  end loop;
end $test$;
rollback;
