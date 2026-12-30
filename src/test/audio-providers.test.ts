import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createVibiTts } from "../lib/server/vibi-tts.server";
import { bgmSchema, voiceoverSchema, audioPreferences } from "../lib/editor-audio";
import { createMySandboxSuno } from "../lib/server/mysandbox-suno.server";
import {
  AUDIO_MAX_BYTES,
  fetchSafeAudio,
  createAudioLookup,
  isPublicAudioAddress,
} from "../lib/server/safe-audio-fetch.server";
import { generateProjectBgm } from "../lib/server/music-router.server";
import { createTopApi } from "../lib/server/topapi.server";

function reply(status: number, body: unknown, headers: HeadersInit = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

describe("Vibi TTS", () => {
  it("normalizes all model response shapes and optionally filters by provider", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(
        reply(200, [{ model_id: "eleven_v4", name: "V4", description: "Latest" }, null, {}]),
      )
      .mockResolvedValueOnce(reply(200, { models: [{ id: "speech-2.8-hd" }] }))
      .mockResolvedValueOnce(reply(200, { data: ["capcut"] }));
    const api = createVibiTts({ apiKey: "test-key", fetchImpl });
    expect(await api.listModels()).toEqual([
      { id: "eleven_v4", name: "V4", description: "Latest" },
    ]);
    expect(await api.listModels("minimax")).toEqual([
      { id: "speech-2.8-hd", name: "speech-2.8-hd", description: null },
    ]);
    expect(await api.listModels("capcut")).toEqual([
      { id: "capcut", name: "capcut", description: null },
    ]);
    expect(fetchImpl.mock.calls.map(([url]) => url)).toEqual([
      "https://api.vibi.pro/v1/models",
      "https://api.vibi.pro/v1/models?provider=minimax",
      "https://api.vibi.pro/v1/models?provider=capcut",
    ]);
    for (const [, init] of fetchImpl.mock.calls) {
      expect(init).toMatchObject({
        method: "GET",
        redirect: "manual",
        headers: { "xi-api-key": "test-key" },
      });
    }
  });

  it("searches both voice catalogs, prefers defaults and strips unsafe preview links", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(
        reply(200, {
          voices: [
            {
              voice_id: "a",
              name: "Aria",
              labels: { gender: "Female", accent: "American" },
              preview_url: "https://cdn.example/a.mp3",
              category: "default",
              description: "Bright",
            },
            { voice_id: "b", name: "Ben", preview_url: "http://cdn.example/b.mp3" },
            {},
          ],
        }),
      )
      .mockResolvedValueOnce(
        reply(200, {
          data: [
            { voice_id: "a", name: "Duplicate" },
            {
              voice_id: "c",
              name: "Cam",
              gender: "Male",
              accent: "British",
              preview_url: "https://user:pass@cdn.example/c",
            },
          ],
        }),
      );
    const api = createVibiTts({ apiKey: "test-key", fetchImpl });
    expect(await api.listVoices({ search: "A & B" })).toEqual([
      {
        voiceId: "a",
        name: "Aria",
        description: "Bright",
        previewUrl: "https://cdn.example/a.mp3",
        gender: "Female",
        accent: "American",
        category: "default",
      },
      {
        voiceId: "b",
        name: "Ben",
        description: null,
        previewUrl: null,
        gender: null,
        accent: null,
        category: null,
      },
      {
        voiceId: "c",
        name: "Cam",
        description: null,
        previewUrl: null,
        gender: "Male",
        accent: "British",
        category: null,
      },
    ]);
    expect(fetchImpl.mock.calls.map(([url]) => url)).toEqual([
      "https://api.vibi.pro/v1/default-voices?page_size=100&search=A%20%26%20B",
      "https://api.vibi.pro/v1/shared-voices?page_size=50&sort=trending&search=A%20%26%20B",
    ]);
    for (const [, init] of fetchImpl.mock.calls) {
      expect(init).toMatchObject({
        method: "GET",
        redirect: "manual",
        headers: { "xi-api-key": "test-key" },
      });
    }
  });

  it("can browse only default voices with a custom page size", async () => {
    const fetchImpl = vi.fn().mockResolvedValueOnce(reply(200, []));
    const api = createVibiTts({ apiKey: "test-key", fetchImpl });
    expect(await api.listVoices({ includeShared: false, pageSize: 25 })).toEqual([]);
    expect(fetchImpl).toHaveBeenCalledExactlyOnceWith(
      "https://api.vibi.pro/v1/default-voices?page_size=25",
      expect.anything(),
    );
  });

  it("rejects redirects, malformed and partial catalogs without exposing upstream errors", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(reply(302, [], { location: "https://other.example" }))
      .mockResolvedValueOnce(reply(200, { error: "private details" }))
      .mockRejectedValueOnce(new Error("private details"))
      .mockResolvedValueOnce(reply(200, [{ voice_id: "x" }]))
      .mockResolvedValueOnce(reply(503, { error: "private details" }));
    const api = createVibiTts({ apiKey: "test-key", fetchImpl });
    for (let i = 0; i < 3; i++)
      await expect(api.listModels()).rejects.toThrow(/^Catalog unavailable$/);
    await expect(api.listVoices()).rejects.toThrow(/^Catalog unavailable$/);
    expect(fetchImpl).toHaveBeenCalledTimes(5);
  });

  it.each([
    ["eleven_v4", "elevenlabs", "my"],
    ["future-model", "elevenlabs", "en"],
    ["speech-2.8-hd", "minimax", "en"],
    ["capcut", "capcut", "my"],
  ] as const)(
    "infers provider for %s and forwards the language",
    async (modelId, provider, languageCode) => {
      const fetchImpl = vi.fn().mockResolvedValueOnce(reply(200, { history_id: "h" }));
      const api = createVibiTts({ apiKey: "test-key", fetchImpl });
      await api.createTask({ modelId, voiceId: "voice a", text: "Hello", languageCode });
      const [url, init] = fetchImpl.mock.calls[0]!;
      expect(url).toBe("https://api.vibi.pro/v1/text-to-speech/voice%20a");
      expect(JSON.parse(init.body)).toEqual({
        text: "Hello",
        provider,
        model_id: modelId,
        language_code: languageCode,
        export_transcript: true,
      });
    },
  );

  it.each(["", "my", "en", "th", "zh", "ja", "ko", "vi", "id"] as const)(
    "passes voice tuning and only explicit languages (%s)",
    async (languageCode) => {
      const fetchImpl = vi.fn().mockResolvedValue(reply(200, { history_id: "id" }));
      const api = createVibiTts({ apiKey: "test", fetchImpl });
      const voiceSettings = { stability: 0, speed: 1.15 } as const;
      const data = voiceoverSchema.parse({
        projectId: "123e4567-e89b-12d3-a456-426614174000",
        script: "Hi",
        languageCode,
        voiceSettings,
      });
      await api.createTask({
        voiceId: "a/b",
        modelId: "eleven_v3",
        text: data.script,
        languageCode: data.languageCode!,
        voiceSettings: data.voiceSettings!,
      });
      const [url, init] = fetchImpl.mock.calls[0]!;
      expect(url).toBe("https://api.vibi.pro/v1/text-to-speech/a%2Fb");
      expect(init.method).toBe("POST");
      expect(JSON.parse(init.body)).toEqual({
        model_id: "eleven_v3",
        text: "Hi",
        provider: "elevenlabs",
        export_transcript: true,
        voice_settings: voiceSettings,
        ...(languageCode ? { language_code: languageCode } : {}),
      });
    },
  );
  it.each([{}, { stability: 0.5 }, { speed: 1.1 }] as const)(
    "accepts optional tuning fields independently: %j",
    async (voiceSettings) => {
      const data = voiceoverSchema.parse({
        projectId: "123e4567-e89b-12d3-a456-426614174000",
        script: "မင်္ဂလာပါ။",
        languageCode: "my",
        voiceSettings,
      });
      const fetchImpl = vi.fn().mockResolvedValue(reply(200, { history_id: "h" }));
      const api = createVibiTts({ apiKey: "test", fetchImpl });
      await api.createTask({
        voiceId: "voice",
        modelId: "eleven_v3",
        text: data.script,
        languageCode: data.languageCode!,
        voiceSettings: data.voiceSettings!,
      });
      expect(JSON.parse(fetchImpl.mock.calls[0]![1].body)).toMatchObject({
        language_code: "my",
        voice_settings: voiceSettings,
      });
    },
  );
  it.each([
    { languageCode: "de" },
    { languageCode: "MY" },
    { languageCode: "en-US" },
    { voiceSettings: { speed: 1, stability: 0.25 } },
    { voiceSettings: { speed: 1.16, stability: 1 } },
    { voiceSettings: { speed: 0.84, stability: 0 } },
    { voiceSettings: { speed: 1, stability: 0.5, other: true } },
  ])("rejects unsupported voice settings before submission: %j", async (invalid) => {
    const fetchImpl = vi.fn();
    expect(
      voiceoverSchema.safeParse({
        projectId: "123e4567-e89b-12d3-a456-426614174000",
        script: "Hello",
        ...invalid,
      }).success,
    ).toBe(false);
    const api = createVibiTts({ apiKey: "test", fetchImpl });
    const input = { modelId: "test", text: "Hi", voiceId: "voice", ...invalid };
    expect(await api.createTask(input as Parameters<typeof api.createTask>[0])).toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("does not submit an empty model", async () => {
    const fetchImpl = vi.fn();
    const api = createVibiTts({ apiKey: "test-key", fetchImpl });
    expect(await api.createTask({ modelId: "  ", voiceId: "v", text: "Hello" })).toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("creates and polls a task, downloading audio without credentials", async () => {
    const calls: Array<{ url: string; init?: RequestInit | undefined }> = [];
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      if (url.includes("text-to-speech")) return reply(200, { history_id: "h1" });
      if (url.includes("/history/"))
        return reply(200, {
          status: "completed",
          result: { audio_url: "https://cdn.example/a.mp3", duration: 4 },
        });
      return new Response(new Uint8Array([73, 68, 51]), {
        status: 200,
        headers: { "content-type": "audio/mpeg" },
      });
    });
    const api = createVibiTts({ apiKey: "private-key-123456", fetchImpl: fetchImpl as never });
    expect(await api.createTask({ voiceId: "voice a", text: "hello", modelId: "eleven_v3" })).toBe(
      "h1",
    );
    expect((await api.getTask("h1")).state).toBe("completed");
    expect(await api.downloadAudio("https://cdn.example/a.mp3")).toHaveLength(3);
    expect(calls.at(-1)?.init?.headers).toBeUndefined();
  });
  it("returns pending and failed statuses", async () => {
    const api = createVibiTts({
      apiKey: "private-key-123456",
      fetchImpl: vi
        .fn()
        .mockResolvedValueOnce(reply(200, { status: "processing" }))
        .mockResolvedValueOnce(reply(200, { status: "failed" })) as never,
    });
    expect((await api.getTask("x")).state).toBe("pending");
    expect((await api.getTask("x")).state).toBe("failed");
  });
});

