-- Isolated fixture only: stub admin role, no provider calls. Roll back test data.
begin;
do $$
declare
 u uuid:=gen_random_uuid(); img uuid:=gen_random_uuid(); req jsonb; item record; cost int:=0; result jsonb;
 config jsonb:='{"enabled":["seedance","grok","lite","mini","kling","flux","gpt","grokimg"],"finance":{"usdMmk":5700,"packUsd":2.7,"packCredits":50000,"mmkPerCredit":20,"margin":50},"prices":{"p720":8,"grok_1080p":25,"lite_720p":1,"lite_base":2,"mini":110,"kling":100,"flux":4,"gpt":5,"grokimg_2k_i2i":4}}';
begin
 insert into public.wallets(user_id,balance,free_videos) values(u,1000,2);
 insert into public.video_inputs(id,user_id,path,mime,bytes) values(img,u,u::text||'/example.png','image/png',10);
 for item in select * from (values ('seedance','720p',10,'t2v',80),('grok','1080p',15,'t2v',25),('lite','720p',10,'i2v',12),('mini','auto',15,'motion',110),('kling','1080p',8,'i2v',100),('flux','1k',1,'t2i',4),('gpt','1k',1,'t2i',5),('grokimg','2k',1,'i2i',4)) t(model,res,sec,mode,total) loop
 req:=jsonb_build_object('batchKey',gen_random_uuid(),'model',item.model,'resolution',item.res,'duration',item.sec,'mode',item.mode,'expectedTotal',item.total,'ratio',case when item.model='kling' then 'auto' else '16:9' end,'prompt','Example','images',case when item.mode in ('i2v','motion','i2i') then jsonb_build_array(img) else '[]'::jsonb end,'maxCost',100);
 if item.mode='motion' then req:=req||jsonb_build_object('motionId',gen_random_uuid());end if;
 if cost=0 then
 if public.create_premium_job(u,req)->>'code' is distinct from 'generation_disabled' then raise exception 'default off';end if;
 perform public.save_premium_prices(u,config);
 end if;
 if public.create_premium_job(u,req||'{"expectedTotal":2}')->>'code' is distinct from 'quote_changed' then raise exception 'stale price';end if;
 if public.create_premium_job(u,req||'{"maxCost":200000}')->>'code' is distinct from 'quote_changed' then raise exception 'provider loss';end if;
 if item.mode='i2i' and public.create_premium_job(u,req||jsonb_build_object('images',jsonb_build_array(gen_random_uuid())))->>'code' is distinct from 'bad_images' then raise exception 'missing file';end if;
 result:=public.create_premium_job(u,req);
 if result->>'code' is distinct from 'queued' then raise exception 'queue % %',item.model,result;end if;
 if public.create_premium_job(u,req)->>'code' is distinct from 'replayed' then raise exception 'duplicate';end if;
 cost:=cost+item.total;
 update public.jobs set status='succeeded' where user_id=u;
 end loop;
 if not exists(select 1 from public.wallets where user_id=u and balance=1000-cost and free_videos=2) or (select count(*) from public.credit_ledger where user_id=u)<>8 then raise exception 'wallet';end if;
end $$;
rollback;
