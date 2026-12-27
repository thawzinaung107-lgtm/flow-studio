-- Apply after 20261227_google_flow_credit_pricing.sql, before deploying the app.
begin;
set local lock_timeout = '5s';
alter table public.model_prices add column if not exists video_rates jsonb;
alter table public.model_prices drop constraint if exists model_prices_video_rates_check;
alter table public.model_prices add constraint model_prices_video_rates_check check (
  video_rates is null or (
    model_key in ('video.omni-1.2-flash', 'video.omni-1.2-flash-extend')
    and jsonb_typeof(video_rates) = 'object'
    and video_rates ?& array['low','high','lowExtra','highExtra']
    and video_rates - array['low','high','lowExtra','highExtra'] = '{}'::jsonb
    and jsonb_typeof(video_rates->'low') = 'number'
    and jsonb_typeof(video_rates->'high') = 'number'
    and jsonb_typeof(video_rates->'lowExtra') = 'number'
    and jsonb_typeof(video_rates->'highExtra') = 'number'
    and not jsonb_path_exists(video_rates, '$.* ? (@ < 1 || @ > 10000 || @ != @.floor())')
  )
);

-- NULL means the original tariff, including for newly provisioned model rows.
-- create_jobs already holds FOR SHARE on this row until the charge is reserved.
create or replace function public.scene_flow_credit_cost(model_key text, base_credits integer, options jsonb)
returns integer language plpgsql stable set search_path = '' as $$
declare
  sec integer := coalesce((options->>'duration')::integer, 8);
  low_res boolean := coalesce(options->>'resolution','720p') = '360p';
  rates jsonb;
  first_rate integer;
  extra_rate integer;
begin
  if model_key not in ('video.omni-1.2-flash', 'video.omni-1.2-flash-extend') then
    return base_credits;
  end if;
  select m.video_rates into rates from public.model_prices m where m.model_key = $1;
  if low_res then
    first_rate := coalesce((rates->>'low')::numeric::integer, 1);
    extra_rate := coalesce((rates->>'lowExtra')::numeric::integer, 2);
  else
    first_rate := coalesce((rates->>'high')::numeric::integer, 3);
    extra_rate := coalesce((rates->>'highExtra')::numeric::integer, 6);
  end if;
  return least(sec, 10) * first_rate + greatest(sec - 10, 0) * extra_rate;
end
$$;
revoke all on function public.scene_flow_credit_cost(text,integer,jsonb) from public, anon, authenticated;
grant execute on function public.scene_flow_credit_cost(text,integer,jsonb) to service_role;
notify pgrst, 'reload schema';
commit;