describe("MySandbox Suno", () => {
  it("sends only the selected mode's fields and applies provider limits", async () => {
    const fetchImpl = vi.fn().mockImplementation(async () => reply(202, { task_id: "id" }));
    const api = createMySandboxSuno({ apiKey: "test", fetchImpl });
    const input = {
      orderId: "order-1234",
      model: "v6-mini",
      prompt: "p".repeat(3001),
      title: "t".repeat(101),
      tags: "a".repeat(1001),
      negativeTags: "b".repeat(1001),
      lyrics: "c".repeat(5001),
    };
    await api.submit({ ...input, mode: "simple", instrumental: false });
    await api.submit({ ...input, mode: "custom", instrumental: false });
    await api.submit({
      ...input,
      mode: "custom",
      title: "",
      tags: "",
      negativeTags: "",
      instrumental: true,
    });
    expect(fetchImpl.mock.calls.map(([, init]) => JSON.parse(init.body))).toEqual([
      { mode: "simple", model: "v6-mini", description: "p".repeat(3000), instrumental: false },
      {
        mode: "custom",
        model: "v6-mini",
        title: "t".repeat(100),
        tags: "a".repeat(1000),
        negative_tags: "b".repeat(1000),
        instrumental: false,
        lyrics: "c".repeat(5000),
      },
      { mode: "custom", model: "v6-mini", tags: "p".repeat(1000), instrumental: true },
    ]);
  });
  it("enforces music input limits and keeps inactive lyrics out of saved preferences", () => {
    const data = {
      projectId: "123e4567-e89b-12d3-a456-426614174000",
      prompt: "p".repeat(3000),
      mode: "custom",
      instrumental: false,
      title: "t".repeat(80),
      tags: "a".repeat(1000),
      negativeTags: "b".repeat(1000),
      lyrics: "c".repeat(5000),
    };
    expect(bgmSchema.parse(data)).toEqual(data);
    for (const key of ["prompt", "title", "tags", "negativeTags", "lyrics"] as const) {
      expect(bgmSchema.safeParse({ ...data, [key]: data[key] + "x" }).success).toBe(false);
    }
    for (const patch of [
      { mode: "invalid" },
      { mode: "simple" },
      { instrumental: true },
      { instrumental: undefined },
    ]) {
      expect(bgmSchema.safeParse({ ...data, ...patch }).success).toBe(false);
    }
    expect(
      audioPreferences.parse({ musicSettings: data, instrumental: true, musicTrace: ["private"] }),
    ).toEqual({
      instrumental: true,
      musicSettings: {
        mode: "custom",
        title: data.title,
        tags: data.tags,
        negativeTags: data.negativeTags,
      },
    });
  });
  it("submits simple instrumental with only documented fields and polls completed", async () => {
    const calls: Array<{ url: string; init?: RequestInit | undefined }> = [];
    const send = vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      return url.endsWith("/generate")
        ? reply(202, { task_id: "t1" })
        : reply(200, {
            status: "partial",
            clips: [{ audio_url: "https://cdn.example/music.mp3" }],
          });
    });
    const api = createMySandboxSuno({ apiKey: "secret", fetchImpl: send as never });
    expect(
      await api.submit({ orderId: "order-1234", prompt: "calm strings", model: "v6-mini" }),
    ).toEqual({ state: "accepted", taskId: "t1" });
    expect((await api.poll("t1")).state).toBe("completed");
    const body = JSON.parse(String(calls[0]?.init?.body));
    expect(body).toEqual({
      mode: "simple",
      model: "v6-mini",
      description: "calm strings",
      instrumental: true,
    });
    expect(body).not.toHaveProperty("wait");
    expect(body).not.toHaveProperty("lyrics");
  });
  it.each([400, 401, 402, 403, 415, 422, 429, 503])(
    "marks %i as fallback-eligible",
    async (status) => {
      const api = createMySandboxSuno({
        apiKey: "secret",
        fetchImpl: vi.fn().mockResolvedValue(reply(status, {})) as never,
      });
      expect(await api.submit({ orderId: "order-1234", prompt: "x", model: "v6-mini" })).toEqual({
        state: "failed",
        fallbackEligible: true,
      });
    },
  );
  it("treats 409 and submission_unknown as uncertain; never adds auth on CDN", async () => {
    const send = vi
      .fn()
      .mockResolvedValueOnce(reply(409, {}))
      .mockResolvedValueOnce(reply(200, { status: "submission_unknown" }))
      .mockResolvedValueOnce(
        new Response(new Uint8Array([1]), {
          status: 200,
          headers: { "content-type": "audio/mpeg" },
        }),
      );
    const api = createMySandboxSuno({ apiKey: "secret", fetchImpl: send as never });
    expect((await api.submit({ orderId: "order-1234", prompt: "x", model: "v6-mini" })).state).toBe(
      "uncertain",
    );
    expect((await api.poll("x")).state).toBe("uncertain");
    await api.downloadAudio("https://cdn.example/a.mp3");
    expect(send.mock.calls[2]?.[1]?.headers).toBeUndefined();
  });
});

