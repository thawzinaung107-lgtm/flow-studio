-- Credit ledger, own-job claims, dashboard TopAPI key, KBZPay/WavePay orders, live-payment guard, TopAPI video, image inputs, output counts and sandbox selection checks.
-- Runs entirely inside one transaction and always ends by raising, so nothing is kept.
-- Success ends with: FLOW_DB_TESTS_PASSED (rolled back)
do $$
declare
  u uuid := gen_random_uuid(); admin_a uuid := gen_random_uuid(); admin_b uuid := gen_random_uuid();
  managed_u uuid := gen_random_uuid(); managed_v uuid := gen_random_uuid(); rate_u uuid := gen_random_uuid();
  tp integer; bal0 integer; j3 uuid; pack_credits integer; sub_credits integer; base_credits integer;
  i1 uuid; i2 uuid; i3 uuid; paths text[]; price integer; k integer;
  r jsonb; r2 jsonb; j1 uuid; j2 uuid; o uuid; plan uuid; sub_plan uuid; t text; n integer; sb1 uuid; sb2 uuid; got record;
begin
  set local session_replication_role = replica; -- lets the test use made-up operator ids
  insert into public.user_roles (user_id, role) values (admin_a, 'admin'), (admin_b, 'admin');
  -- A known starting point whatever the operator has switched on; undone with everything else.
  update public.app_settings set commercial_terms_verified = false, image_generation_enabled = false, video_generation_enabled = false,
    topapi_video_enabled = false, starter_enabled = false, payments_mode = 'test', max_jobs_per_minute = 10, max_active_jobs_per_user = 4, max_batch_size = 10;
  -- Keep the suite independent of the currently enabled commercial catalog.
  update public.plans set active = true where key in ('pack-spark', 'creator-30');
  select id, credits into plan, base_credits from public.plans where key = 'pack-spark';
  select id, credits into sub_plan, sub_credits from public.plans where key = 'creator-30';

  -- User management, redemption and suspension controls.
  insert into auth.users (id, email, aud, role, created_at, updated_at)
    values (u, 'user-management-test@example.invalid', 'authenticated', 'authenticated', now(), now()),
           (managed_u, 'managed-user@example.invalid', 'authenticated', 'authenticated', now(), now()),
           (managed_v, 'managed-user-2@example.invalid', 'authenticated', 'authenticated', now(), now()),
           (rate_u, 'rate-limit-user@example.invalid', 'authenticated', 'authenticated', now(), now());
  insert into auth.users (id, email, aud, role, created_at, updated_at)
    values (admin_a, 'admin-a-test@example.invalid', 'authenticated', 'authenticated', now(), now()),
           (admin_b, 'admin-b-test@example.invalid', 'authenticated', 'authenticated', now(), now());
  insert into public.wallets(user_id) values(u), (managed_u), (managed_v), (rate_u) on conflict do nothing;
  assert (public.admin_set_user_status(admin_a, managed_u, 'suspend', 'test suspension'))->>'ok' = 'true', 'suspend user';
  assert (public.create_jobs(managed_u, 'suspend-test-01', '[{"model_key":"image.grok.medium","prompt":"x","aspect_ratio":"1:1"}]'))->>'code' = 'suspended', 'suspended job submission';
  assert (public.redeem_code(managed_u, 'NOT-A-CODE', '127.0.0.1'))->>'code' = 'suspended', 'suspended redemption';
  assert (public.admin_set_user_status(admin_a, managed_u, 'unsuspend', 'test restoration'))->>'ok' = 'true', 'unsuspend user';
  assert (public.admin_set_user_status(admin_a, admin_a, 'suspend', 'self'))->>'code' = 'self_protection', 'self suspension protection';
  assert (public.admin_set_user_role(admin_a, admin_a, 'user'))->>'code' = 'self_protection', 'self role protection';
  assert (public.admin_set_user_status(admin_a, admin_b, 'suspend', 'operator'))->>'code' = 'operator_protected', 'operator suspension protection';
  assert (public.admin_adjust_credits(admin_a, managed_u, 10, 'manual grant'))->>'balance' = '10', 'credit adjustment';
  assert (public.admin_adjust_credits(admin_a, managed_u, -11, 'too much'))->>'code' = 'negative_balance', 'negative adjustment guard';
  assert (public.admin_set_user_limits(admin_a, managed_u, 2, 20))->>'ok' = 'true', 'user limits';
  assert (select max_concurrent_jobs = 2 and max_jobs_per_minute = 20 from public.user_profiles where user_id = managed_u), 'limits persisted';
  assert (public.admin_set_free_outputs(admin_a, managed_u, 1, 2, 'starter allowance'))->>'ok' = 'true', 'free output controls';
  assert (select free_images = 1 and free_videos = 2 from public.wallets where user_id = managed_u), 'free outputs persisted';
  assert (public.admin_list_users(admin_a, 'managed-user@example.invalid', 'all', 'created_at', 1, 25))->>'ok' = 'true', 'user list';
  assert (public.admin_user_detail(admin_a, managed_u))->>'ok' = 'true', 'user detail';
  assert (public.admin_update_chat_purchase_settings(admin_a, true, 'https://t.me/test', 'https://m.me/test'))->>'ok' = 'true', 'chat purchase settings';
  assert (select chat_purchase_enabled and telegram_purchase_url = 'https://t.me/test' and messenger_purchase_url = 'https://m.me/test' from public.app_settings), 'chat purchase settings persisted';

  r := public.admin_create_redeem_codes(admin_a, 125, 1, 1, null, 'test', 'atomic redemption');
  t := r->'codes'->0->>'code';
  assert t like 'SF-%', 'generated redeem code';
  assert (public.redeem_code(managed_u, t, '127.0.0.1'))->>'ok' = 'true', 'redeem code';
  assert (public.redeem_code(managed_u, t, '127.0.0.1'))->>'code' = 'already_redeemed', 'duplicate redemption';
  assert (select balance from public.wallets where user_id=managed_u) = 135, 'redeem balance';
  assert (select count(*) from public.credit_ledger where user_id=managed_u and kind='redeem') = 1, 'one redeem ledger row';
  assert (select sum(delta) from public.credit_ledger where user_id=managed_u and mode='live') = (select balance from public.wallets where user_id=managed_u), 'redeem ledger matches wallet';

  r := public.admin_create_redeem_codes(admin_a, 25, 1, 1, now() - interval '1 minute', 'test', 'expired');
  t := r->'codes'->0->>'code';
  assert (public.redeem_code(managed_v, t, '127.0.0.2'))->>'code' = 'expired', 'expired code';
  r := public.admin_create_redeem_codes(admin_a, 25, 1, 1, null, 'test', 'revoked');
  t := r->'codes'->0->>'code';
  assert (public.admin_revoke_redeem_code(admin_a, t))->>'ok' = 'true', 'revoke code';
  assert (public.redeem_code(managed_v, t, '127.0.0.2'))->>'code' = 'revoked', 'revoked code';
  r := public.admin_create_redeem_codes(admin_a, 25, 1, 1, null, 'test', 'used up');
  t := r->'codes'->0->>'code';
  assert (public.redeem_code(managed_v, t, '127.0.0.2'))->>'ok' = 'true', 'single-use code';
  assert (public.redeem_code(u, t, '127.0.0.3'))->>'code' = 'used_up', 'used-up code';
  for k in 1..5 loop assert (public.redeem_code(rate_u, 'INVALID-' || k, '127.0.0.4'))->>'code' = 'invalid', 'invalid attempt'; end loop;
  assert (public.redeem_code(rate_u, 'INVALID-6', '127.0.0.4'))->>'code' = 'rate_limited', 'rate limiting';

  -- A changed allowance must not let a failed free job exceed the admin-set cap.
  update public.app_settings set commercial_terms_verified = true, image_generation_enabled = true, starter_enabled = true;
  assert (public.admin_set_free_outputs(admin_a, rate_u, 1, 0, 'free rollback'))->>'ok' = 'true', 'free rollback setup';
  r := public.create_jobs(rate_u, 'free-rollback-01', '[{"model_key":"image.grok.medium","prompt":"free","aspect_ratio":"1:1"}]');
  assert r->>'ok' = 'true' and (r->>'total')::int = 0, 'free job reservation';
  j3 := (r->'job_ids'->>0)::uuid;
  assert (select free_images = 0 from public.wallets where user_id = rate_u), 'free allowance reserved';
  assert (public.admin_set_free_outputs(admin_a, rate_u, 3, 0, 'admin changed allowance'))->>'ok' = 'true', 'allowance change';
  assert public.finalize_job(j3, 'failed') = 'ok', 'free job refund';
  assert (select free_images = 3 from public.wallets where user_id = rate_u), 'free refund respects changed cap';
  assert (select sum(delta) from public.credit_ledger where user_id = rate_u and mode = 'live') = (select balance from public.wallets where user_id = rate_u), 'free rollback ledger';
  update public.app_settings set starter_enabled = false, commercial_terms_verified = false;

  -- Generation off: nothing is queued or reserved.
  r := public.create_jobs(u, 'batch-key-0001', '[{"model_key":"image.grok.medium","prompt":"x","aspect_ratio":"1:1"}]');
  assert r->>'code' = 'generation_disabled', 'expected generation_disabled, got ' || r::text;
  update public.app_settings set commercial_terms_verified = true, image_generation_enabled = true, video_generation_enabled = true;

  -- No credits yet.
  r := public.create_jobs(u, 'batch-key-0001', '[{"model_key":"image.grok.medium","prompt":"x","aspect_ratio":"1:1"}]');
  assert r->>'code' = 'insufficient_credits', 'expected insufficient_credits, got ' || r::text;

  -- From here on triggers run again, so the live-payment guard is exercised.
  set local session_replication_role = origin;

  -- App users can't write orders, wallets, credits or roles, or read recipient accounts.
  assert not has_table_privilege('authenticated', 'public.payment_methods', 'select'), 'recipients are server-only';
  assert not has_table_privilege('authenticated', 'public.payment_orders', 'insert,update,delete'), 'no client order writes';
  assert not has_table_privilege('authenticated', 'public.wallets', 'insert,update,delete'), 'no client wallet writes';
  assert not has_table_privilege('authenticated', 'public.credit_ledger', 'insert,update,delete'), 'no client ledger writes';
  assert not has_table_privilege('authenticated', 'public.plans', 'insert,update,delete'), 'no client price writes';
  assert not has_function_privilege('authenticated', 'public.review_payment_order(uuid,uuid,boolean,text)', 'execute'), 'no client review';
  assert not has_function_privilege('authenticated', 'public.submit_payment_proof(uuid,uuid,text,text,text,integer,boolean)', 'execute'), 'no client proof rpc';
  assert not has_function_privilege('authenticated', 'public.set_payments_mode(uuid,text)', 'execute'), 'no client mode switch';

  -- Test mode is the default. The retired USD path can no longer create anything.
  assert (select payments_mode from public.app_settings) = 'test', 'test mode by default';
  assert (public.create_payment_order(u, 'u@test', plan, 'ref'))->>'code' = 'retired', 'old order path retired';
  assert (public.create_transfer_order(u, 'u@test', plan, 'cash'))->>'code' = 'unknown_method', 'only KBZPay and WavePay';

  -- A test order: server price in whole MMK, proof required, sample proof only, test credits only.
  update public.app_settings set payments_mode = 'test';
  update public.plans set price_mmk_confirmed = false where key in ('pack-spark', 'creator-30');
  r := public.create_transfer_order(u, 'u@test', plan, 'kbzpay');
  o := (r->>'order_id')::uuid;
  assert r->>'mode' = 'test' and (r->>'amount_mmk')::int = (select price_mmk from public.plans where id = plan), 'server quotes the amount';
  assert (public.review_payment_order(o, admin_a, true, ''))->>'code' = 'proof_required', 'no approval without proof';
  assert (public.submit_payment_proof(u, o, 'TEST-0001-AA', admin_a::text || '/x.png', 'image/png', 100, true))->>'code' = 'bad_proof', 'proof must sit in the buyer''s own folder';
  assert (public.submit_payment_proof(u, o, 'TEST-0001-AA', u::text || '/x.gif', 'image/gif', 100, true))->>'code' = 'bad_proof', 'only JPEG, PNG, WebP';
  assert (public.submit_payment_proof(u, o, 'TEST-0001-AA', u::text || '/x.png', 'image/png', 5242881, true))->>'code' = 'bad_proof', '5 MB limit';
  assert (public.submit_payment_proof(u, o, 'a-1', u::text || '/x.png', 'image/png', 100, true))->>'code' = 'bad_reference', 'short reference';
  assert (public.submit_payment_proof(u, o, 'TEST-0001-AA', u::text || '/x.png', 'image/png', 100, false))->>'code' = 'test_requires_synthetic', 'test orders take sample proof only';
  assert (public.submit_payment_proof(admin_a, o, 'TEST-0001-AA', admin_a::text || '/x.png', 'image/png', 100, true))->>'code' = 'not_found', 'only the buyer adds proof';
  assert (public.submit_payment_proof(u, o, 'TEST-0001-AA', u::text || '/x.png', 'image/png', 100, true))->>'ok' = 'true', 'proof accepted';
  assert (public.review_payment_order(o, u, true, ''))->>'code' = 'forbidden', 'non-admin must be refused';
  assert (public.review_payment_order(o, admin_a, false, '  '))->>'code' = 'note_required', 'a rejection needs a reason';
  assert (public.review_payment_order(o, admin_a, true, 'ok'))->>'ok' = 'true', 'approve failed';
  assert (public.review_payment_order(o, admin_b, true, 'again'))->>'code' = 'not_pending', 'second approval must be refused';
  assert (select balance = 0 and test_balance = 200 from public.wallets where user_id = u), 'a test order adds test credits only';
  assert (select count(*) from public.credit_ledger where order_id = o and kind = 'grant' and mode = 'test') = 1, 'one test grant row';
  assert (public.create_jobs(u, 'batch-key-0001', '[{"model_key":"image.grok.medium","prompt":"x","aspect_ratio":"1:1"}]'))->>'code' = 'insufficient_credits', 'test credits cannot be spent';

  -- The same transaction ID can't be used twice for one method, however it is typed.
  r := public.create_transfer_order(u, 'u@test', plan, 'kbzpay');
  assert (public.submit_payment_proof(u, (r->>'order_id')::uuid, 'test 0001 aa', u::text || '/y.png', 'image/png', 100, true))->>'code' = 'duplicate_reference', 'duplicate reference';
  assert (public.submit_payment_proof(u, (r->>'order_id')::uuid, 'TEST-0002-AA', u::text || '/y.png', 'image/png', 100, true))->>'ok' = 'true', 'fresh reference';
  assert (public.review_payment_order((r->>'order_id')::uuid, admin_a, false, 'not found in statement'))->>'ok' = 'true', 'reject with reason';
  assert (select review_note from public.payment_orders where id = (r->>'order_id')::uuid) = 'not found in statement', 'reason kept for the buyer';
  assert (select test_balance from public.wallets where user_id = u) = 200, 'a rejected order grants nothing';
  r := public.create_transfer_order(u, 'u@test', plan, 'wavepay');
  o := (r->>'order_id')::uuid; -- left pending in test mode on purpose, see below
  assert (public.submit_payment_proof(u, o, 'TEST-0001-AA', u::text || '/z.png', 'image/png', 100, true))->>'ok' = 'true', 'same ID on the other method is a different transfer';

  -- Nobody approves their own order.
  r := public.create_transfer_order(admin_a, 'a@test', plan, 'kbzpay');
  perform public.submit_payment_proof(admin_a, (r->>'order_id')::uuid, 'TEST-0003-AA', admin_a::text || '/x.png', 'image/png', 100, true);
  assert (public.review_payment_order((r->>'order_id')::uuid, admin_a, true, ''))->>'code' = 'self_review', 'self approval must be refused';

  -- Live payments can't be switched on without a recipient and confirmed prices.
  update public.payment_methods set enabled = false;
  assert (public.set_payments_mode(u, 'live'))->>'code' = 'forbidden', 'only an operator switches modes';
  r := public.set_payments_mode(admin_a, 'live');
  assert r->>'code' = 'not_ready' and r->'blockers' ? 'no_method' and r->'blockers' ? 'unconfirmed_price', 'guard lists what is missing: ' || r::text;
  begin
    update public.app_settings set payments_mode = 'live';
    assert false, 'a direct switch to live must be blocked too';
  exception when sqlstate 'FS001' then null; end;
  assert (public.save_payment_method(admin_a, 'kbzpay', 'Example Name', '', true))->>'code' = 'incomplete', 'no method without a number';
  assert (public.save_payment_method(admin_a, 'kbzpay', 'Example Name', 'call me', false))->>'code' = 'bad_number', 'number format';
  assert (public.save_payment_method(u, 'kbzpay', 'Example Name', '09 000 000 000', true))->>'code' = 'forbidden', 'operators only';
  assert (public.save_payment_method(admin_a, 'kbzpay', 'Example Name', '09 000 000 000', true))->>'ok' = 'true', 'method saved';
  assert (public.set_payments_mode(admin_a, 'live'))->'blockers' = '["unconfirmed_price"]'::jsonb, 'prices still unconfirmed';
  update public.plans set price_mmk_confirmed = true where active;
  assert (public.set_payments_mode(admin_a, 'live'))->>'ok' = 'true', 'ready: live on';

  -- While live, the things live payments depend on can't be removed.
  assert (public.save_payment_method(admin_a, 'kbzpay', 'Example Name', '09 000 000 000', false))->>'code' = 'live_requires', 'last method stays on';
  begin
    update public.plans set price_mmk = 0 where id = plan;
    assert false, 'a live plan must keep its price';
  exception when sqlstate 'FS001' then null; end;

  -- Live orders: only a configured method, real proof only, real credits, modes never mix.
  assert (public.create_transfer_order(u, 'u@test', plan, 'wavepay'))->>'code' = 'method_unavailable', 'unconfigured method refused';
  assert (public.review_payment_order(o, admin_a, true, ''))->>'ok' = 'true', 'the older test order is still a test order';
  assert (select balance = 0 and test_balance = 400 from public.wallets where user_id = u), 'test order approved after the switch still adds test credits';
  r := public.create_transfer_order(u, 'u@test', plan, 'kbzpay');
  o := (r->>'order_id')::uuid;
  assert r->>'mode' = 'live', 'live order';
  assert (public.submit_payment_proof(u, o, '0100 2345 6789', u::text || '/l.jpg', 'image/jpeg', 100, true))->>'code' = 'synthetic_not_allowed', 'no sample proof on a live order';
  assert (public.submit_payment_proof(u, o, 'TEST-0001-AA', u::text || '/l.jpg', 'image/jpeg', 100, false))->>'ok' = 'true', 'test references never block a live one';
  assert (public.review_payment_order(o, admin_a, true, 'ok'))->>'ok' = 'true', 'live approve';
  assert (select balance = 200 and test_balance = 400 from public.wallets where user_id = u), 'live grant lands once, apart from test credits';
  begin
    insert into public.credit_ledger (user_id, kind, delta, balance_after, order_id) values (u, 'grant', 200, 400, o);
    assert false, 'duplicate grant row must be impossible';
  exception when unique_violation then null; end;
  assert (select count(*) from public.admin_audit_log where target = o::text and action = 'order.approve' and detail->>'mode' = 'live') = 1, 'approval is audited';

  -- Subscription periods stack end to end and never renew by themselves.
  r := public.create_transfer_order(u, 'u@test', sub_plan, 'kbzpay');
  perform public.submit_payment_proof(u, (r->>'order_id')::uuid, 'LIVE-SUB-0001', u::text || '/s1.jpg', 'image/jpeg', 100, false);
  perform public.review_payment_order((r->>'order_id')::uuid, admin_a, true, '');
  r := public.create_transfer_order(u, 'u@test', sub_plan, 'kbzpay');
  perform public.submit_payment_proof(u, (r->>'order_id')::uuid, 'LIVE-SUB-0002', u::text || '/s2.jpg', 'image/jpeg', 100, false);
  perform public.review_payment_order((r->>'order_id')::uuid, admin_b, true, '');
  assert (select count(*) from public.subscriptions where user_id = u and mode = 'live') = 2, 'two periods';
  assert (select max(period_end) - min(period_start) from public.subscriptions where user_id = u and mode = 'live') = interval '60 days', 'periods stack';
  assert (select balance from public.wallets where user_id = u) = 1800, 'balance after two periods';

  -- Reserve: server price, integers, idempotent per user.
  update public.model_prices set active = true where model_key = 'video.veo-3.1-fast';
  r := public.create_jobs(u, 'batch-key-0002', '[{"model_key":"image.grok.medium","prompt":" a ","aspect_ratio":"1:1","credits":0},{"model_key":"video.veo-3.1-fast","prompt":"b"}]');
  assert r->>'ok' = 'true' and (r->>'total')::int = 61, 'reserve failed: ' || r::text;
  assert (r->>'balance')::int = 1739, 'balance after reserve';
  r2 := public.create_jobs(u, 'batch-key-0002', '[{"model_key":"image.grok.quality","prompt":"different","aspect_ratio":"1:1"}]');
  assert r2->>'replayed' = 'true' and r2->'job_ids' = r->'job_ids', 'same key must replay, not charge again';
  assert (select balance from public.wallets where user_id = u) = 1739, 'replay must not charge';
  assert (select count(*) from public.jobs where user_id = u) = 2, 'replay must not add jobs';
  j1 := (r->'job_ids'->>0)::uuid; j2 := (r->'job_ids'->>1)::uuid;
  assert (select prompt from public.jobs where id = j1) = 'a', 'prompt trimmed';

  -- Validation.
  assert (public.create_jobs(u, 'batch-key-0003', '[{"model_key":"image.grok.medium","prompt":"x","aspect_ratio":"21:9"}]'))->>'code' = 'bad_aspect_ratio', 'ratio';
  assert (public.create_jobs(u, 'batch-key-0003', '[{"model_key":"nope","prompt":"x"}]'))->>'code' = 'unknown_model', 'model';
  assert (public.create_jobs(u, 'batch-key-0003', '[{"model_key":"image.grok.medium","prompt":"  ","aspect_ratio":"1:1"}]'))->>'code' = 'bad_prompt', 'prompt';

  -- Concurrency limit (default 4 in progress).
  r := public.create_jobs(u, 'batch-key-0004', '[{"model_key":"image.grok.standard","prompt":"x","aspect_ratio":"1:1"},{"model_key":"image.grok.standard","prompt":"x","aspect_ratio":"1:1"},{"model_key":"image.grok.standard","prompt":"x","aspect_ratio":"1:1"}]');
  assert r->>'code' = 'concurrency_limit', 'expected concurrency_limit, got ' || r::text;
  -- Rate limit.
  update public.app_settings set max_jobs_per_minute = 2, max_active_jobs_per_user = 50;
  assert (public.create_jobs(u, 'batch-key-0005', '[{"model_key":"image.grok.standard","prompt":"x","aspect_ratio":"1:1"}]'))->>'code' = 'rate_limit', 'rate limit';

  -- Settle and refund: exactly once each.
  assert public.finalize_job(j1, 'succeeded', null, null, u::text || '/x.png', 'image/png', 10) = 'ok', 'settle';
  assert public.finalize_job(j1, 'failed') = 'already_final', 'settled job cannot be refunded';
  assert public.finalize_job(j1, 'succeeded') = 'already_final', 'settled job cannot settle twice';
  assert public.cancel_job(admin_a, j2) = 'not_found', 'only the owner can cancel';
  assert public.cancel_job(u, j2) = 'ok', 'owner cancels a queued job';
  assert public.cancel_job(u, j2) = 'not_cancelable', 'cannot cancel twice';
  assert public.finalize_job(j2, 'failed') = 'already_final', 'refund once';
  assert (select balance from public.wallets where user_id = u) = 1799, 'only the canceled job is returned';
  assert (select count(*) from public.credit_ledger where job_id in (j1, j2) and kind in ('settle','refund')) = 2, 'one closing row per job';
  assert (select sum(delta) from public.credit_ledger where user_id = u and mode = 'live') = (select balance from public.wallets where user_id = u), 'ledger equals wallet';
  assert (select sum(delta) from public.credit_ledger where user_id = u and mode = 'test') = (select test_balance from public.wallets where user_id = u), 'test ledger equals test credits';
  assert ((public.admin_stats())->>'ledger_drift')::int = 0, 'no drift in either mode';
  begin
    update public.wallets set balance = -1 where user_id = u;
    assert false, 'negative balance must be impossible';
  exception when check_violation then null; end;

  -- A job stuck mid-dispatch is held, not resent; a started job can't be canceled.
  update public.app_settings set max_jobs_per_minute = 100;
  r := public.create_jobs(u, 'batch-key-0006', '[{"model_key":"video.veo-3.1-fast","prompt":"v1"},{"model_key":"video.veo-3.1-fast","prompt":"v2"},{"model_key":"video.veo-3.1-fast","prompt":"v3"}]');
  j1 := (r->'job_ids'->>0)::uuid;
  update public.jobs set status = 'dispatching', dispatch_state = 'sending', lease_expires_at = now() - interval '1 minute' where id = j1;
  assert public.cancel_job(u, j1) = 'not_cancelable', 'started job cannot be canceled';
  assert public.recover_stale_jobs() = 1, 'stale dispatch recovered';
  assert (select status || '/' || dispatch_state from public.jobs where id = j1) = 'needs_review/uncertain', 'held for review';
  assert (select count(*) from public.claim_jobs('w', 50, 60) where id = j1) = 0, 'held job is never claimed again';

  -- Sandbox selection: healthy + active + model listed + under max; least loaded first.
  insert into public.sandboxes (alias, env_key, status, health, last_ok_at, max_concurrency, models)
    values ('t-one', 'T_ONE', 'active', 'healthy', now(), 2, '["veo-3.1-fast"]') returning id into sb1;
  insert into public.sandboxes (alias, env_key, status, health, last_ok_at, max_concurrency, models)
    values ('t-two', 'T_TWO', 'active', 'healthy', now(), 1, '["veo-3.1-fast"]') returning id into sb2;
  insert into public.sandboxes (alias, env_key, status, health, last_ok_at, max_concurrency, models)
    values ('t-drain', 'T_DRAIN', 'draining', 'healthy', now(), 9, '["veo-3.1-fast"]'),
           ('t-sick', 'T_SICK', 'active', 'unhealthy', now(), 9, '["veo-3.1-fast"]'),
           ('t-stale', 'T_STALE', 'active', 'healthy', now() - interval '1 hour', 9, '["veo-3.1-fast"]'),
           ('t-other', 'T_OTHER', 'active', 'healthy', now(), 9, '["veo-3.1-lite"]');
  select * into got from public.acquire_sandbox((r->'job_ids'->>0)::uuid, 'veo-3.1-fast', 600);
  assert got.sandbox_id in (sb1, sb2), 'first lease';
  n := (select count(*) from public.acquire_sandbox((r->'job_ids'->>0)::uuid, 'veo-3.1-fast', 600));
  assert n = 0, 'a job can hold only one lease, ever';
  perform public.acquire_sandbox((r->'job_ids'->>1)::uuid, 'veo-3.1-fast', 600);
  perform public.acquire_sandbox((r->'job_ids'->>2)::uuid, 'veo-3.1-fast', 600);
  assert (select count(*) from public.sandbox_leases where sandbox_id = sb1 and released_at is null) = 2
     and (select count(*) from public.sandbox_leases where sandbox_id = sb2 and released_at is null) = 1, 'load spread up to each max';
  assert (select count(*) from public.sandbox_leases l join public.sandboxes s on s.id = l.sandbox_id where s.alias in ('t-drain','t-sick','t-stale','t-other')) = 0, 'unfit sandboxes never chosen';
  -- Full: no capacity. Expired leases free capacity again.
  insert into public.jobs (user_id, batch_key, idempotency_key, kind, model_key, model_label, provider, provider_model, prompt, credits)
    values (u, 'batch-key-0007', 'batch-key-0007:000', 'video', 'video.veo-3.1-fast', 'x', 'flow2api', 'veo-3.1-fast', 'v4', 60) returning id into j2;
  assert (select count(*) from public.acquire_sandbox(j2, 'veo-3.1-fast', 600)) = 0, 'no capacity when full';
  update public.sandbox_leases set expires_at = now() - interval '1 second' where sandbox_id = sb2;
  select * into got from public.acquire_sandbox(j2, 'veo-3.1-fast', 600);
  assert got.sandbox_id = sb2, 'expired lease frees its slot';

  -- TopAPI video: its own switch (off by default), its own price, inputs fixed at submit, no Flow sandbox.
  assert not (select topapi_video_enabled from public.app_settings), 'TopAPI video is off by default';
  select credits into tp from public.model_prices where model_key = 'video.topapi.omni-flash-10s' and provider = 'topapi' and kind = 'video';
  assert tp > 0, 'TopAPI video has its own price';
  select balance into bal0 from public.wallets where user_id = u;
  r := public.create_jobs(u, 'batch-key-0010', '[{"model_key":"video.topapi.omni-flash-10s","prompt":"t","aspect_ratio":"16:9"}]');
  assert r->>'code' = 'generation_disabled', 'TopAPI video needs its own switch even with video on: ' || r::text;
  assert (select balance from public.wallets where user_id = u) = bal0, 'nothing reserved while it is off';
  -- With its switch on it needs neither the image switch nor any sandbox.
  update public.app_settings set topapi_video_enabled = true, image_generation_enabled = false;
  update public.sandboxes set status = 'offline';
  assert (select count(*) from public.sandboxes where status = 'active') = 0, 'no Flow sandbox is available';
  assert (public.create_jobs(u, 'batch-key-0010', '[{"model_key":"image.grok.medium","prompt":"x","aspect_ratio":"1:1"}]'))->>'code' = 'generation_disabled', 'images stay off';
  assert (public.create_jobs(u, 'batch-key-0010', '[{"model_key":"video.topapi.omni-flash-10s","prompt":"t","aspect_ratio":"1:1"}]'))->>'code' = 'bad_aspect_ratio', 'no square clips';
  assert (public.create_jobs(u, 'batch-key-0010', '[{"model_key":"video.topapi.omni-flash-10s","prompt":"t"}]'))->>'code' = 'bad_aspect_ratio', 'shape required';
  assert (public.create_jobs(u, 'batch-key-0010', '[{"model_key":"video.topapi.omni-flash-10s","prompt":"t","aspect_ratio":"16:9","voice":"nova"}]'))->>'code' = 'bad_voice', 'listed voices only';
  assert (public.create_jobs(u, 'batch-key-0010', jsonb_build_array(jsonb_build_object('model_key', 'video.topapi.omni-flash-10s', 'prompt', 't', 'aspect_ratio', '16:9', 'voice_description', repeat('x', 601)))))->>'code' = 'bad_voice', 'voice description limit';
  assert (select balance from public.wallets where user_id = u) = bal0, 'refused requests reserve nothing';
  -- One batch, both providers: each job keeps its own provider, price and inputs.
  r := public.create_jobs(u, 'batch-key-0011', '[{"model_key":"video.topapi.omni-flash-10s","prompt":"t1","aspect_ratio":"9:16","voice":"aria","voice_description":" calm ","credits":1,"provider":"flow2api"},{"model_key":"video.omni-1.2-flash","prompt":"f1","aspect_ratio":"16:9","voice":"aria"}]');
  assert r->>'ok' = 'true' and (r->>'total')::int = tp + 30, 'mixed batch: ' || r::text;
  j1 := (r->'job_ids'->>0)::uuid; j2 := (r->'job_ids'->>1)::uuid;
  assert (select provider || '/' || provider_service || '/' || provider_model || '/' || aspect_ratio || '/' || credits from public.jobs where id = j1)
    = 'topapi/veo/omniFlash/9:16/' || tp, 'TopAPI clip keeps its provider, model, shape and server price';
  assert (select provider_inputs from public.jobs where id = j1) = '{"duration":10,"video_image_mode":"text","voice":"aria","voice_description":"calm"}'::jsonb, 'inputs stored once';
  assert (select provider = 'flow2api' and aspect_ratio is null and provider_inputs = '{}'::jsonb and credits = 30 from public.jobs where id = j2), 'Flow2API clip takes no TopAPI inputs or price';
  assert (select count(*) from public.credit_ledger where job_id in (j1, j2) and kind = 'reserve') = 2, 'one reserve per job';
  assert (select -delta from public.credit_ledger where job_id = j1 and kind = 'reserve') = tp, 'TopAPI clip billed at its own price';
  -- The price is its own and editable; an already-queued job keeps what it was quoted.
  update public.model_prices set credits = tp + 25 where model_key = 'video.topapi.omni-flash-10s';
  r2 := public.create_jobs(u, 'batch-key-0012', '[{"model_key":"video.topapi.omni-flash-10s","prompt":"t2","aspect_ratio":"16:9"}]');
  assert (r2->>'total')::int = tp + 25, 'new price applies to new jobs';
  j3 := (r2->'job_ids'->>0)::uuid;
  assert (select credits from public.jobs where id = j1) = tp, 'queued job keeps its quote';
  assert (select provider_inputs from public.jobs where id = j3) = '{"duration":10,"video_image_mode":"text"}'::jsonb, 'no voice unless chosen';
  -- Provider, model, inputs and price can't be changed after submit, so there is no path to another provider.
  begin
    update public.jobs set provider = 'flow2api', provider_model = 'omni-1.2-flash', provider_service = null, aspect_ratio = null, provider_inputs = '{}' where id = j1;
    assert false, 'a job must not move to another provider';
  exception when sqlstate 'FS002' then null; end;
  begin
    update public.jobs set provider_inputs = '{"duration":10,"video_image_mode":"text","voice":"helio"}' where id = j1;
    assert false, 'inputs are fixed';
  exception when sqlstate 'FS002' then null; end;
  begin
    update public.jobs set credits = 1 where id = j1;
    assert false, 'price is fixed';
  exception when sqlstate 'FS002' then null; end;
  begin
    insert into public.jobs (user_id, batch_key, idempotency_key, kind, model_key, model_label, provider, provider_service, provider_model, prompt, aspect_ratio, credits, provider_inputs)
      values (u, 'batch-key-0013', 'batch-key-0013:000', 'video', 'video.topapi.omni-flash-10s', 'x', 'topapi', 'veo', 'omniFlash', 'sq', '1:1', 70, '{"duration":10,"video_image_mode":"text"}');
    assert false, 'a square TopAPI clip cannot be stored';
  exception when check_violation then null; end;
  begin
    insert into public.jobs (user_id, batch_key, idempotency_key, kind, model_key, model_label, provider, provider_service, provider_quality, prompt, aspect_ratio, credits)
      values (u, 'batch-key-0013', 'batch-key-0013:001', 'image', 'image.grok.medium', 'x', 'flow2api', 'grok', 'medium', 'img', '1:1', 6);
    assert false, 'images can never go to Flow2API';
  exception when check_violation then null; end;
  -- The worker gets the stored provider and inputs with the job; no sandbox lease is ever made for it.
  assert (select provider || '/' || (provider_inputs->>'voice') from public.claim_jobs('w2', 50, 60) where id = j1) = 'topapi/aria', 'claim carries provider and inputs';
  update public.jobs set status = 'running', dispatch_state = 'confirmed', provider_job_id = 'vid-1' where id = j1;
  assert public.cancel_job(u, j1) = 'not_cancelable', 'a started TopAPI clip cannot be canceled';
  assert (select count(*) from public.sandbox_leases where job_id in (j1, j3)) = 0, 'TopAPI clips never hold a sandbox';
  -- Cancel and failure each return exactly that job's own price, once.
  assert public.cancel_job(u, j3) = 'ok', 'queued TopAPI clip cancels';
  assert public.cancel_job(u, j3) = 'not_cancelable', 'cancel once';
  assert public.finalize_job(j1, 'failed', 'policy', 'blocked') = 'ok', 'provider failure refunds';
  assert public.finalize_job(j1, 'failed') = 'already_final' and public.finalize_job(j1, 'succeeded') = 'already_final', 'closed once';
  assert (select sum(delta) from public.credit_ledger where job_id = j1) = 0 and (select sum(delta) from public.credit_ledger where job_id = j3) = 0, 'each clip gets back exactly what it reserved';
  assert (select balance from public.wallets where user_id = u) = bal0 - 30, 'only the Flow2API clip is still reserved';
  assert public.cancel_job(u, j2) = 'ok', 'Flow2API clip cancels on its own';
  assert (select balance from public.wallets where user_id = u) = bal0, 'no cross-billing between providers';
  assert ((public.admin_stats())->>'ledger_drift')::int = 0, 'no drift after TopAPI video';
  update public.app_settings set image_generation_enabled = true;


  -- Image-to-video and output counts: private image ids only, exact counts, owner-only, TopAPI video only.
  update public.app_settings set max_jobs_per_minute = 600, max_active_jobs_per_user = 100;
  update public.wallets set balance = balance + 5000 where user_id = u; -- test funds only; rolled back
  select balance into bal0 from public.wallets where user_id = u;
  select credits into price from public.model_prices where model_key = 'video.topapi.omni-flash-10s';
  assert not has_table_privilege('authenticated', 'public.video_inputs', 'insert,update,delete'), 'no client writes to image inputs';
  assert not has_column_privilege('authenticated', 'public.video_inputs', 'path', 'select'), 'file locations stay on the server';
  assert not has_function_privilege('authenticated', 'public.register_video_input(uuid, text, text, integer)', 'execute')
    and not has_function_privilege('authenticated', 'public.delete_video_input(uuid, uuid)', 'execute')
    and not has_function_privilege('anon', 'public.purge_video_inputs(integer)', 'execute'), 'input functions are server-only';
  i1 := (public.register_video_input(u, u::text || '/a.png', 'image/png', 1000)->>'id')::uuid;
  i2 := (public.register_video_input(u, u::text || '/b.webp', 'image/webp', 2000)->>'id')::uuid;
  i3 := (public.register_video_input(admin_a, admin_a::text || '/c.jpg', 'image/jpeg', 3000)->>'id')::uuid;
  assert i1 is not null and i2 is not null and i3 is not null, 'inputs registered';
  begin
    insert into public.video_inputs (user_id, path, mime, bytes) values (u, admin_a::text || '/x.png', 'image/png', 10);
    assert false, 'an input must live in its owner''s folder';
  exception when check_violation then null; end;
  begin
    insert into public.video_inputs (user_id, path, mime, bytes) values (u, u::text || '/x.gif', 'image/gif', 10);
    assert false, 'only JPEG, PNG and WebP';
  exception when check_violation then null; end;
  begin
    insert into public.video_inputs (user_id, path, mime, bytes) values (u, u::text || '/big.png', 'image/png', 8388609);
    assert false, '8 MB at most';
  exception when check_violation then null; end;
  begin
    update public.video_inputs set path = u::text || '/z.png' where id = i1;
    assert false, 'an uploaded input is never edited';
  exception when sqlstate 'FS003' then null; end;

  -- Every wrong count, repeat, stranger's image, unknown id, outside address or wrong model is refused before anything is reserved.
  k := 0;
  for r2 in select * from jsonb_array_elements(jsonb_build_array(
    jsonb_build_object('model_key', 'video.topapi.omni-flash-10s', 'video_image_mode', 'startFrame'),
    jsonb_build_object('model_key', 'video.topapi.omni-flash-10s', 'video_image_mode', 'startFrame', 'images', jsonb_build_array(i1, i2)),
    jsonb_build_object('model_key', 'video.topapi.omni-flash-10s', 'video_image_mode', 'startAndEnd', 'images', jsonb_build_array(i1)),
    jsonb_build_object('model_key', 'video.topapi.omni-flash-10s', 'video_image_mode', 'startAndEnd', 'images', jsonb_build_array(i1, i1)),
    jsonb_build_object('model_key', 'video.topapi.omni-flash-10s', 'video_image_mode', 'reference', 'images', '[]'::jsonb),
    jsonb_build_object('model_key', 'video.topapi.omni-flash-10s', 'video_image_mode', 'reference', 'images', jsonb_build_array(i1, i2, i1, i2, i1, i2)),
    jsonb_build_object('model_key', 'video.topapi.omni-flash-10s', 'video_image_mode', 'text', 'images', jsonb_build_array(i1)),
    jsonb_build_object('model_key', 'video.topapi.omni-flash-10s', 'images', jsonb_build_array(i1)),
    jsonb_build_object('model_key', 'video.topapi.omni-flash-10s', 'video_image_mode', 'startFrame', 'images', jsonb_build_array(i3)),
    jsonb_build_object('model_key', 'video.topapi.omni-flash-10s', 'video_image_mode', 'startFrame', 'images', jsonb_build_array(gen_random_uuid())),
    jsonb_build_object('model_key', 'video.topapi.omni-flash-10s', 'video_image_mode', 'startFrame', 'images', jsonb_build_array('https://example.com/a.png')),
    jsonb_build_object('model_key', 'video.topapi.omni-flash-10s', 'video_image_mode', 'startFrame', 'images', jsonb_build_array(42)),
    jsonb_build_object('model_key', 'video.topapi.omni-flash-10s', 'video_image_mode', 'startFrame', 'images', 'x'),
    jsonb_build_object('model_key', 'video.topapi.omni-flash-10s', 'video_image_mode', 'morph', 'images', jsonb_build_array(i1)),
    jsonb_build_object('model_key', 'video.omni-1.2-flash', 'video_image_mode', 'startFrame', 'images', jsonb_build_array(i1)),
    jsonb_build_object('model_key', 'image.grok.medium', 'aspect_ratio', '1:1', 'images', jsonb_build_array(i1))
  )) loop
    k := k + 1;
    r := public.create_jobs(u, 'batch-key-0020', jsonb_build_array(jsonb_build_object('prompt', 'p', 'aspect_ratio', '16:9') || r2));
    assert r->>'code' = 'bad_images', 'image case ' || k || ' must be refused: ' || r::text;
  end loop;
  assert (select balance from public.wallets where user_id = u) = bal0 and not exists (select 1 from public.jobs where batch_key = 'batch-key-0020'), 'refused image requests reserve nothing';

  -- Accepted: only the ids are stored, in order; two outputs are two jobs with two reserves.
  r := public.create_jobs(u, 'batch-key-0021', jsonb_build_array(
    jsonb_build_object('model_key', 'video.topapi.omni-flash-10s', 'prompt', 'p', 'aspect_ratio', '9:16', 'voice', 'helio', 'video_image_mode', 'startAndEnd', 'images', jsonb_build_array(i2, i1)),
    jsonb_build_object('model_key', 'video.topapi.omni-flash-10s', 'prompt', 'p', 'aspect_ratio', '9:16', 'voice', 'helio', 'video_image_mode', 'startAndEnd', 'images', jsonb_build_array(i2, i1))));
  assert r->>'ok' = 'true' and jsonb_array_length(r->'job_ids') = 2 and (r->>'total')::int = 2 * price, 'two outputs: ' || r::text;
  j1 := (r->'job_ids'->>0)::uuid; j2 := (r->'job_ids'->>1)::uuid;
  assert (select provider_inputs from public.jobs where id = j1)
    = jsonb_build_object('duration', 10, 'video_image_mode', 'startAndEnd', 'images', jsonb_build_array(i2, i1), 'voice', 'helio'), 'ids stored in order, nothing else';
  assert (select provider_inputs::text from public.jobs where id = j1) not like '%http%', 'no links are stored with a job';
  assert (select count(distinct idempotency_key) from public.jobs where id in (j1, j2)) = 2
    and (select count(*) from public.credit_ledger where job_id in (j1, j2) and kind = 'reserve') = 2, 'each output has its own key and reserve';
  r2 := public.create_jobs(u, 'batch-key-0021', '[{"model_key":"video.topapi.omni-flash-10s","prompt":"p","aspect_ratio":"9:16"}]');
  assert r2->>'replayed' = 'true' and r2->'job_ids' = r->'job_ids' and (select balance from public.wallets where user_id = u) = bal0 - 2 * price, 'a repeat of the same submission charges nothing more';
  -- Four outputs of one text prompt.
  r := public.create_jobs(u, 'batch-key-0022', (select jsonb_agg(jsonb_build_object('model_key', 'video.topapi.omni-flash-10s', 'prompt', 'q', 'aspect_ratio', '16:9')) from generate_series(1, 4)));
  assert jsonb_array_length(r->'job_ids') = 4 and (r->>'total')::int = 4 * price and (select balance from public.wallets where user_id = u) = bal0 - 6 * price, 'four outputs are four charges';
  assert (select count(*) from public.jobs where batch_key = 'batch-key-0022' and provider_inputs = '{"duration":10,"video_image_mode":"text"}'::jsonb) = 4, 'text clips carry no images';
  update public.app_settings set max_batch_size = 3;
  r := public.create_jobs(u, 'batch-key-0023', (select jsonb_agg(jsonb_build_object('model_key', 'video.topapi.omni-flash-10s', 'prompt', 'q', 'aspect_ratio', '16:9')) from generate_series(1, 4)));
  assert r->>'code' = 'batch_size', 'outputs count toward the per-submission limit';
  update public.app_settings set max_batch_size = 10;

  -- Inputs a waiting job names can't be removed or cleaned up, by anyone; once the jobs end they can.
  assert public.video_input_in_use(i1) and public.video_input_in_use(i2) and not public.video_input_in_use(i3), 'in use while a job waits';
  assert (public.delete_video_input(u, i1))->>'code' = 'in_use', 'owner cannot remove an input a job needs';
  assert (public.delete_video_input(admin_a, i1))->>'code' = 'not_found', 'another person cannot touch it at all';
  set local session_replication_role = replica;
  update public.video_inputs set created_at = now() - interval '2 days' where id in (i1, i2, i3);
  set local session_replication_role = origin;
  select array_agg(p) into paths from public.purge_video_inputs(200) p;
  assert paths @> array[admin_a::text || '/c.jpg'] and not paths && array[u::text || '/a.png', u::text || '/b.webp'], 'clean-up takes abandoned inputs only: ' || coalesce(paths::text, 'none');
  begin
    update public.jobs set provider_inputs = jsonb_build_object('duration', 10, 'video_image_mode', 'startAndEnd', 'images', jsonb_build_array(i1, i2)) where id = j1;
    assert false, 'a job''s images are fixed at submit';
  exception when sqlstate 'FS002' then null; end;
  update public.jobs set status = 'needs_review', dispatch_state = 'uncertain' where id = j2;
  assert public.cancel_job(u, j1) = 'ok', 'queued image clip cancels';
  assert public.video_input_in_use(i1), 'still held by the job under review';
  assert public.finalize_job(j2, 'failed', 'x', 'x') = 'ok', 'held clip closes with a refund';
  assert not public.video_input_in_use(i1), 'free once every job has ended';
  assert (public.delete_video_input(u, i1))->>'path' = u::text || '/a.png', 'owner can remove it now';
  assert (select count(*) from public.purge_video_inputs(200) p where p = u::text || '/b.webp') = 1, 'and clean-up takes the rest';
  assert (select sum(delta) from public.credit_ledger where job_id in (j1, j2)) = 0, 'both image clips returned exactly what they reserved';

  -- Stored shapes the database refuses outright.
  begin
    insert into public.jobs (user_id, batch_key, idempotency_key, kind, model_key, model_label, provider, provider_service, provider_model, prompt, aspect_ratio, credits, provider_inputs)
      values (u, 'batch-key-0024', 'batch-key-0024:000', 'video', 'video.topapi.omni-flash-10s', 'x', 'topapi', 'veo', 'omniFlash', 'p', '16:9', 70, '{"duration":10,"video_image_mode":"startFrame"}');
    assert false, 'a start frame without an image cannot be stored';
  exception when check_violation then null; end;
  begin
    insert into public.jobs (user_id, batch_key, idempotency_key, kind, model_key, model_label, provider, provider_service, provider_model, prompt, aspect_ratio, credits, provider_inputs)
      values (u, 'batch-key-0024', 'batch-key-0024:001', 'video', 'video.topapi.omni-flash-10s', 'x', 'topapi', 'veo', 'omniFlash', 'p', '16:9', 70, '{"duration":10,"video_image_mode":"reference","images":["https://example.com/a.png"]}');
    assert false, 'an outside address cannot be stored as an image';
  exception when check_violation then null; end;
  begin
    insert into public.jobs (user_id, batch_key, idempotency_key, kind, model_key, model_label, provider, provider_model, prompt, credits, provider_inputs)
      values (u, 'batch-key-0024', 'batch-key-0024:002', 'video', 'video.omni-1.2-flash', 'x', 'flow2api', 'omni-1.2-flash', 'p', 50, jsonb_build_object('images', jsonb_build_array(i2)));
    assert false, 'a Flow2API clip can never carry images';
  exception when check_violation then null; end;
  begin
    insert into public.jobs (user_id, batch_key, idempotency_key, kind, model_key, model_label, provider, provider_service, provider_quality, prompt, aspect_ratio, credits, provider_inputs)
      values (u, 'batch-key-0024', 'batch-key-0024:003', 'image', 'image.grok.medium', 'x', 'topapi', 'grok', 'medium', 'p', '1:1', 6, jsonb_build_object('images', jsonb_build_array(i2)));
    assert false, 'an image job can never carry image inputs';
  exception when check_violation then null; end;

  -- Daily upload allowance.
  for k in 1..40 loop perform public.register_video_input(admin_b, admin_b::text || '/' || k || '.png', 'image/png', 10); end loop;
  assert (public.register_video_input(admin_b, admin_b::text || '/41.png', 'image/png', 10))->>'code' = 'too_many_inputs', '40 uploads a day';

  -- Dashboard key management is on hold for Vault; no alternative credential access remains.
  -- These checks touch privileges only: never read, create or rotate any credential.
  assert not has_table_privilege('anon', 'public.provider_credentials', 'select,insert,update,delete'), 'no visitor access';
  assert not has_table_privilege('authenticated', 'public.provider_credentials', 'select,insert,update,delete'), 'no customer access';
  assert not has_table_privilege('service_role', 'public.provider_credentials', 'select,insert,update,delete'), 'alternative storage disabled';
  foreach t in array array['topapi_key_status()', 'topapi_key_read()', 'topapi_key_attempt(uuid)', 'topapi_key_save(uuid,text,boolean)', 'topapi_key_remove(uuid,boolean)'] loop
    assert not has_function_privilege('anon', 'public.' || t, 'execute'), 'no visitor access to ' || t;
    assert not has_function_privilege('authenticated', 'public.' || t, 'execute'), 'no customer access to ' || t;
    assert not has_function_privilege('service_role', 'public.' || t, 'execute'), 'alternative disabled: ' || t;
  end loop;

  -- A person's open app may claim only their own due TopAPI jobs. Made-up owners and rows only.
  declare
    me uuid := gen_random_uuid(); other uuid := gen_random_uuid();
    mine uuid; mine_later uuid; mine_flow uuid; theirs uuid; stuck uuid; c integer; c2 integer;
  begin
    assert not has_function_privilege('anon', 'public.claim_own_jobs(uuid,text,integer,integer)', 'execute'), 'no visitor claim';
    assert not has_function_privilege('authenticated', 'public.claim_own_jobs(uuid,text,integer,integer)', 'execute'), 'no customer claim';
    assert has_function_privilege('service_role', 'public.claim_own_jobs(uuid,text,integer,integer)', 'execute'), 'server can claim';
    set local session_replication_role = replica;
    insert into public.jobs (user_id, batch_key, idempotency_key, kind, model_key, model_label, provider, provider_service, provider_quality, prompt, aspect_ratio, credits)
      values (me, 'own-claim-0001', 'own-claim-0001:000', 'image', 'image.grok.medium', 'x', 'topapi', 'grok', 'medium', 'p', '1:1', 6) returning id into mine;
    insert into public.jobs (user_id, batch_key, idempotency_key, kind, model_key, model_label, provider, provider_service, provider_quality, prompt, aspect_ratio, credits, next_run_at)
      values (me, 'own-claim-0001', 'own-claim-0001:001', 'image', 'image.grok.medium', 'x', 'topapi', 'grok', 'medium', 'p', '1:1', 6, now() + interval '5 minutes') returning id into mine_later;
    insert into public.jobs (user_id, batch_key, idempotency_key, kind, model_key, model_label, provider, provider_model, prompt, credits)
      values (me, 'own-claim-0001', 'own-claim-0001:002', 'video', 'video.omni-1.2-flash', 'x', 'flow2api', 'omni-1.2-flash', 'p', 50) returning id into mine_flow;
    insert into public.jobs (user_id, batch_key, idempotency_key, kind, model_key, model_label, provider, provider_service, provider_quality, prompt, aspect_ratio, credits)
      values (other, 'own-claim-0002', 'own-claim-0002:000', 'image', 'image.grok.medium', 'x', 'topapi', 'grok', 'medium', 'p', '1:1', 6) returning id into theirs;
    insert into public.jobs (user_id, batch_key, idempotency_key, kind, model_key, model_label, provider, provider_service, provider_quality, prompt, aspect_ratio, credits, status, dispatch_state, locked_by, lease_expires_at)
      values (me, 'own-claim-0001', 'own-claim-0001:003', 'image', 'image.grok.medium', 'x', 'topapi', 'grok', 'medium', 'p', '1:1', 6, 'dispatching', 'sending', 'gone', now() - interval '1 minute') returning id into stuck;
    set local session_replication_role = origin;

    select count(*) into c from public.claim_own_jobs(null, 'tab', 3, 600);
    assert c = 0, 'no owner, no claim';
    select count(*) into c from public.claim_own_jobs(me, 'tab-1', 50, 600);
    assert c = 1, 'only the one due own TopAPI job, got ' || c;
    assert (select locked_by from public.jobs where id = mine) = 'tab-1', 'own due job claimed';
    assert (select locked_by from public.jobs where id = mine_later) is null, 'a job that is not due is left alone';
    assert (select locked_by from public.jobs where id = mine_flow) is null, 'Flow2API work is never claimed here';
    assert (select locked_by from public.jobs where id = theirs) is null, 'another person''s job is never claimed';
    select count(*) into c from public.claim_own_jobs(me, 'tab-2', 3, 600);
    assert c = 0, 'a second tab cannot claim the same job';
    -- Interrupted mid-send: held for review with its reservation intact, never queued again.
    assert (select status || '/' || dispatch_state from public.jobs where id = stuck) = 'needs_review/uncertain', 'own stuck send is held for review';
    assert not exists (select 1 from public.credit_ledger where job_id in (mine, mine_later, mine_flow, theirs, stuck)), 'claiming moves no credits';
    select count(*) into c from public.claim_own_jobs(other, 'tab-3', 3, 600);
    assert c = 1 and (select locked_by from public.jobs where id = theirs) = 'tab-3', 'each person claims only their own';
    select count(*) filter (where id in (mine, theirs)), count(*) filter (where id = mine_flow) into c, c2 from public.claim_jobs('bg', 50, 600);
    assert c = 0, 'the background worker cannot claim either while the leases hold';
    assert c2 = 1, 'Flow2API work stays with the background worker';
  end;

  raise exception 'FLOW_DB_TESTS_PASSED (rolled back)';
end $$;
