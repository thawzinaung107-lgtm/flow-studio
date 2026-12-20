-- Run in a disposable database after the standalone Supabase pricing update.
-- No network or real transfers. Every change, including payment mode, is rolled back.
begin;
do $$
declare
  u uuid := gen_random_uuid(); a uuid := gen_random_uuid();
  p uuid; o uuid; r jsonb; ref text := replace(u::text,'-','');
begin
  set local session_replication_role = replica;
  insert into public.user_roles(user_id, role) values (a, 'admin');
  set local session_replication_role = origin;
  perform public.set_payments_mode(a, 'test');
  select id into strict p from public.plans where active and key='scene-1000'
    and kind='pack' and period_days is null and price_mmk=20000 and price_mmk_confirmed and credits=1000;
  assert (select count(*) from public.plans where active)=1;
  assert not exists (select from public.model_prices where kind='image' and credits<>1);

  assert (select credits=10 from public.model_prices where model_key='video.veo-3.1-lite');
  assert (select count(*) from public.model_prices where model_key in
    ('video.omni-1.2-flash','video.topapi.omni-flash-10s') and credits=30)=2;
  assert not exists (select from public.model_prices where active and model_key in
    ('video.veo-3.1-fast','video.veo-3.1-quality'));

  -- Both step-by-step payment paths use the same pack, but spendable balances stay separate.
  r := public.create_transfer_order(u, 'buyer@example.org', p, 'wavepay');
  o := (r->>'order_id')::uuid;
  assert r->>'mode'='test' and r->>'amount_mmk'='20000';
  assert (public.submit_payment_proof(u,o,ref,u::text||'/sample.png','image/png',100,true))->>'ok'='true';
  assert (public.review_payment_order(o,a,true,''))->>'ok'='true';
  assert (select balance=0 and test_balance=1000 from public.wallets where user_id=u);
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

  -- Each method has its own reference namespace. AYA Pay follows the same approval guard.
  assert (public.create_transfer_order(u,'buyer@example.org',p,'ayapay'))->>'code'='method_unavailable';
  assert (public.save_payment_method(a,'ayapay','Test fixture','09 000 000 001',true))->>'ok'='true';
  r := public.create_transfer_order(u,'buyer@example.org',p,'ayapay');
  o := (r->>'order_id')::uuid;
  assert (select method='ayapay' and mode='live' and amount_mmk=20000 and credits=1000 from public.payment_orders where id=o);
  assert (public.review_payment_order(o,a,true,''))->>'code'='proof_required';
  assert (public.submit_payment_proof(u,o,ref,u::text||'/aya.png','image/png',100,true))->>'code'='synthetic_not_allowed';
  assert (public.submit_payment_proof(u,o,ref,u::text||'/aya.png','image/png',100,false))->>'ok'='true';
  assert (public.review_payment_order(o,a,true,''))->>'ok'='true';
  assert (public.review_payment_order(o,a,true,''))->>'code'='not_pending';
  assert (select balance=2000 and test_balance=1000 from public.wallets where user_id=u);
  r := public.create_transfer_order(u,'buyer@example.org',p,'ayapay');
  assert (public.submit_payment_proof(u,(r->>'order_id')::uuid,ref,u::text||'/duplicate.png','image/png',100,false))->>'code'='duplicate_reference';
end $$;
rollback;
