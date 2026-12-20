-- Standalone Flow Supabase. Run once. Pricing only, no recipient or payment mode changes.
-- Keep old plan IDs and order snapshots for proof review and existing balances.
begin;
set local lock_timeout = '5s';
lock table public.plans in share row exclusive mode;
do $$
begin
  if exists (select from public.plans where active and key not in
    ('pack-spark','pack-reel','pack-feature','creator-30','studio-30','scene-1000')) then
    raise exception 'Unexpected active plan. Review pricing first.';
  end if;
  if exists (select from public.plans where key='scene-1000') then
    raise exception 'Scene pack already exists. Review pricing in Admin.';
  end if;
end $$;

insert into public.plans (key,name,kind,credits,price_minor,currency,period_days,blurb,sort,price_mmk,price_mmk_confirmed)
values ('scene-1000','Scene Flow 1,000','pack',1000,0,'MMK',null,'One-time purchase. Credits never expire.',1,20000,true);
update public.plans set active=false where active and key <> 'scene-1000';
update public.model_prices set credits=1 where kind='image';
commit;
