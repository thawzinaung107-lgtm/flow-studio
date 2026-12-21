-- Receipt-only checkout regression. Synthetic rows are discarded before commit.
do $$
declare
  buyer uuid := gen_random_uuid(); other_user uuid := gen_random_uuid();
  actor uuid; plan uuid; first_id uuid; second_id uuid; third_id uuid;
  receipt text := 'receipt:' || repeat('a',64);
  path text := buyer::text || '/fixture.png';
  r jsonb;
begin
  select user_id into strict actor from public.user_roles where role='admin' limit 1;
  select id into strict plan from public.plans where active and key='scene-1000' and credits=1000;
  if not exists(select from public.app_settings where payments_mode='live') then
    raise exception 'This test expects live transfer settings';
  end if;
  begin
    first_id := (public.create_transfer_order(buyer,'test@example.org',plan,'kbzpay')->>'order_id')::uuid;
    second_id := (public.create_transfer_order(other_user,'other@example.org',plan,'wavepay')->>'order_id')::uuid;
    third_id := (public.create_transfer_order(buyer,'test@example.org',plan,'ayapay')->>'order_id')::uuid;
    if first_id is null or second_id is null or third_id is null then raise exception 'Order setup'; end if;
    if public.review_payment_order(first_id,actor,true,'')->>'code' is distinct from 'proof_required' then raise exception 'Missing receipt guard'; end if;
    if public.submit_payment_proof(other_user,first_id,receipt,path,'image/png',50,false)->>'code' is distinct from 'not_found' then raise exception 'Owner guard'; end if;
    if public.submit_payment_proof(buyer,first_id,receipt,path,'image/png',50,true)->>'code' is distinct from 'synthetic_not_allowed' then raise exception 'Test guard'; end if;
    if public.submit_payment_proof(buyer,first_id,receipt,path,'image/png',50,false)->>'ok' is distinct from 'true' then raise exception 'Receipt failed'; end if;
    if not exists(select from public.payment_orders where id=first_id and payer_reference='' and reference_normalized=receipt and proof_uploaded_at is not null) then raise exception 'Receipt metadata';end if;
    r := public.submit_payment_proof(other_user,second_id,receipt,other_user::text||'/other.png','image/png',50,false);
    if r->>'code' is distinct from 'duplicate_receipt' then raise exception 'Duplicate pending receipt';end if;
    if public.review_payment_order(first_id,actor,true,'rollback test')->>'ok' is distinct from 'true' then raise exception 'Approval';end if;
    if public.review_payment_order(first_id,actor,true,'rollback test')->>'code' is distinct from 'not_pending' then raise exception 'Repeat approval';end if;
    if public.submit_payment_proof(buyer,third_id,receipt,path,'image/png',50,false)->>'code' is distinct from 'duplicate_receipt' then raise exception 'Duplicate approved receipt';end if;
    if public.submit_payment_proof(buyer,third_id,'receipt:'||repeat('b',64),buyer::text||'/new.png','image/png',55,false)->>'ok' is distinct from 'true' then raise exception 'New receipt';end if;
    if not exists(select from public.wallets where user_id=buyer and balance=1000) then raise exception 'Unexpected balance';end if;
    raise exception using errcode='FS908', message='Discard checkout fixtures';
  exception when sqlstate 'FS908' then null;
  end;
  if exists(select from public.payment_orders where user_id in (buyer,other_user)) or exists(select from public.wallets where user_id in (buyer,other_user)) then raise exception 'Fixture cleanup';end if;
end $$;
