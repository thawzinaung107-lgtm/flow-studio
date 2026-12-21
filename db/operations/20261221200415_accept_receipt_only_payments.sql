-- Keep old order references intact during the rollout. New submissions use private
-- file digests across all wallets. Test receipts use the order UUID instead.
create unique index payment_orders_receipt_once on public.payment_orders (reference_normalized)
  where mode = 'live' and status in ('pending','approved') and reference_normalized like 'receipt:%';

CREATE OR REPLACE FUNCTION public.submit_payment_proof(_user uuid, _order uuid, _reference text, _path text, _mime text, _bytes integer, _synthetic boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare o public.payment_orders; ref text;
begin
  select * into o from public.payment_orders where id = _order and user_id = _user for update;
  if not found then return jsonb_build_object('ok', false, 'code', 'not_found'); end if;
  if o.status <> 'pending' then return jsonb_build_object('ok', false, 'code', 'not_pending'); end if;
  if o.method is null then return jsonb_build_object('ok', false, 'code', 'legacy_order'); end if;
  if _synthetic is null then return jsonb_build_object('ok', false, 'code', 'bad_proof'); end if;
  if o.mode = 'live' and _synthetic then return jsonb_build_object('ok', false, 'code', 'synthetic_not_allowed'); end if;
  if o.mode = 'test' and not _synthetic then return jsonb_build_object('ok', false, 'code', 'test_requires_synthetic'); end if;
  if _reference like 'receipt:%' then
    if o.mode <> 'live' or _reference !~ '^receipt:[0-9a-f]{64}$' then
      return jsonb_build_object('ok', false, 'code', 'bad_proof');
    end if;
    ref := _reference;
  elsif _reference = ('sample:' || _order::text) and o.mode = 'test' then
    ref := _reference;
  else
    -- Allow the previous server to finish in-flight uploads during deployment.
    ref := upper(regexp_replace(coalesce(_reference, ''), '[^A-Za-z0-9]', '', 'g'));
    if char_length(ref) not between 6 and 40 then return jsonb_build_object('ok', false, 'code', 'bad_reference'); end if;
  end if;
  if _path is null or _path not like _user::text || '/%'
     or _mime is null or _mime not in ('image/jpeg', 'image/png', 'image/webp')
     or _bytes is null or _bytes not between 1 and 5242880 then
    return jsonb_build_object('ok', false, 'code', 'bad_proof');
  end if;
  begin
    update public.payment_orders set payer_reference = case when position(':' in ref) > 0 then '' else left(btrim(_reference), 200) end, reference_normalized = ref,
        proof_path = _path, proof_mime = _mime, proof_bytes = _bytes, proof_uploaded_at = now(), proof_synthetic = _synthetic
      where id = _order;
  exception when unique_violation then
    return jsonb_build_object('ok', false, 'code', case when ref like 'receipt:%' then 'duplicate_receipt' else 'duplicate_reference' end);
  end;
  return jsonb_build_object('ok', true);
end;
$function$;
revoke execute on function public.submit_payment_proof(uuid,uuid,text,text,text,integer,boolean) from public, anon, authenticated;
grant execute on function public.submit_payment_proof(uuid,uuid,text,text,text,integer,boolean) to service_role;
