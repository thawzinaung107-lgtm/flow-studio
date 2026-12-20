-- Run in a disposable database after the standalone Supabase pricing update.
-- No network or real transfers. Every change, including payment mode, is rolled back.
begin;
do $$
declare
  u uuid := gen_random_uuid(); a uuid := gen_random_uuid();
  p uuid; o uuid; j uuid; r jsonb; first_batch jsonb; ref text := replace(u::text,'-','');
  image jsonb := '{"model_key":"image.grok.quality","prompt":"test","aspect_ratio":"1:1"}';
  video jsonb := '{"model_key":"video.topapi.omni-flash-10s","prompt":"test","aspect_ratio":"16:9"}';
  second_model jsonb := '{"model_key":"video.veo-3.1-lite","prompt":"test"}';
  rate integer;
begin
  set local session_replication_role = replica;
  insert into public.user_roles(user_id, role) values (a, 'admin');
  set local session_replication_role = origin;
  perform public.set_payments_mode(a, 'test');
  update public.app_settings set commercial_terms_verified=true, image_generation_enabled=true,
    video_generation_enabled=true, topapi_video_enabled=true, max_batch_size=10,
    max_active_jobs_per_user=20, max_jobs_per_minute=40;
  select id into strict p from public.plans where active and key='scene-1000'
    and kind='pack' and period_days is null and price_mmk=20000 and price_mmk_confirmed and credits=1000;
  assert (select count(*) from public.plans where active)=1;
  assert not exists (select from public.model_prices where kind='image' and credits<>1);
  select credits into strict rate from public.model_prices where model_key=video->>'model_key';

  -- Four outputs with no balance must fail as a unit, without spending any starter quota.
  r := public.create_jobs(u, 'image-0001', jsonb_build_array(image,image,image,image));
  assert r->>'code'='insufficient_credits' and (r->>'needed')::int=1, r::text;
  assert not exists(select from public.jobs where user_id=u);
  first_batch := public.create_jobs(u, 'video-0001', jsonb_build_array(video,second_model));
  assert first_batch->>'total'='0' and jsonb_array_length(first_batch->'job_ids')=2, first_batch::text;
  r := public.create_jobs(u, 'video-0001', jsonb_build_array(video,second_model));
  assert r->>'replayed'='true' and r->'job_ids'=first_batch->'job_ids';
  assert (select free_videos=0 and free_images=3 and balance=0 from public.wallets where user_id=u);
  j := (first_batch->'job_ids'->>0)::uuid;
  update public.jobs set status='needs_review' where id=j;
  assert (public.create_jobs(u, 'video-0002', jsonb_build_array(video)))->>'code'='insufficient_credits';
  assert public.finalize_job(j,'failed')='ok';
  assert public.finalize_job(j,'failed')='already_final';
  assert public.cancel_job(u,(first_batch->'job_ids'->>1)::uuid)='ok';
  assert (select free_videos=2 and free_images=3 and balance=0 from public.wallets where user_id=u);

  -- Both step-by-step payment paths use the same pack, but spendable balances stay separate.
  r := public.create_transfer_order(u, 'buyer@example.org', p, 'wavepay');
  o := (r->>'order_id')::uuid;
  assert r->>'mode'='test' and r->>'amount_mmk'='20000';
  assert (public.submit_payment_proof(u,o,ref,u::text||'/sample.png','image/png',100,true))->>'ok'='true';
  assert (public.review_payment_order(o,a,true,''))->>'ok'='true';
  assert (select balance=0 and test_balance=1000 and free_videos=2 from public.wallets where user_id=u);
  assert (public.save_payment_method(a,'kbzpay','Test fixture','09 000 000 000',true))->>'ok'='true';
  assert (public.set_payments_mode(a,'live'))->>'ok'='true';
  r := public.create_transfer_order(u, 'buyer@example.org', p, 'kbzpay');
  o := (r->>'order_id')::uuid;
  assert r->>'mode'='live' and r->>'amount_mmk'='20000';
  assert (public.review_payment_order(o,a,true,''))->>'code'='proof_required';
  assert (public.submit_payment_proof(u,o,ref,u::text||'/live.png','image/png',100,false))->>'ok'='true';
  assert (public.review_payment_order(o,a,true,''))->>'ok'='true';
  assert (public.review_payment_order(o,a,true,''))->>'code'='not_pending';
  assert (select balance=1000 and test_balance=1000 from public.wallets where user_id=u);
  assert not exists (select from public.subscriptions where user_id=u);

  r := public.create_jobs(u,'mixed-0001',jsonb_build_array(image,image,image,image,video,second_model,video));
  assert (r->>'total')::int=1+rate, r::text;
  assert (select free_images=0 and free_videos=0 and balance=999-rate from public.wallets where user_id=u);
  assert (select count(*) from public.jobs where user_id=u and status='queued' and credits=0)=5;
  assert (public.create_jobs(u,'stale-0001',jsonb_build_array(image||'{"expected_total":0}')))->>'code'='quote_changed';
  assert not exists(select from public.jobs where user_id=u and batch_key='stale-0001');
  assert public.finalize_job((r->'job_ids'->>0)::uuid,'succeeded')='ok';
  assert public.finalize_job((r->'job_ids'->>3)::uuid,'failed')='ok';
  assert public.cancel_job(u,(r->'job_ids'->>6)::uuid)='ok';
  assert (select free_images=0 and free_videos=0 and balance=1000 from public.wallets where user_id=u);
  assert (select sum(delta) from public.credit_ledger where user_id=u and mode='live')=1000;
end $$;
rollback;
