import { describe, expect, it, vi } from "vitest";
import { createVibiTts } from "../lib/server/vibi-tts.server";
import { createMySandboxSuno } from "../lib/server/mysandbox-suno.server";
import { createTopApi } from "../lib/server/topapi.server";

function reply(status: number, body: unknown, headers: HeadersInit = {}) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
}

describe("Vibi TTS", () => {
  it("creates and polls a task, downloading audio without credentials", async () => {
    const calls: Array<{url:string;init?:RequestInit|undefined}> = [];
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({url,init});
      if (url.includes("text-to-speech")) return reply(200,{history_id:"h1"});
      if (url.includes("/history/")) return reply(200,{status:"completed",result:{audio_url:"https://cdn.example/a.mp3",duration:4}});
      return new Response(new Uint8Array([1,2,3]),{status:200,headers:{"content-type":"audio/mpeg"}});
    });
    const api=createVibiTts({apiKey:"private-key-123456",fetchImpl:fetchImpl as never});
    expect(await api.createTask({voiceId:"voice a",text:"hello",modelId:"eleven_v3"})).toBe("h1");
    expect((await api.getTask("h1")).state).toBe("completed");
    expect(await api.downloadAudio("https://cdn.example/a.mp3")).toHaveLength(3);
    expect(calls.at(-1)?.init?.headers).toBeUndefined();
  });
  it("returns pending and failed statuses", async () => {
    const api=createVibiTts({apiKey:"private-key-123456",fetchImpl:vi.fn().mockResolvedValueOnce(reply(200,{status:"processing"})).mockResolvedValueOnce(reply(200,{status:"failed"})) as never});
    expect((await api.getTask("x")).state).toBe("pending");expect((await api.getTask("x")).state).toBe("failed");
  });
});

describe("MySandbox Suno",()=>{
 it("submits simple instrumental with only documented fields and polls completed",async()=>{
  const calls:Array<{url:string;init?:RequestInit|undefined}>=[];const send=vi.fn(async(url:string,init?:RequestInit)=>{calls.push({url,init});return url.endsWith("/generate")?reply(202,{task_id:"t1"}):reply(200,{status:"partial",clips:[{audio_url:"https://cdn.example/music.mp3"}]});});
  const api=createMySandboxSuno({apiKey:"secret",fetchImpl:send as never});expect(await api.submit({orderId:"order-1234",prompt:"calm strings",model:"v6-mini"})).toEqual({state:"accepted",taskId:"t1"});expect((await api.poll("t1")).state).toBe("completed");
  const body=JSON.parse(String(calls[0]?.init?.body));expect(body).toEqual({mode:"simple",model:"v6-mini",description:"calm strings",instrumental:true});expect(body).not.toHaveProperty("wait");expect(body).not.toHaveProperty("lyrics");
 });
 it.each([402,429,503,500])("marks %i as fallback-eligible",async status=>{const api=createMySandboxSuno({apiKey:"secret",fetchImpl:vi.fn().mockResolvedValue(reply(status,{})) as never});expect(await api.submit({orderId:"order-1234",prompt:"x",model:"v6-mini"})).toEqual({state:"failed",fallbackEligible:true});});
 it("treats 409 and submission_unknown as uncertain; never adds auth on CDN",async()=>{const send=vi.fn().mockResolvedValueOnce(reply(409,{})).mockResolvedValueOnce(reply(200,{status:"submission_unknown"})).mockResolvedValueOnce(new Response(new Uint8Array([1]),{status:200,headers:{"content-type":"audio/mpeg"}}));const api=createMySandboxSuno({apiKey:"secret",fetchImpl:send as never});expect((await api.submit({orderId:"order-1234",prompt:"x",model:"v6-mini"})).state).toBe("uncertain");expect((await api.poll("x")).state).toBe("uncertain");await api.downloadAudio("https://cdn.example/a.mp3");expect(send.mock.calls[2]?.[1]?.headers).toBeUndefined();});
});

describe("TopAPI music",()=>{
 it("checks support, submits and reads audio_urls/tracks",async()=>{const send=vi.fn().mockResolvedValueOnce(reply(202,{job_id:"j1"})).mockResolvedValueOnce(reply(200,{status:"completed",audio_urls:["https://cdn.example/a.mp3"]})).mockResolvedValueOnce(reply(200,{status:"completed",tracks:[{url:"https://cdn.example/b.mp3"}]}));const api=createTopApi({apiKey:"secret",fetchImpl:send as never});expect(api.checkMusicSupport({availability:{music:true}})).toBe(true);expect((await api.generateMusic({idempotencyKey:"123e4567-e89b-12d3-a456-426614174000",prompt:"instrumental",instrumental:true})).kind).toBe("accepted");expect((await api.getMusicJob("j1")).state).toBe("completed");expect((await api.getMusicJob("j2")).state).toBe("completed");});
});
