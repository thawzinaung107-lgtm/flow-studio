import { describe, expect, it, vi } from "vitest";
import { createVibiTts } from "../lib/server/vibi-tts.server";
import { createMySandboxSuno } from "../lib/server/mysandbox-suno.server";
import { createTopApi } from "../lib/server/topapi.server";

function reply(status: number, body: unknown, headers: HeadersInit = {}) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
}

describe("Vibi TTS", () => {
  it("normalizes all model response shapes and optionally filters by provider", async () => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(reply(200, [{ model_id: "eleven_v4", name: "V4", description: "Latest" }, null, {}]))
      .mockResolvedValueOnce(reply(200, { models: [{ id: "speech-2.8-hd" }] }))
      .mockResolvedValueOnce(reply(200, { data: ["capcut"] }));
    const api = createVibiTts({ apiKey: "test-key", fetchImpl });
    expect(await api.listModels()).toEqual([{ id: "eleven_v4", name: "V4", description: "Latest" }]);
    expect(await api.listModels("minimax")).toEqual([{ id: "speech-2.8-hd", name: "speech-2.8-hd", description: null }]);
    expect(await api.listModels("capcut")).toEqual([{ id: "capcut", name: "capcut", description: null }]);
    expect(fetchImpl.mock.calls.map(([url]) => url)).toEqual([
      "https://api.vibi.pro/v1/models", "https://api.vibi.pro/v1/models?provider=minimax",
      "https://api.vibi.pro/v1/models?provider=capcut",
    ]);
    for (const [, init] of fetchImpl.mock.calls) {
      expect(init).toMatchObject({ method: "GET", redirect: "manual", headers: { "xi-api-key": "test-key" } });
    }
  });

  it("searches both voice catalogs, prefers defaults and strips unsafe preview links", async () => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(reply(200, { voices: [
        { voice_id: "a", name: "Aria", labels: { gender: "Female", accent: "American" },
          preview_url: "https://cdn.example/a.mp3", category: "default", description: "Bright" },
        { voice_id: "b", name: "Ben", preview_url: "http://cdn.example/b.mp3" }, {},
      ] }))
      .mockResolvedValueOnce(reply(200, { data: [
        { voice_id: "a", name: "Duplicate" },
        { voice_id: "c", name: "Cam", gender: "Male", accent: "British", preview_url: "https://user:pass@cdn.example/c" },
      ] }));
    const api = createVibiTts({ apiKey: "test-key", fetchImpl });
    expect(await api.listVoices({ search: "A & B" })).toEqual([
      { voiceId: "a", name: "Aria", description: "Bright", previewUrl: "https://cdn.example/a.mp3",
        gender: "Female", accent: "American", category: "default" },
      { voiceId: "b", name: "Ben", description: null, previewUrl: null, gender: null, accent: null, category: null },
      { voiceId: "c", name: "Cam", description: null, previewUrl: null, gender: "Male", accent: "British", category: null },
    ]);
    expect(fetchImpl.mock.calls.map(([url]) => url)).toEqual([
      "https://api.vibi.pro/v1/default-voices?page_size=100&search=A%20%26%20B",
      "https://api.vibi.pro/v1/shared-voices?page_size=50&sort=trending&search=A%20%26%20B",
    ]);
    for (const [, init] of fetchImpl.mock.calls) {
      expect(init).toMatchObject({ method: "GET", redirect: "manual", headers: { "xi-api-key": "test-key" } });
    }
  });

  it("can browse only default voices with a custom page size", async () => {
    const fetchImpl = vi.fn().mockResolvedValueOnce(reply(200, []));
    const api = createVibiTts({ apiKey: "test-key", fetchImpl });
    expect(await api.listVoices({ includeShared: false, pageSize: 25 })).toEqual([]);
    expect(fetchImpl).toHaveBeenCalledExactlyOnceWith("https://api.vibi.pro/v1/default-voices?page_size=25", expect.anything());
  });

  it("rejects redirects, malformed and partial catalogs without exposing upstream errors", async () => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(reply(302, [], { location: "https://other.example" }))
      .mockResolvedValueOnce(reply(200, { error: "private details" }))
      .mockRejectedValueOnce(new Error("private details"))
      .mockResolvedValueOnce(reply(200, [{ voice_id: "x" }]))
      .mockResolvedValueOnce(reply(503, { error: "private details" }));
    const api = createVibiTts({ apiKey: "test-key", fetchImpl });
    for (let i = 0; i < 3; i++) await expect(api.listModels()).rejects.toThrow(/^Catalog unavailable$/);
    await expect(api.listVoices()).rejects.toThrow(/^Catalog unavailable$/);
    expect(fetchImpl).toHaveBeenCalledTimes(5);
  });

  it.each([
    ["eleven_v4", "elevenlabs", "my"], ["future-model", "elevenlabs", "en"],
    ["speech-2.8-hd", "minimax", "en"], ["capcut", "capcut", "my"],
  ] as const)("infers provider for %s and forwards the language", async (modelId, provider, languageCode) => {
    const fetchImpl = vi.fn().mockResolvedValueOnce(reply(200, { history_id: "h" }));
    const api = createVibiTts({ apiKey: "test-key", fetchImpl });
    await api.createTask({ modelId, voiceId: "voice a", text: "Hello", languageCode });
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url).toBe("https://api.vibi.pro/v1/text-to-speech/voice%20a");
    expect(JSON.parse(init.body)).toEqual({ text: "Hello", provider, model_id: modelId, language_code: languageCode, export_transcript: true });
  });

  it("does not submit an empty model", async () => {
    const fetchImpl = vi.fn();
    const api = createVibiTts({ apiKey: "test-key", fetchImpl });
    expect(await api.createTask({ modelId: "  ", voiceId: "v", text: "Hello" })).toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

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
