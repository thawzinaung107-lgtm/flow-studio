-- Standalone Flow Supabase. Set recipients separately via save_payment_method.
set local lock_timeout='5s';
alter table public.payment_methods drop constraint payment_methods_key_check,
  add constraint payment_methods_key_check check (key in ('kbzpay', 'wavepay', 'ayapay'));
alter table public.payment_orders drop constraint payment_orders_method_check,
  add constraint payment_orders_method_check check (method is null or method in ('kbzpay', 'wavepay', 'ayapay'));
insert into public.payment_methods (key, label, sort) values ('ayapay', 'AYA Pay', 30);