describe("TopAPI music", () => {
  it("checks support, submits and reads audio_urls/tracks", async () => {
    const send = vi
      .fn()
      .mockResolvedValueOnce(reply(202, { job_id: "j1" }))
      .mockResolvedValueOnce(
        reply(200, { status: "completed", audio_urls: ["https://cdn.example/a.mp3"] }),
      )
      .mockResolvedValueOnce(
        reply(200, { status: "completed", tracks: [{ url: "https://cdn.example/b.mp3" }] }),
      );
    const api = createTopApi({ apiKey: "secret", fetchImpl: send as never });
    expect(api.checkMusicSupport({ availability: { music: true } })).toBe(true);
    expect(
      (
        await api.generateMusic({
          idempotencyKey: "123e4567-e89b-12d3-a456-426614174000",
          prompt: "instrumental",
          instrumental: true,
        })
      ).kind,
    ).toBe("accepted");
    expect((await api.getMusicJob("j1")).state).toBe("completed");
    expect((await api.getMusicJob("j2")).state).toBe("completed");
  });
});

const routerMocks = vi.hoisted(() => ({
  load: vi.fn(),
  change: vi.fn(),
  vault: vi.fn(),
  put: vi.fn(),
  guard: vi.fn(),
}));
vi.mock("../lib/server/harness-rate-guard.server", () => ({
  reserveHarnessAttempt: routerMocks.guard,
}));
vi.mock("../lib/server/editor-project.server", () => ({
  loadProject: routerMocks.load,
  changeProject: routerMocks.change,
}));
vi.mock("../lib/server/vault-rpc.server", () => ({ vaultRpc: routerMocks.vault }));
vi.mock("../lib/server/env.server", () => ({ r2Env: () => ({}) }));
vi.mock("../lib/server/r2.server", () => ({ r2Put: routerMocks.put }));
vi.mock("../lib/server/vault-secrets.server", () => ({
  resolveProviderKey: async () => "top-key",
}));

