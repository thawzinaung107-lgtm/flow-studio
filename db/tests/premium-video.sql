-- Local isolated fixture only, with an empty wallet table and a stub admin.
begin;
do $$
declare
 u uuid:=gen_random_uuid(); r jsonb; img uuid:=gen_random_uuid();
 req jsonb:=jsonb_build_object('batchKey',gen_random_uuid(),'prompt','scene','model','seedance','duration',5,'ratio','3:4','mode','t2v','resolution','720p','images','[]'::jsonb,'expectedTotal',20,'maxCost',100);
begin
 insert into public.wallets(user_id,balance,free_videos) values(u,100,2);
 if public.create_premium_job(u,req)->>'code' is distinct from 'generation_disabled' then raise exception 'unpriced';end if;
 perform public.save_premium_prices(u,'{"enabled":["seedance","kling"],"prices":{"p480":null,"p720":4,"p1080":null,"kling":55},"finance":{"usdMmk":5700,"packUsd":2.7,"packCredits":50000,"mmkPerCredit":20,"margin":50}}');
 if public.create_premium_job(u,req||'{"expectedTotal":19}')->>'code' is distinct from 'quote_changed' then raise exception 'stale price';end if;
 if public.create_premium_job(u,req)->>'code' is distinct from 'queued' then raise exception 'seedance';end if;
 if public.create_premium_job(u,req)->>'code' is distinct from 'replayed' then raise exception 'duplicate';end if;
 req:=req||jsonb_build_object('batchKey',gen_random_uuid(),'model','kling','duration',8,'resolution','1080p','ratio','auto','mode','i2v','images',jsonb_build_array(img),'expectedTotal',55);
 if public.create_premium_job(u,req)->>'code' is distinct from 'bad_images' then raise exception 'missing input';end if;
 insert into public.video_inputs(id,user_id,path,mime,bytes) values(img,u,u::text||'/example.png','image/png',10);
 if public.create_premium_job(u,req)->>'code' is distinct from 'queued' then raise exception 'kling';end if;
 if public.create_premium_job(u,req||jsonb_build_object('batchKey',gen_random_uuid()))->>'code' is distinct from 'insufficient_credits' then raise exception 'overdraw';end if;
 if not exists(select 1 from public.wallets where user_id=u and balance=25 and free_videos=2) or (select count(*) from public.credit_ledger where user_id=u)<>2 then raise exception 'wallet';end if;
end $$;
rollback;
