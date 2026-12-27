-- Run after the pricing operation on a fixture database with both Omni models.
begin;
do $$
declare
  flash text := 'video.omni-1.2-flash';
  ext text := flash || '-extend';
begin
  update public.model_prices set video_rates = null where model_key = ext;
  if not found then raise exception 'Missing Extend fixture'; end if;
  update public.model_prices set video_rates = '{"low":2,"high":5,"lowExtra":3,"highExtra":7}' where model_key = flash;
  if not found then raise exception 'Missing Flash fixture'; end if;
  if public.scene_flow_credit_cost(flash,30,'{"duration":15,"resolution":"720p"}') is distinct from 85
    or public.scene_flow_credit_cost(flash,30,'{"duration":12,"resolution":"360p"}') is distinct from 26
    or public.scene_flow_credit_cost(ext,30,'{}') is distinct from 24
    or public.scene_flow_credit_cost('video.veo-3.1-lite',10,'{}') is distinct from 10 then
    raise exception 'Unexpected video pricing';
  end if;
  begin
    update public.model_prices set video_rates = jsonb_set(video_rates,'{low}','[]') where model_key = flash;
    raise exception 'Expected invalid rate to be rejected';
  exception when check_violation then null;
  end;
end $$;
rollback;