const id3 = () => new Uint8Array([73, 68, 51, 4]);
describe("safe audio download", () => {
  it.each([
    "http://cdn.example/a",
    "https://user:password@cdn.example/a",
    "https://cdn.example:444/a",
    "https://127.0.0.1/a",
    "https://2130706433/a",
    "https://[::1]/a",
    "https://localhost/a",
    "https://localhost./a",
    "https://service.local./a",
    "https://service.internal./a",
    "https://service.lan./a",
    "https://service.home./a",
    "https://service.internal/a",
    "https://service.local/a",
    "https://service.lan/a",
    "https://service.home/a",
    "https://service/a",
  ])("rejects unsafe source %s before fetching", async (url) => {
    const send = vi.fn();
    expect(await fetchSafeAudio(url, { fetchImpl: send })).toBeNull();
    expect(send).not.toHaveBeenCalled();
  });
  it.each([
    "https://127.0.0.1/a",
    "https://private.internal/a",
    "https://cdn.example:444/a",
    "http://cdn.example/a",
    "https://u:p@cdn.example/a",
  ])("revalidates redirects to %s", async (location) => {
    const send = vi
      .fn()
      .mockResolvedValue(new Response(null, { status: 302, headers: { location } }));
    expect(await fetchSafeAudio("https://cdn.example/a", { fetchImpl: send })).toBeNull();
    expect(send).toHaveBeenCalledTimes(1);
  });
  it("follows at most two redirects, omitting credentials on every hop", async () => {
    const send = vi
      .fn()
      .mockImplementationOnce(
        async () => new Response(null, { status: 302, headers: { location: "/b" } }),
      )
      .mockImplementationOnce(
        async () =>
          new Response(null, { status: 307, headers: { location: "https://other.example/c" } }),
      )
      .mockImplementationOnce(async () => new Response(id3()));
    expect(
      Array.from((await fetchSafeAudio("https://cdn.example/a", { fetchImpl: send })) ?? []),
    ).toEqual(Array.from(id3()));
    for (const [, init] of send.mock.calls) {
      expect(init).toMatchObject({ redirect: "manual", credentials: "omit" });
      expect(init.headers).toBeUndefined();
    }
    send
      .mockReset()
      .mockImplementation(
        async () => new Response(null, { status: 302, headers: { location: "/loop" } }),
      );
    expect(await fetchSafeAudio("https://cdn.example/a", { fetchImpl: send })).toBeNull();
    expect(send).toHaveBeenCalledTimes(3);
  });
  it.each([
    id3(),
    new Uint8Array([255, 251, 144, 0]),
    new TextEncoder().encode("RIFF1234WAVE"),
    new TextEncoder().encode("OggS"),
    new TextEncoder().encode("fLaC"),
    new TextEncoder().encode("0000ftypM4A "),
  ])("accepts recognized bytes regardless of content-type", async (bytes) => {
    const result = await fetchSafeAudio("https://cdn.example/a", {
      fetchImpl: async () =>
        new Response(bytes, { headers: { "content-type": "application/octet-stream" } }),
    });
    expect(result).not.toBeNull();
    expect(Array.from(result ?? [])).toEqual(Array.from(bytes));
  });
  it.each(["", "<html>not audio</html>", "RIFF1234WEBP", "random"])(
    "rejects mislabeled audio %s",
    async (body) => {
      expect(
        await fetchSafeAudio("https://cdn.example/a", {
          fetchImpl: async () => new Response(body, { headers: { "content-type": "audio/mpeg" } }),
        }),
      ).toBeNull();
    },
  );
  it("caps declared sizes at 50 MiB even when callers ask for more", async () => {
    const cancel = vi.fn();
    const body = new ReadableStream({ cancel });
    expect(
      await fetchSafeAudio("https://cdn.example/a", {
        maxBytes: AUDIO_MAX_BYTES * 2,
        fetchImpl: async () =>
          new Response(body, { headers: { "content-length": String(AUDIO_MAX_BYTES + 1) } }),
      }),
    ).toBeNull();
    expect(cancel).toHaveBeenCalled();
  });
  it("cancels an oversized streaming body with missing or false content length", async () => {
    for (const headers of [{}, { "content-length": "1" }]) {
      const cancel = vi.fn();
      const body = new ReadableStream({
        pull(c) {
          c.enqueue(id3());
        },
        cancel,
      });
      expect(
        await fetchSafeAudio("https://cdn.example/a", {
          maxBytes: 5,
          fetchImpl: async () => new Response(body, { headers }),
        }),
      ).toBeNull();
      expect(cancel).toHaveBeenCalled();
    }
  });
  it("returns null on network and body read failures", async () => {
    expect(
      await fetchSafeAudio("https://cdn.example/a", {
        fetchImpl: async () => {
          throw Error("network");
        },
      }),
    ).toBeNull();
    expect(
      await fetchSafeAudio("https://cdn.example/a", {
        fetchImpl: async () =>
          new Response(
            new ReadableStream({
              start(c) {
                c.error(Error("broken"));
              },
            }),
          ),
      }),
    ).toBeNull();
  });
  it("keeps a timeout active while streaming", async () => {
    vi.useFakeTimers();
    try {
      const pending = fetchSafeAudio("https://cdn.example/a", {
        timeoutMs: 5,
        fetchImpl: async (_, init) =>
          new Response(
            new ReadableStream({
              start(c) {
                init!.signal!.addEventListener("abort", () => c.error(Error("timeout")));
              },
            }),
          ),
      });
      await vi.advanceTimersByTimeAsync(6);
      expect(await pending).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("music routing fail closed and CAS", () => {
  beforeEach(() => {
    routerMocks.guard.mockResolvedValue({ ok: true });
    routerMocks.load.mockResolvedValue({ id: "p", user_id: "u", harness_meta: {} });
    routerMocks.change.mockResolvedValue({ id: "p" });
    routerMocks.put.mockResolvedValue(true);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    vi.clearAllMocks();
  });
  it.each(["suspended", "rate_limited", "unavailable", "unauthorized"])(
    "blocks %s before any paid music dispatch",
    async (code) => {
      routerMocks.guard.mockResolvedValue({ ok: false, code });
      const send = vi.fn();
      vi.stubGlobal("fetch", send);
      expect(await generateProjectBgm("u", "p", "instrumental")).toEqual({ ok: false, code });
      expect(routerMocks.guard).toHaveBeenCalledWith("u", "bgm");
      expect(routerMocks.vault).not.toHaveBeenCalled();
      expect(send).not.toHaveBeenCalled();
      expect(routerMocks.put).not.toHaveBeenCalled();
    },
  );
  const configure = (primary: string) =>
    routerMocks.vault.mockResolvedValue({
      music_primary: primary,
      music_fallback_enabled: true,
      mysandbox_suno: { enabled: true, secret: "s" },
    });
  it.each([true, false])(
    "preserves custom style on definite fallback (instrumental: %s)",
    async (instrumental) => {
      configure("mysandbox_suno");
      const send = vi
        .fn()
        .mockResolvedValueOnce(reply(422, {}))
        .mockResolvedValueOnce(reply(409, {}));
      vi.stubGlobal("fetch", send);
      const options = {
        mode: "custom" as const,
        title: "Rain",
        tags: instrumental ? "" : "Jazz",
        negativeTags: "brass",
        lyrics: "la".repeat(2000),
      };
      expect(await generateProjectBgm("u", "p", "Folk", instrumental, options)).toEqual({
        ok: false,
        code: "pending_review",
      });
      expect(send).toHaveBeenCalledTimes(2);
      expect(JSON.parse(send.mock.calls[1]![1].body)).toEqual({
        title: "Rain",
        instrumental,
        makeInstrumental: instrumental,
        prompt: instrumental
          ? "Folk\n\nAvoid: brass"
          : ("Jazz\n\nAvoid: brass\n\n" + options.lyrics).slice(0, 3000),
      });
    },
  );
  it.each(["mysandbox_suno", "topapi"])(
    "saves full music preferences with %s audio in the same CAS",
    async (primary) => {
      configure(primary);
      const prompt = "p".repeat(3000);
      const options = {
        mode: "custom" as const,
        title: "Rain",
        tags: "Jazz",
        negativeTags: "brass",
        lyrics: "la",
      };
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string, init?: RequestInit) =>
          init?.method === "POST"
            ? reply(202, { task_id: "t", job_id: "j" })
            : url.includes("cdn.example")
              ? new Response(id3())
              : reply(200, {
                  status: "completed",
                  audio_url: "https://cdn.example/a",
                  clips: [{ audio_url: "https://cdn.example/a" }],
                }),
        ),
      );
      expect(await generateProjectBgm("u", "p", prompt, false, options)).toEqual({ ok: true });
      expect(routerMocks.change).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ id: "p" }),
        expect.objectContaining({
          bgm_prompt: prompt,
          bgm_mode: "ai",
          bgm_path: routerMocks.put.mock.calls[0]![1],
          harness_meta: expect.objectContaining({ instrumental: false, musicSettings: options }),
        }),
      );
    },
  );
  it.each(["mysandbox_suno", "topapi"])(
    "holds exhausted pending %s without fallback",
    async (primary) => {
      configure(primary);
      vi.useFakeTimers();
      const send = vi.fn(async (url: string, init?: RequestInit) =>
        init?.method === "POST"
          ? reply(202, { task_id: "task", job_id: "job" })
          : reply(200, { status: "processing" }),
      );
      vi.stubGlobal("fetch", send);
      const work = generateProjectBgm("u", "p", "original");
      await vi.runAllTimersAsync();
      expect(await work).toEqual({ ok: false, code: "pending_review" });
      expect(send.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1);
    },
  );
  it.each(["mysandbox_suno", "topapi"])(
    "does not fallback from ambiguous %s submission responses",
    async (primary) => {
      configure(primary);
      for (const status of [409, 408, 404, 500, 502, 504, 302]) {
        const send = vi.fn(async () => reply(status, {}));
        vi.stubGlobal("fetch", send);
        expect(await generateProjectBgm("u", "p", "original")).toEqual({
          ok: false,
          code: "pending_review",
        });
        expect(send).toHaveBeenCalledTimes(1);
      }
    },
  );
  it.each(["mysandbox_suno", "topapi"])(
    "does not fallback from %s network failures or timeouts",
    async (primary) => {
      configure(primary);
      const send = vi.fn(async () => {
        throw Error("network");
      });
      vi.stubGlobal("fetch", send);
      expect(await generateProjectBgm("u", "p", "original")).toEqual({
        ok: false,
        code: "pending_review",
      });
      expect(send).toHaveBeenCalledTimes(1);
      vi.useFakeTimers();
      send.mockImplementation(
        async (_input?: unknown, init?: RequestInit) =>
          new Promise((_resolve, reject) =>
            init!.signal!.addEventListener("abort", () => reject(Error("timeout"))),
          ),
      );
      const pending = generateProjectBgm("u", "p", "original");
      await vi.runAllTimersAsync();
      expect(await pending).toEqual({ ok: false, code: "pending_review" });
      expect(send).toHaveBeenCalledTimes(2);
    },
  );
  it.each(["mysandbox_suno", "topapi"])(
    "allows only definite HTTP rejections to fallback from %s",
    async (primary) => {
      configure(primary);
      for (const status of [400, 401, 402, 403, 415, 422, 429, 503]) {
        const send = vi.fn(async () => reply(status, {}));
        vi.stubGlobal("fetch", send);
        expect(await generateProjectBgm("u", "p", "original")).toEqual({
          ok: false,
          code: "unavailable",
        });
        expect(send).toHaveBeenCalledTimes(2);
      }
    },
  );
  it.each(["mysandbox_suno", "topapi"])(
    "holds malformed accepted %s responses without fallback",
    async (primary) => {
      configure(primary);
      const send = vi.fn(async () => reply(202, {}));
      vi.stubGlobal("fetch", send);
      expect(await generateProjectBgm("u", "p", "original")).toEqual({
        ok: false,
        code: "pending_review",
      });
      expect(send).toHaveBeenCalledTimes(1);
    },
  );
  it.each(["mysandbox_suno", "topapi"])(
    "holds unknown %s polls and reports CAS conflicts",
    async (primary) => {
      configure(primary);
      routerMocks.change.mockResolvedValueOnce(null);
      const send = vi.fn(async (_url: string, init?: RequestInit) =>
        init?.method === "POST"
          ? reply(202, { task_id: "t", job_id: "j" })
          : reply(200, { status: "unexpected" }),
      );
      vi.stubGlobal("fetch", send);
      expect(await generateProjectBgm("u", "p", "original")).toEqual({
        ok: false,
        code: "conflict",
      });
      expect(send).toHaveBeenCalledTimes(2);
    },
  );
  it.each(["mysandbox_suno", "topapi"])(
    "does not regenerate after completed %s audio fails validation",
    async (primary) => {
      configure(primary);
      const send = vi.fn(async (url: string, init?: RequestInit) =>
        init?.method === "POST"
          ? reply(202, { task_id: "t", job_id: "j" })
          : url.includes("cdn.example")
            ? new Response("<html>not audio</html>")
            : reply(200, {
                status: "completed",
                audio_url: "https://cdn.example/a",
                clips: [{ audio_url: "https://cdn.example/a" }],
              }),
      );
      vi.stubGlobal("fetch", send);
      expect(await generateProjectBgm("u", "p", "original")).toEqual({
        ok: false,
        code: "pending_review",
      });
      expect(send.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1);
      expect(routerMocks.put).not.toHaveBeenCalled();
    },
  );
  it.each(["mysandbox_suno", "topapi"])(
    "uses unique keys and reports CAS conflicts for %s",
    async (primary) => {
      configure(primary);
      vi.stubGlobal(
        "fetch",
        vi.fn(async (_url: string, init?: RequestInit) =>
          init?.method === "POST"
            ? reply(202, { task_id: "t", job_id: "j" })
            : _url.includes("cdn.example")
              ? new Response(id3())
              : reply(200, {
                  status: "completed",
                  audio_url: "https://cdn.example/a",
                  clips: [{ audio_url: "https://cdn.example/a" }],
                }),
        ),
      );
      expect(await generateProjectBgm("u", "p", "original")).toEqual({ ok: true });
      routerMocks.change.mockResolvedValueOnce(null);
      expect(await generateProjectBgm("u", "p", "original")).toEqual({
        ok: false,
        code: "conflict",
      });
      const paths = routerMocks.put.mock.calls.map((call) => call[1]);
      expect(paths[0]).not.toBe(paths[1]);
      expect(paths[0]).toMatch(/^u\/editor\/p\/bgm-[0-9a-f-]{36}\.mp3$/);
    },
  );
});

