import { describe, expect, it } from "vitest";
import { flowSandboxEnv } from "@/lib/server/env.server";
import { createFlowClient, parseFlowMedia, parseModelIds } from "@/lib/server/flow2api.server";
import type { FetchLike } from "@/lib/server/http.server";
import { checkMediaUrl, downloadMedia, sniffMime } from "@/lib/server/media.server";
import {
  buildImageBody,
  buildVideoBody,
  checkImageSupport,
  checkVideoSupport,
  createTopApi,
  pollDelayMs,
  readJobStatus,
} from "@/lib/server/topapi.server";

const JOB_ID = "5d1f6c0a-7b1e-4c2d-9a3f-0e1d2c3b4a59";

interface Call {
  url: string;
  init: RequestInit | undefined;
}
function fakeFetch(handler: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const fetchImpl: FetchLike = async (url, init) => {
    calls.push({ url, init });
    return handler(url, init);
  };
  return { fetchImpl, calls };
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

describe("TopAPI image requests", () => {
  it("builds the documented chatgpt body", () => {
    expect(
      buildImageBody({ prompt: "p", service: "chatgpt", quality: "medium", aspectRatio: "16:9" }),
    ).toEqual({
      prompt: "p",
      service: "chatgpt",
      quality: "medium",
      aspectRatio: "16:9",
    });
  });
  it("builds the documented grok body with imageQuality", () => {
    expect(
      buildImageBody({ prompt: "p", service: "grok", quality: "plus", aspectRatio: "4:3" }),
    ).toEqual({
      prompt: "p",
      service: "grok",
      imageQuality: "plus",
      aspectRatio: "4:3",
    });
  });
  it("refuses combinations and shapes that aren't offered", () => {
    expect(
      buildImageBody({ prompt: "p", service: "chatgpt", quality: "high", aspectRatio: "1:1" }),
    ).toBeNull();
    expect(
      buildImageBody({ prompt: "p", service: "grok", quality: "ultra", aspectRatio: "1:1" }),
    ).toBeNull();
    expect(
      buildImageBody({ prompt: "p", service: "grok", quality: "plus", aspectRatio: "21:9" }),
    ).toBeNull();
    expect(
      buildImageBody({ prompt: "p", service: "flow", quality: "medium", aspectRatio: "1:1" }),
    ).toBeNull();
  });

  it("sends the bearer key, posts once to the fixed endpoint and returns the job id", async () => {
    const { fetchImpl, calls } = fakeFetch(() => json({ job_id: "job 1/x" }));
    const api = createTopApi({ apiKey: "k-test", fetchImpl });
    const res = await api.generate({
      idempotencyKey: JOB_ID,
      prompt: "မိုး",
      service: "grok",
      quality: "medium",
      aspectRatio: "1:1",
    });
    expect(res).toEqual({ kind: "accepted", value: { jobId: "job 1/x", pollAfterMs: null } });
    expect(new Headers(calls[0]?.init?.headers).get("idempotency-key")).toBe(JOB_ID);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("https://topapi.tech/public/v1/image/generate");
    expect(new Headers(calls[0]?.init?.headers).get("authorization")).toBe("Bearer k-test");
    expect(JSON.parse(String(calls[0]?.init?.body))).toMatchObject({
      prompt: "မိုး",
      imageQuality: "medium",
    });
  });

  it("treats a timeout or a 5xx as uncertain and does not retry", async () => {
    const boom = fakeFetch(() => json({}, 502));
    expect(
      (
        await createTopApi({ apiKey: "k", fetchImpl: boom.fetchImpl }).generate({
          idempotencyKey: JOB_ID,
          prompt: "p",
          service: "grok",
          quality: "plus",
          aspectRatio: "1:1",
        })
      ).kind,
    ).toBe("uncertain");
    expect(boom.calls).toHaveLength(1);
    const hang: FetchLike = (_u, init) =>
      new Promise((_res, rej) =>
        init?.signal?.addEventListener("abort", () => rej(new Error("aborted"))),
      );
    const slow = await createTopApi({ apiKey: "k", fetchImpl: hang, timeoutMs: 20 }).generate({
      idempotencyKey: JOB_ID,
      prompt: "p",
      service: "grok",
      quality: "plus",
      aspectRatio: "1:1",
    });
    expect(slow.kind).toBe("uncertain");
  });

  it("treats a 4xx as a definite rejection", async () => {
    const { fetchImpl } = fakeFetch(() => json({ error: "bad prompt", code: "invalid" }, 400));
    const res = await createTopApi({ apiKey: "k", fetchImpl }).generate({
      idempotencyKey: JOB_ID,
      prompt: "p",
      service: "grok",
      quality: "plus",
      aspectRatio: "1:1",
    });
    expect(res).toEqual({ kind: "rejected", code: "invalid", message: "bad prompt" });
  });

  it("polls the fixed job URL with the id encoded and reads results", async () => {
    const { fetchImpl, calls } = fakeFetch(() =>
      json({ status: "completed", result: { imageUrl: "https://cdn.topapi.tech/a.png" } }),
    );
    const api = createTopApi({ apiKey: "k", fetchImpl });
    expect(await api.getJob("../admin?x=1")).toEqual({
      state: "completed",
      imageUrl: "https://cdn.topapi.tech/a.png",
    });
    expect(calls[0]?.url).toBe("https://topapi.tech/public/v1/jobs/..%2Fadmin%3Fx%3D1");

    const failed = fakeFetch(() =>
      json({ status: "failed", result: { error: "blocked", code: "policy", retryable: false } }),
    );
    expect(await createTopApi({ apiKey: "k", fetchImpl: failed.fetchImpl }).getJob("j")).toEqual({
      state: "failed",
      code: "policy",
      message: "blocked",
      retryable: false,
    });
    const pending = fakeFetch(() => json({ status: "processing" }));
    expect(
      (await createTopApi({ apiKey: "k", fetchImpl: pending.fetchImpl }).getJob("j")).state,
    ).toBe("pending");
    const down = fakeFetch(() => json({}, 503));
    expect((await createTopApi({ apiKey: "k", fetchImpl: down.fetchImpl }).getJob("j")).state).toBe(
      "unknown",
    );
  });

  it("only accepts a service and quality the model list actually names", () => {
    const catalog = {
      data: [
        { service: "grok", type: "image", imageQualities: ["standard", "medium"] },
        { service: "chatgpt", type: "image", qualities: [{ id: "medium" }] },
      ],
    };
    expect(checkImageSupport(catalog, "grok", "medium")).toBe("supported");
    expect(checkImageSupport(catalog, "chatgpt", "medium")).toBe("supported");
    expect(checkImageSupport(catalog, "grok", "quality")).toBe("quality_missing");
    expect(
      checkImageSupport(
        { data: [{ service: "grok", type: "video", qualities: ["medium"] }] },
        "grok",
        "medium",
      ),
    ).toBe("service_missing");
    expect(checkImageSupport({}, "grok", "medium")).toBe("service_missing");
  });
});

describe("Flow2API video requests", () => {
  it("lists only allowlisted models the gateway reports", async () => {
    const { fetchImpl, calls } = fakeFetch(() =>
      json({
        models: [
          { name: "models/veo-3.1-fast" },
          { name: "models/secret-admin-model" },
          { name: "models/omni-1.2-flash" },
        ],
      }),
    );
    const client = createFlowClient({
      baseUrl: "https://gw.example.com",
      apiKey: "scoped",
      fetchImpl,
    });
    expect(await client.listModels()).toEqual({
      ok: true,
      models: ["veo-3.1-fast", "omni-1.2-flash"],
    });
    expect(calls[0]?.url).toBe("https://gw.example.com/v1/models");
    expect(parseModelIds({ data: [{ id: "veo-3.1-lite" }] })).toEqual(["veo-3.1-lite"]);
  });

  it("posts exactly the documented body with the scoped bearer", async () => {
    const { fetchImpl, calls } = fakeFetch(() =>
      json({
        candidates: [
          { content: { parts: [{ inlineData: { mimeType: "video/mp4", data: "AAAA" } }] } },
        ],
      }),
    );
    const client = createFlowClient({
      baseUrl: "https://gw.example.com",
      apiKey: "scoped",
      fetchImpl,
    });
    const res = await client.generate("veo-3.1-quality", "a wave");
    expect(res).toEqual({
      kind: "accepted",
      value: { type: "inline", mime: "video/mp4", base64: "AAAA" },
    });
    expect(calls[0]?.url).toBe(
      "https://gw.example.com/v1beta/models/veo-3.1-quality:generateContent",
    );
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({
      contents: [{ parts: [{ text: "a wave" }] }],
    });
    expect(new Headers(calls[0]?.init?.headers).get("authorization")).toBe("Bearer scoped");
  });

  it("never calls the gateway for a model outside the allowlist", async () => {
    const { fetchImpl, calls } = fakeFetch(() => json({}));
    const res = await createFlowClient({
      baseUrl: "https://gw.example.com",
      apiKey: "s",
      fetchImpl,
    }).generate("veo-2/../../admin", "x");
    expect(res.kind).toBe("rejected");
    expect(calls).toHaveLength(0);
  });

  it("reports an unrecognised 2xx answer instead of inventing a result", async () => {
    const { fetchImpl } = fakeFetch(() =>
      json({ candidates: [{ content: { parts: [{ text: "sorry" }] } }] }),
    );
    expect(
      (
        await createFlowClient({
          baseUrl: "https://gw.example.com",
          apiKey: "s",
          fetchImpl,
        }).generate("veo-3.1-lite", "x")
      ).kind,
    ).toBe("unrecognized");
    expect(
      parseFlowMedia({
        candidates: [{ content: { parts: [{ text: "done: https://gw.example.com/v/1.mp4" }] } }],
      }),
    ).toEqual({ type: "url", url: "https://gw.example.com/v/1.mp4" });
  });

  it("works with the gateway contract: model objects, a file link or a link in text, and only those two endpoints", async () => {
    const { fetchImpl, calls } = fakeFetch((url) =>
      url.endsWith("/v1/models")
        ? json({
            object: "list",
            data: [
              { id: "veo-3.1-lite", object: "model" },
              { id: "veo-3.1-quality", object: "model" },
              { id: "gemini-pro", object: "model" },
            ],
          })
        : json({
            candidates: [
              {
                content: {
                  parts: [
                    { text: "Your video is ready." },
                    {
                      fileData: {
                        mimeType: "video/mp4",
                        fileUri: "https://gw.example.com/files/a.mp4",
                      },
                    },
                  ],
                },
              },
            ],
          }),
    );
    const client = createFlowClient({
      baseUrl: "https://gw.example.com",
      apiKey: "scoped",
      fetchImpl,
    });
    expect(await client.listModels()).toEqual({
      ok: true,
      models: ["veo-3.1-lite", "veo-3.1-quality"],
    });
    expect(new Headers(calls[0]?.init?.headers).get("authorization")).toBe("Bearer scoped");
    expect(await client.generate("veo-3.1-lite", "x")).toEqual({
      kind: "accepted",
      value: { type: "url", url: "https://gw.example.com/files/a.mp4" },
    });
    expect(calls.map((c) => new URL(c.url).pathname)).toEqual([
      "/v1/models",
      "/v1beta/models/veo-3.1-lite:generateContent",
    ]);
    expect(calls.some((c) => c.url.includes("health"))).toBe(false);

    const text = (t: string) =>
      parseFlowMedia({ candidates: [{ content: { parts: [{ text: t }] } }] });
    expect(text("Done. Watch it here: https://gw.example.com/v/2.mp4.")).toEqual({
      type: "url",
      url: "https://gw.example.com/v/2.mp4",
    });
    expect(text("![video](https://gw.example.com/v/3.mp4?sig=ab)")).toEqual({
      type: "url",
      url: "https://gw.example.com/v/3.mp4?sig=ab",
    });
    expect(text("http://gw.example.com/v/4.mp4")).toBeNull();
  });

  it("treats a refused model list as an unhealthy sandbox", async () => {
    const { fetchImpl } = fakeFetch(() => json({ error: "unauthorized" }, 401));
    expect(
      await createFlowClient({
        baseUrl: "https://gw.example.com",
        apiKey: "bad",
        fetchImpl,
      }).listModels(),
    ).toEqual({ ok: false, message: "HTTP 401" });
  });

  it("fails closed when a sandbox's server settings are missing or unsafe", () => {
    expect(flowSandboxEnv("NOPE")).toBeNull();
    process.env["FLOW2API_URL_T1"] = "http://insecure.example.com";
    process.env["FLOW2API_KEY_T1"] = "k";
    expect(flowSandboxEnv("T1")).toBeNull();
    process.env["FLOW2API_URL_T1"] = "https://gw.example.com/base/";
    expect(flowSandboxEnv("T1")).toEqual({
      baseUrl: "https://gw.example.com/base",
      apiKey: "k",
      host: "gw.example.com",
    });
    expect(flowSandboxEnv("t1;drop")).toBeNull();
    delete process.env["FLOW2API_URL_T1"];
    delete process.env["FLOW2API_KEY_T1"];
  });
});

describe("untrusted result URLs", () => {
  const hosts = ["topapi.tech"];
  it("accepts https on an allowlisted host or its sub-domains only", () => {
    expect(checkMediaUrl("https://cdn.topapi.tech/a.png", hosts).ok).toBe(true);
    expect(checkMediaUrl("https://topapi.tech/a.png", hosts).ok).toBe(true);
    for (const bad of [
      "http://cdn.topapi.tech/a.png",
      "https://evil.com/a.png",
      "https://topapi.tech.evil.com/a.png",
      "https://eviltopapi.tech/a.png",
      "https://169.254.169.254/latest",
      "https://localhost/a.png",
      "https://user:pw@topapi.tech/a.png",
      "https://topapi.tech:8443/a.png",
      "file:///etc/passwd",
      "not a url",
    ]) {
      expect(checkMediaUrl(bad, hosts).ok, bad).toBe(false);
    }
  });

  it("checks every redirect hop against the allowlist", async () => {
    const { fetchImpl, calls } = fakeFetch((url) =>
      url.includes("start")
        ? new Response(null, { status: 302, headers: { location: "https://169.254.169.254/meta" } })
        : new Response(PNG),
    );
    const res = await downloadMedia("https://cdn.topapi.tech/start", {
      allowedHosts: hosts,
      kind: "image",
      fetchImpl,
    });
    expect(res).toMatchObject({ ok: false, code: "unsafe_media_host" });
    expect(calls).toHaveLength(1);
  });

  it("stores only real image or video bytes, and sends no credentials to the media host", async () => {
    const good = fakeFetch(() => new Response(PNG));
    const res = await downloadMedia("https://cdn.topapi.tech/a", {
      allowedHosts: hosts,
      kind: "image",
      fetchImpl: good.fetchImpl,
    });
    expect(res).toMatchObject({ ok: true, mime: "image/png" });
    expect(new Headers(good.calls[0]?.init?.headers).get("authorization")).toBeNull();
    const html = fakeFetch(() => new Response("<html>"));
    expect(
      await downloadMedia("https://cdn.topapi.tech/a", {
        allowedHosts: hosts,
        kind: "image",
        fetchImpl: html.fetchImpl,
      }),
    ).toMatchObject({ ok: false, code: "media_bad_type" });
    expect(sniffMime(new TextEncoder().encode("<svg onload=alert(1)>"))).toBeNull();
  });
});

describe("TopAPI video requests", () => {
  const ID = "0b9c1c1e-5a0e-4f4e-9d3a-2f4a6f1f0a11";
  const req = (over: Record<string, unknown> = {}) => ({
    idempotencyKey: ID,
    prompt: "မိုးရွာနေသော လမ်း",
    service: "veo",
    modelFamily: "omniFlash",
    aspectRatio: "16:9",
    inputs: { duration: 10, video_image_mode: "text" },
    ...over,
  });

  it("builds exactly the documented text-to-video body and never sends generate_audio", () => {
    expect(buildVideoBody(req())).toEqual({
      prompt: "မိုးရွာနေသော လမ်း",
      service: "veo",
      modelFamily: "omniFlash",
      duration: 10,
      aspectRatio: "16:9",
      videoImageMode: "text",
    });
    expect(
      buildVideoBody(
        req({
          aspectRatio: "9:16",
          inputs: {
            duration: 10,
            video_image_mode: "text",
            voice: "helio",
            voice_description: "calm",
          },
        }),
      ),
    ).toEqual({
      prompt: "မိုးရွာနေသော လမ်း",
      service: "veo",
      modelFamily: "omniFlash",
      duration: 10,
      aspectRatio: "9:16",
      videoImageMode: "text",
      voice: "helio",
      voice_description: "calm",
    });
  });

  it("refuses square, other lengths, other modes, unknown voices and long voice descriptions", () => {
    expect(buildVideoBody(req({ aspectRatio: "1:1" }))).toBeNull();
    expect(buildVideoBody(req({ aspectRatio: "4:3" }))).toBeNull();
    expect(buildVideoBody(req({ inputs: { duration: 5, video_image_mode: "text" } }))).toBeNull();
    expect(
      buildVideoBody(req({ inputs: { duration: 10, video_image_mode: "startFrame" } })),
    ).toBeNull();
    expect(
      buildVideoBody(req({ inputs: { duration: 10, video_image_mode: "text", voice: "nova" } })),
    ).toBeNull();
    expect(
      buildVideoBody(
        req({
          inputs: { duration: 10, video_image_mode: "text", voice_description: "x".repeat(601) },
        }),
      ),
    ).toBeNull();
    expect(buildVideoBody(req({ inputs: {} }))).toBeNull();
    expect(buildVideoBody(req({ modelFamily: "omni-1.2-flash" }))).toBeNull();
    expect(buildVideoBody(req({ service: "grok" }))).toBeNull();
  });

  it("sends images only in a documented mode with its exact count, as https links in order", () => {
    const A = "11111111-1111-4111-8111-111111111111";
    const B = "22222222-2222-4222-8222-222222222222";
    const link = (id: string) => `https://files.example.com/sign/${id}?token=t`;
    const body = (mode: string, ids: string[], images: string[] = ids.map(link)) =>
      buildVideoBody(
        req({ inputs: { duration: 10, video_image_mode: mode, images: ids }, images }),
      );
    expect(body("startFrame", [A])).toMatchObject({
      videoImageMode: "startFrame",
      images: [link(A)],
      duration: 10,
      aspectRatio: "16:9",
    });
    expect(body("startAndEnd", [B, A])).toMatchObject({
      videoImageMode: "startAndEnd",
      images: [link(B), link(A)],
    });
    expect(body("reference", [A, B])).toMatchObject({
      videoImageMode: "reference",
      images: [link(A), link(B)],
    });
    expect(body("startFrame", [A])).not.toHaveProperty("generate_audio");
    // Text never carries images; every other mode needs exactly its count.
    expect(buildVideoBody(req())).not.toHaveProperty("images");
    expect(buildVideoBody(req({ images: [link(A)] }))).toBeNull();
    expect(body("startFrame", [A, B])).toBeNull();
    expect(body("startAndEnd", [A])).toBeNull();
    expect(body("startAndEnd", [A, A])).toBeNull();
    expect(body("reference", [])).toBeNull();
    expect(
      body(
        "reference",
        ["1", "2", "3", "4", "5", "6"].map((n) => `${n}1111111-1111-4111-8111-111111111111`),
      ),
    ).toBeNull();
    expect(body("morph", [A])).toBeNull();
    // The links must match the stored ids one for one and be https; an outside address is never a stored id.
    expect(body("startFrame", [A], [])).toBeNull();
    expect(body("startFrame", [A], [link(A), link(B)])).toBeNull();
    expect(body("startFrame", [A], ["http://files.example.com/a.png"])).toBeNull();
    expect(body("startFrame", [A], ["data:image/png;base64,AAAA"])).toBeNull();
    expect(
      body("startFrame", ["https://evil.example.com/a.png"], ["https://evil.example.com/a.png"]),
    ).toBeNull();
  });

  it("posts once to the fixed endpoint with the bearer and the job id as Idempotency-Key", async () => {
    const { fetchImpl, calls } = fakeFetch(
      () =>
        new Response(JSON.stringify({ job_id: "v 1/x", poll_after_ms: 8000 }), {
          status: 202,
          headers: { "X-Poll-After-Ms": "12000" },
        }),
    );
    const api = createTopApi({ apiKey: "k-test", fetchImpl });
    const out = await api.generateVideo(req());
    expect(out).toEqual({ kind: "accepted", value: { jobId: "v 1/x", pollAfterMs: 12000 } });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("https://topapi.tech/public/v1/video/generate");
    const headers = new Headers(calls[0]?.init?.headers);
    expect(headers.get("Authorization")).toBe("Bearer k-test");
    expect(headers.get("Idempotency-Key")).toBe(ID);
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual(buildVideoBody(req()));
  });

  it("calls nothing for settings it doesn't offer or a key that isn't the job's UUID", async () => {
    const { fetchImpl, calls } = fakeFetch(() => json({ job_id: "x" }));
    const api = createTopApi({ apiKey: "k", fetchImpl });
    expect((await api.generateVideo(req({ aspectRatio: "1:1" }))).kind).toBe("rejected");
    expect((await api.generateVideo(req({ idempotencyKey: "not-a-uuid" }))).kind).toBe("rejected");
    expect(calls).toHaveLength(0);
  });

  it("treats a timeout, a 5xx and a 409 in progress as uncertain, without a second request", async () => {
    for (const status of [409, 500, 503]) {
      const { fetchImpl, calls } = fakeFetch(() => json({ error: "in progress" }, status));
      expect((await createTopApi({ apiKey: "k", fetchImpl }).generateVideo(req())).kind).toBe(
        "uncertain",
      );
      expect(calls).toHaveLength(1);
    }
    const slow = fakeFetch(
      (_u, init) =>
        new Promise<Response>((_res, rej) =>
          init?.signal?.addEventListener("abort", () => rej(new Error("aborted"))),
        ),
    );
    expect(
      (
        await createTopApi({ apiKey: "k", fetchImpl: slow.fetchImpl, timeoutMs: 10 }).generateVideo(
          req(),
        )
      ).kind,
    ).toBe("uncertain");
    expect(slow.calls).toHaveLength(1);
    const no = fakeFetch(() => json({ error: { code: "invalid_ratio", message: "nope" } }, 422));
    expect(
      await createTopApi({ apiKey: "k", fetchImpl: no.fetchImpl }).generateVideo(req()),
    ).toEqual({ kind: "rejected", code: "invalid_ratio", message: "nope" });
  });

  it("polls the fixed job URL and reads both video link spellings, statuses and waiting hints", async () => {
    let body: unknown = { status: "queued", poll_after_ms: 7000 };
    let status = 200;
    let headers: Record<string, string> = {};
    const { fetchImpl, calls } = fakeFetch(
      () => new Response(JSON.stringify(body), { status, headers }),
    );
    const api = createTopApi({ apiKey: "k", fetchImpl });
    expect(await api.getVideoJob("v 1/x")).toEqual({ state: "pending", pollAfterMs: 7000 });
    expect(calls[0]?.url).toBe("https://topapi.tech/public/v1/jobs/v%201%2Fx");
    body = { data: { status: "processing" } };
    headers = { "Retry-After": "20" };
    expect(await api.getVideoJob("a")).toEqual({ state: "pending", pollAfterMs: 20000 });
    headers = {};
    body = { status: "completed", result: { videoUrl: "https://cdn.topapi.tech/a.mp4" } };
    expect(await api.getVideoJob("a")).toEqual({
      state: "completed",
      videoUrl: "https://cdn.topapi.tech/a.mp4",
    });
    body = { status: "completed", result: { video_url: "https://cdn.topapi.tech/b.mp4" } };
    expect(await api.getVideoJob("a")).toEqual({
      state: "completed",
      videoUrl: "https://cdn.topapi.tech/b.mp4",
    });
    body = { status: "failed", result: { error: "blocked", code: "policy", retryable: true } };
    expect(await api.getVideoJob("a")).toEqual({
      state: "failed",
      code: "policy",
      message: "blocked",
      retryable: true,
    });
    // Shapes we don't know are reported, never guessed at.
    body = {
      status: "completed",
      result: { imageUrl: "https://cdn.topapi.tech/a.png", url: "https://cdn.topapi.tech/a.mp4" },
    };
    expect((await api.getVideoJob("a")).state).toBe("unrecognized");
    body = { status: "archived" };
    expect((await api.getVideoJob("a")).state).toBe("unrecognized");
    body = { error: "slow down" };
    status = 429;
    headers = { "Retry-After": "30" };
    expect(await api.getVideoJob("a")).toEqual({
      state: "unknown",
      reason: "HTTP 429",
      pollAfterMs: 30000,
    });
  });

  it("reads the longest waiting hint from the body and headers", () => {
    expect(
      pollDelayMs(
        new Headers({ "X-Poll-After-Ms": "3000", "Retry-After": "9" }),
        { poll_after_ms: 5000 },
        0,
      ),
    ).toBe(9000);
    expect(pollDelayMs(new Headers(), { status: "queued" }, 0)).toBeNull();
    expect(
      pollDelayMs(new Headers({ "Retry-After": "Thu, 01 Jan 1970 00:00:10 GMT" }), null, 0),
    ).toBe(10000);
  });

  it("needs the model list to name veo and the Omni Flash family under video.byService", () => {
    expect(
      checkVideoSupport(
        { video: { byService: { veo: { modelFamilies: ["omniFlash", "veo3"] } } } },
        "veo",
        "omniFlash",
      ),
    ).toBe("supported");
    expect(
      checkVideoSupport(
        {
          data: { video: { byService: { veo: { families: { omniFlash: { durations: [10] } } } } } },
        },
        "veo",
        "omniFlash",
      ),
    ).toBe("supported");
    expect(
      checkVideoSupport(
        { video: { byService: { veo: { modelFamilies: ["veo3"] } } } },
        "veo",
        "omniFlash",
      ),
    ).toBe("family_missing");
    expect(checkVideoSupport({ video: { byService: { sora: {} } } }, "veo", "omniFlash")).toBe(
      "service_missing",
    );
    expect(
      checkVideoSupport(
        { image: { byService: { veo: { modelFamilies: ["omniFlash"] } } } },
        "veo",
        "omniFlash",
      ),
    ).toBe("service_missing");
    expect(checkVideoSupport(null, "veo", "omniFlash")).toBe("service_missing");
  });
});

// Sanitised copies of what two real jobs and the real model list returned (ids, links and
// account details replaced with made-up ones; structure and field names unchanged).
const REAL_IMAGE_DONE = {
  job_id: "img_0000000000000_fixture",
  service: "image",
  status: "completed",
  progress: null,
  result: {
    prompt: "p",
    service: "chatgpt",
    imageUrl: "https://topapi.tech/media/users/public_api/images/0f0f0f0f.png?exp=1&sig=00",
  },
  created_at: 1,
  completed_at: "2026-01-01T00:00:00.000Z",
};
const REAL_VIDEO_DONE = {
  job_id: "vid_0000000000000_fixture",
  service: "veo",
  status: "succeeded",
  progress: { step: "completed", at: "2026-01-01T00:00:00.000Z", service: "veo" },
  result: {
    video_url: "https://topapi.tech/media/users/public/videos/0f0f0f0f.mp4?exp=1&sig=00",
    video_urls: ["https://topapi.tech/media/users/public/videos/0f0f0f0f.mp4?exp=1&sig=00"],
  },
  created_at: 1,
  completed_at: "2026-01-01T00:00:00.000Z",
};
const REAL_CATALOG = {
  version: 2,
  availability: {
    version: 9,
    image: {
      services: { chatgpt: true, gemini: false, grok: true },
      grokQualities: ["plus", "standard", "medium", "quality"],
    },
    video: { services: { veo: true, grok: false }, models: { veo: ["omniFlash"], grok: [] } },
  },
  image: {
    services: ["chatgpt", "grok"],
    fields: {
      chatgpt: { quality: ["medium"], aspectRatio: ["1:1", "16:9", "9:16", "4:3"] },
      grok: {
        imageQuality: ["plus", "standard", "medium", "quality"],
        aspectRatio: ["1:1", "16:9", "9:16", "4:3"],
      },
    },
    byService: {
      chatgpt: {
        models: [
          { id: "chatgpt-image-2", provider: "chatgpt", quality: ["medium"], default: true },
        ],
      },
      grok: {
        models: [
          { id: "grok-imagine-plus", provider: "grok", quality: "plus" },
          { id: "grok-imagine-image", provider: "grok", quality: "standard" },
        ],
      },
    },
  },
  video: {
    services: ["veo"],
    models: ["omniFlash"],
    byService: {
      veo: {
        models: ["omniFlash"],
        modelFamily: { omniFlash: "omniFlash" },
        durationSeconds: { fixed: 10, allowed: [10] },
      },
    },
  },
};

describe("TopAPI answers as actually returned", () => {
  const apiFor = (body: unknown, status = 200, headers: Record<string, string> = {}) => {
    const f = fakeFetch(() => new Response(JSON.stringify(body), { status, headers }));
    return { api: createTopApi({ apiKey: "k", fetchImpl: f.fetchImpl }), calls: f.calls };
  };

  it("reads a finished image (completed + result.imageUrl) and a finished video (succeeded + result.video_url)", async () => {
    expect(await apiFor(REAL_IMAGE_DONE).api.getJob("j")).toEqual({
      state: "completed",
      imageUrl: REAL_IMAGE_DONE.result.imageUrl,
    });
    expect(await apiFor(REAL_VIDEO_DONE).api.getVideoJob("j")).toEqual({
      state: "completed",
      videoUrl: REAL_VIDEO_DONE.result.video_url,
    });
  });

  it("accepts either finishing word, either spelling, a link list and the answer wrapped in data or job", () => {
    const link = "https://topapi.tech/media/a.png";
    for (const status of ["completed", "succeeded", "SUCCESS", "done"]) {
      expect(readJobStatus({ status, result: { image_url: link } }, "image")).toEqual({
        state: "completed",
        url: link,
      });
    }
    expect(
      readJobStatus({ data: { status: "succeeded", result: { imageUrl: link } } }, "image"),
    ).toEqual({ state: "completed", url: link });
    expect(
      readJobStatus(
        { success: true, job: { status: "completed", result: { image_urls: [link] } } },
        "image",
      ),
    ).toEqual({ state: "completed", url: link });
    expect(
      readJobStatus(
        { data: { job: { status: "succeeded", videoUrl: "https://topapi.tech/v.mp4" } } },
        "video",
      ),
    ).toEqual({ state: "completed", url: "https://topapi.tech/v.mp4" });
    expect(
      readJobStatus(
        { status: "succeeded", result: { video_urls: ["https://topapi.tech/v.mp4"] } },
        "video",
      ),
    ).toEqual({ state: "completed", url: "https://topapi.tech/v.mp4" });
  });

  it("keeps waiting only on a known in-progress word", () => {
    for (const status of [
      "queued",
      "pending",
      "processing",
      "running",
      "in_progress",
      "In Progress",
    ]) {
      expect(readJobStatus({ status }, "video")).toEqual({ state: "pending" });
    }
  });

  it("holds for a person: finished without a usable link, a link of the wrong kind, an unknown or missing status", async () => {
    expect(readJobStatus({ status: "succeeded", result: {} }, "video").state).toBe("unrecognized");
    expect(readJobStatus({ status: "completed", result: { imageUrl: "" } }, "image").state).toBe(
      "unrecognized",
    );
    expect(
      readJobStatus(
        { status: "completed", result: { video_url: "https://topapi.tech/v.mp4" } },
        "image",
      ).state,
    ).toBe("unrecognized");
    expect(
      readJobStatus(
        { status: "succeeded", result: { imageUrl: { href: "https://topapi.tech/a.png" } } },
        "image",
      ).state,
    ).toBe("unrecognized");
    expect(readJobStatus({ status: "archived" }, "image").state).toBe("unrecognized");
    expect(
      readJobStatus({ result: { imageUrl: "https://topapi.tech/a.png" } }, "image").state,
    ).toBe("unrecognized");
    expect(readJobStatus("ok", "image").state).toBe("unrecognized");
    // Through the image poller too: never "failed" (which would refund) and never "pending".
    expect((await apiFor({ status: "completed", result: {} }).api.getJob("j")).state).toBe(
      "unrecognized",
    );
    expect((await apiFor({ status: "mystery" }).api.getJob("j")).state).toBe("unrecognized");
  });

  it("reads definite failures wherever the reason sits", () => {
    expect(
      readJobStatus(
        { status: "failed", result: { error: "blocked", code: "policy", retryable: true } },
        "image",
      ),
    ).toEqual({ state: "failed", code: "policy", message: "blocked", retryable: true });
    expect(
      readJobStatus({ status: "error", error: { code: "E1", message: "boom" } }, "video"),
    ).toEqual({ state: "failed", code: "E1", message: "boom", retryable: false });
    expect(readJobStatus({ data: { status: "cancelled" } }, "video")).toEqual({
      state: "failed",
      code: "provider_failed",
      message: "The provider could not make this video",
      retryable: false,
    });
  });

  it("passes the provider's waiting hint through the image poller", async () => {
    expect(await apiFor({ status: "processing", poll_after_ms: 6000 }).api.getJob("j")).toEqual({
      state: "pending",
      pollAfterMs: 6000,
    });
    expect(await apiFor({ error: "slow" }, 429, { "Retry-After": "12" }).api.getJob("j")).toEqual({
      state: "unknown",
      reason: "HTTP 429",
      pollAfterMs: 12000,
    });
  });

  it("keys the one image request by the job id and treats 409 as unknown, never as a refusal", async () => {
    const busy = apiFor({ error: "in progress" }, 409);
    expect(
      (
        await busy.api.generate({
          idempotencyKey: JOB_ID,
          prompt: "p",
          service: "chatgpt",
          quality: "medium",
          aspectRatio: "9:16",
        })
      ).kind,
    ).toBe("uncertain");
    expect(busy.calls).toHaveLength(1);
    const noKey = apiFor({ job_id: "x" });
    expect(
      (
        await noKey.api.generate({
          idempotencyKey: "not-a-uuid",
          prompt: "p",
          service: "chatgpt",
          quality: "medium",
          aspectRatio: "9:16",
        })
      ).kind,
    ).toBe("rejected");
    expect(noKey.calls).toHaveLength(0);
    const ok = apiFor({
      job_id: "img_1",
      status: "queued",
      status_url: "/public/v1/jobs/img_1",
      success: true,
    });
    expect(
      await ok.api.generate({
        idempotencyKey: JOB_ID,
        prompt: "p",
        service: "chatgpt",
        quality: "medium",
        aspectRatio: "9:16",
      }),
    ).toEqual({ kind: "accepted", value: { jobId: "img_1", pollAfterMs: null } });
  });

  it("finds every offered option in the real model list and honours a service that is switched off", () => {
    expect(checkImageSupport(REAL_CATALOG, "chatgpt", "medium")).toBe("supported");
    for (const q of ["standard", "medium", "plus", "quality"])
      expect(checkImageSupport(REAL_CATALOG, "grok", q)).toBe("supported");
    expect(checkImageSupport(REAL_CATALOG, "chatgpt", "high")).toBe("quality_missing");
    expect(checkImageSupport(REAL_CATALOG, "gemini", "medium")).toBe("service_missing");
    expect(checkVideoSupport(REAL_CATALOG, "veo", "omniFlash")).toBe("supported");
    expect(checkVideoSupport(REAL_CATALOG, "grok", "omniFlash")).toBe("service_missing");
    const off = structuredClone(REAL_CATALOG);
    off.availability.image.services.grok = false;
    off.availability.video.services.veo = false;
    expect(checkImageSupport(off, "grok", "medium")).toBe("service_missing");
    expect(checkVideoSupport(off, "veo", "omniFlash")).toBe("service_missing");
  });

  it("downloads a signed result from the provider's own host with no credentials, and checks the bytes", async () => {
    const mp4 = new Uint8Array([
      0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0, 0, 0, 0,
    ]);
    const png = new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0, 0, 0, 0, 0,
    ]);
    const seen: (RequestInit | undefined)[] = [];
    const serve =
      (bytes: Uint8Array<ArrayBuffer>): FetchLike =>
      async (_u, init) => {
        seen.push(init);
        return new Response(bytes, { status: 200 });
      };
    const hosts = ["topapi.tech"];
    expect(
      await downloadMedia(REAL_VIDEO_DONE.result.video_url, {
        allowedHosts: hosts,
        kind: "video",
        fetchImpl: serve(mp4),
      }),
    ).toMatchObject({ ok: true, mime: "video/mp4" });
    expect(
      await downloadMedia(REAL_IMAGE_DONE.result.imageUrl, {
        allowedHosts: hosts,
        kind: "image",
        fetchImpl: serve(png),
      }),
    ).toMatchObject({ ok: true, mime: "image/png" });
    expect(seen.every((init) => init?.headers === undefined && init?.redirect === "manual")).toBe(
      true,
    );
    // A picture served where a video was promised, or any other host, is refused.
    expect(
      await downloadMedia(REAL_VIDEO_DONE.result.video_url, {
        allowedHosts: hosts,
        kind: "video",
        fetchImpl: serve(png),
      }),
    ).toMatchObject({ ok: false, code: "media_bad_type" });
    expect(
      await downloadMedia("https://topapi.tech.evil.example/v.mp4", {
        allowedHosts: hosts,
        kind: "video",
        fetchImpl: serve(mp4),
      }),
    ).toMatchObject({ ok: false, code: "unsafe_media_host" });
    expect(
      await downloadMedia("http://topapi.tech/v.mp4", {
        allowedHosts: hosts,
        kind: "video",
        fetchImpl: serve(mp4),
      }),
    ).toMatchObject({ ok: false, code: "unsafe_media_host" });
  });
});
