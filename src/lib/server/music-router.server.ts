import { createTopApi } from "./topapi.server";
import { createMySandboxSuno } from "./mysandbox-suno.server";
import { vaultRpc } from "./vault-rpc.server";
import { r2Env } from "./env.server";
import { r2Put } from "./r2.server";
import { resolveProviderKey } from "./vault-secrets.server";
import { changeProject, loadProject } from "./editor-project.server";

/** Safe result: only stable state codes cross the customer boundary. */
export async function generateProjectBgm(userId: string, projectId: string, prompt: string, instrumental = true) {
 const project = await loadProject(userId, projectId); if (!project) return { ok:false as const, code:"not_found" };
 const config = await vaultRpc("get_audio_provider_secret", {}); const settings = config as Record<string, unknown> | null;
 const version = Number(settings?.["version"] ?? 0); const primary = settings?.["music_primary"] === "topapi" ? "topapi" : "mysandbox_suno";
 const fallback = settings?.["music_fallback_enabled"] === true; const order = primary === "topapi" ? ["topapi","mysandbox_suno"] : ["mysandbox_suno","topapi"];
 const trace: Array<{ provider:string; state:string }> = [];
 const r2 = r2Env(); if (!r2) return { ok:false as const, code:"unavailable" };
 const topKey = await resolveProviderKey("topapi");
 for (let i=0;i<order.length;i++) {
  const provider=order[i]!; let audioUrl: string | null=null;
  if (provider === "mysandbox_suno") {
   const row = settings?.["mysandbox_suno"] as Record<string, unknown> | undefined;
   if (!row?.["enabled"] || !row["secret"]) { trace.push({provider,state:"disabled"}); if (i===0&&!fallback) break; continue; }
   const api=createMySandboxSuno({apiKey:String(row["secret"])}); const sent=await api.submit({orderId:crypto.randomUUID(),prompt,instrumental,model:String(row["default_model"]??"v6-mini")});
   if(sent.state==="uncertain"){trace.push({provider,state:"uncertain"});await changeProject(project,{harness_meta:{...project.harness_meta,musicTrace:trace}});return {ok:false as const,code:"pending_review"};}
   if(sent.state==="failed"){trace.push({provider,state:"failed"});if(i===0&&fallback)continue;break;}
   let result=await api.poll(sent.taskId); for(let n=0;n<60&&result.state==="pending";n++){await new Promise(r=>setTimeout(r,5000));result=await api.poll(sent.taskId);}
   if(result.state==="completed")audioUrl=result.audioUrl;else if(result.state==="uncertain"){trace.push({provider,state:"uncertain"});await changeProject(project,{harness_meta:{...project.harness_meta,musicTrace:trace}});return {ok:false as const,code:"pending_review"};}else {trace.push({provider,state:"failed"});if(i===0&&fallback)continue;break;}
   const bytes=await api.downloadAudio(audioUrl); if(!bytes){trace.push({provider,state:"download_failed"});if(i===0&&fallback)continue;break;} const path=`${userId}/editor/${projectId}/bgm.mp3`;if(!await r2Put(r2,path,bytes,"audio/mpeg")){trace.push({provider,state:"store_failed"});break;} await changeProject(project,{bgm_path:path,bgm_mode:"ai",bgm_prompt:prompt.slice(0,300),harness_meta:{...project.harness_meta,musicTrace:[...trace,{provider,state:"completed"}]}});return {ok:true as const};
  }
  if (!topKey) { trace.push({provider,state:"disabled"}); if (i===0&&!fallback) break; continue; }
  const api=createTopApi({apiKey:topKey});const sent=await api.generateMusic({idempotencyKey:crypto.randomUUID(),prompt,instrumental});
  if(sent.kind==="uncertain"){trace.push({provider,state:"uncertain"});await changeProject(project,{harness_meta:{...project.harness_meta,musicTrace:trace}});return {ok:false as const,code:"pending_review"};}
  if(sent.kind!=="accepted"){trace.push({provider,state:"failed"});if(i===0&&fallback)continue;break;}
  let result=await api.getMusicJob(sent.value.jobId);for(let n=0;n<60&&result.state==="pending";n++){await new Promise(r=>setTimeout(r,5000));result=await api.getMusicJob(sent.value.jobId);}
  if(result.state!=="completed"){trace.push({provider,state:"failed"});if(i===0&&fallback)continue;break;}
  let url: URL; try { url = new URL(result.audioUrl); } catch { trace.push({provider,state:"download_failed"}); continue; }
  if (url.protocol !== "https:" || url.username || url.password) { trace.push({provider,state:"download_failed"}); continue; }
  let bytes: Uint8Array | null = null; let currentUrl = url;
  for (let hop = 0; hop <= 2 && !bytes; hop++) {
   const response = await fetch(currentUrl.toString(),{redirect:"manual",signal:AbortSignal.timeout(30000)}).catch(()=>null);
   if (!response) break;
   if (response.status >= 300 && response.status < 400) {
    const location = response.headers.get("location"); if (!location || hop === 2) break;
    try { currentUrl = new URL(location, currentUrl); } catch { break; }
    if (currentUrl.protocol !== "https:" || currentUrl.username || currentUrl.password) break;
    continue;
   }
   if (response.ok && response.headers.get("content-type")?.toLowerCase().startsWith("audio/")) bytes = new Uint8Array(await response.arrayBuffer());
   break;
  }
  if(!bytes||!bytes.length||bytes.length>100*1024*1024)continue;const path=`${userId}/editor/${projectId}/bgm.mp3`;if(!await r2Put(r2,path,bytes,"audio/mpeg"))continue;await changeProject(project,{bgm_path:path,bgm_mode:"ai",bgm_prompt:prompt.slice(0,300),harness_meta:{...project.harness_meta,musicTrace:[...trace,{provider,state:"completed"}]}});return {ok:true as const};
 }
 await changeProject(project,{harness_meta:{...project.harness_meta,musicTrace:trace,settingsVersion:version}});return {ok:false as const,code:"unavailable"};
}