describe("audio connection-time DNS guard", () => {
  it.each([
    "0.0.0.0",
    "10.1.2.3",
    "100.64.1.1",
    "127.0.0.1",
    "169.254.169.254",
    "172.16.1.1",
    "192.0.0.1",
    "192.168.1.1",
    "192.0.2.1",
    "198.18.0.1",
    "198.51.100.1",
    "203.0.113.1",
    "224.0.0.1",
    "255.255.255.255",
    "::",
    "::1",
    "::ffff:127.0.0.1",
    "::ffff:8.8.8.8",
    "64:ff9b::7f00:1",
    "fc00::1",
    "fe80::1",
    "ff02::1",
    "2001:db8::1",
    "2002:7f00:1::",
    "3fff::1",
    "invalid",
  ])("rejects nonpublic address %s", (address) => {
    expect(isPublicAudioAddress(address)).toBe(false);
  });
  it.each(["8.8.8.8", "1.1.1.1", "2606:4700:4700::1111", "2001:4860:4860::8888"])(
    "accepts public address %s",
    (address) => {
      expect(isPublicAudioAddress(address)).toBe(true);
    },
  );
  it("rejects all-private and mixed DNS answers at the socket lookup", () => {
    for (const addresses of [
      [{ address: "127.0.0.1", family: 4 }],
      [
        { address: "8.8.8.8", family: 4 },
        { address: "10.0.0.1", family: 4 },
      ],
      [
        { address: "2606:4700:4700::1111", family: 6 },
        { address: "::1", family: 6 },
      ],
      [{ address: "8.8.8.8", family: 6 }],
      [],
    ]) {
      const lookup = createAudioLookup((_hostname, done) => done(null, addresses));
      const done = vi.fn();
      lookup("public-looking.example", { all: true }, done);
      expect(done).toHaveBeenCalledWith(expect.any(Error), []);
    }
  });
  it("pins exact public answers without a second resolution and rejects later rebinding", () => {
    const publicAddresses = [
      { address: "8.8.8.8", family: 4 },
      { address: "2606:4700:4700::1111", family: 6 },
    ];
    const resolve = vi
      .fn()
      .mockImplementationOnce((_hostname, done) => done(null, publicAddresses))
      .mockImplementationOnce((_hostname, done) =>
        done(null, [{ address: "127.0.0.1", family: 4 }]),
      );
    const lookup = createAudioLookup(resolve);
    const done = vi.fn();
    lookup("cdn.example", { all: true }, done);
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(done).toHaveBeenLastCalledWith(null, publicAddresses);
    lookup("cdn.example", {}, done);
    expect(done).toHaveBeenLastCalledWith(expect.any(Error), []);
    expect(resolve).toHaveBeenCalledTimes(2);
  });
  it("passes the validated single address to sockets and propagates DNS failure", () => {
    const lookup = createAudioLookup((_hostname, done) =>
      done(null, [{ address: "1.1.1.1", family: 4 }]),
    );
    const done = vi.fn();
    lookup("cdn.example", {}, done);
    expect(done).toHaveBeenCalledWith(null, "1.1.1.1", 4);
    const error = Error("DNS unavailable");
    createAudioLookup((_hostname, cb) => cb(error, []))("cdn.example", {}, done);
    expect(done).toHaveBeenLastCalledWith(error, []);
  });
  it("uses a guarded dispatcher for production requests and redirects without rewriting TLS hostnames", async () => {
    const send = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(null, { status: 302, headers: { location: "https://second.example/audio" } }),
      )
      .mockResolvedValueOnce(new Response(id3()));
    vi.stubGlobal("fetch", send);
    try {
      expect(Array.from((await fetchSafeAudio("https://cdn.example/audio")) ?? [])).toEqual(
        Array.from(id3()),
      );
      expect(send.mock.calls.map(([url]) => url)).toEqual([
        "https://cdn.example/audio",
        "https://second.example/audio",
      ]);
      for (const [, init] of send.mock.calls) expect(init.dispatcher).toBeDefined();
      expect(send.mock.calls[0]![1].dispatcher).toBe(send.mock.calls[1]![1].dispatcher);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
