import { beforeEach, expect, it, vi } from "vitest";
import {
  createMuseVideo,
  createMuseImageTask,
  pollMuseImageTask,
  deleteMuse2ApiKey,
  downloadMuseMedia,
  generateMuseImage,
  getMuse2ApiAdminConfig,
  muse2ApiConnected,
  muse2ApiReadiness,
  pollMuseVideo,
  resolveMuseMediaUrl,
  saveMuse2ApiConfig,
  testMuse2ApiConnection,
  testStoredMuse2ApiConnection,
  validateMuse2ApiBaseUrl,
  MUSE_MEDIA_LIMITS,
} from "@/lib/server/muse2api.server";
const rpc = vi.hoisted(() => vi.fn());
const lookup = vi.hoisted(() => vi.fn());
vi.mock("node:dns", () => ({ lookup, default: { lookup } }));
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: { rpc } }));
const config = { baseUrl: "https://muse.example.org/v1", apiKey: "synthetic-muse-key" };
const meta = {
  baseUrl: config.baseUrl,
  enabled: true,
  configured: true,
  version: 4,
  updatedAt: null,
};
const send = vi.fn<typeof fetch>();
const deps = { config, fetchImpl: send };
const image = { prompt: "မင်္ဂလာပါ sky", aspectRatio: "4:3" };
const video = { prompt: "Flight", aspectRatio: "9:16" };
const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]);
const mp4 = new Uint8Array([0, 0, 0, 20, 102, 116, 121, 112, 105, 115, 111, 109]);
beforeEach(() => {
  send.mockReset();
  rpc.mockReset().mockResolvedValue({ data: { ...meta, secret: config.apiKey } });
});

it("projects only metadata and reads keys exclusively from Vault", async () => {
  expect(await getMuse2ApiAdminConfig()).toEqual(meta);
  expect(rpc).toHaveBeenLastCalledWith("get_muse2api_config", {});
  expect(await muse2ApiConnected()).toBe(true);
  expect(rpc).toHaveBeenLastCalledWith("get_muse2api_key", {});
  expect(await muse2ApiReadiness()).toEqual({ configured: true, image: true, video: true });
});
it("fails closed on absent migrations, disabled/missing keys, invalid config and RPC exceptions", async () => {
  for (const data of [
    null,
    {},
    { ...meta, secret: null },
    { ...meta, secret: config.apiKey, enabled: false },
    { ...meta, secret: config.apiKey, configured: false },
    { ...meta, secret: config.apiKey, baseUrl: "http://example.org" },
  ]) {
    rpc.mockResolvedValue({ data });
    expect(await muse2ApiConnected()).toBe(false);
    expect(await generateMuseImage(image, { fetchImpl: send })).toMatchObject({
      kind: "rejected",
      code: "muse2api_not_configured",
    });
  }
  rpc.mockRejectedValue(new Error(config.apiKey));
  expect(await muse2ApiConnected()).toBe(false);
  await expect(getMuse2ApiAdminConfig()).rejects.toThrow(/^vault_unavailable$/);
  expect(send).not.toHaveBeenCalled();
});
it.each([
  "http://example.org",
  "https://127.0.0.1",
  "https://2130706433",
  "https://169.254.169.254",
  "https://10.1.2.3",
  "https://[::1]",
  "https://[::ffff:8.8.8.8]",
  "https://192.0.2.1",
  "https://user:pass@example.org",
  "https://localhost",
  "https://app.internal",
  "https://example.org/?key=x",
  "https://example.org/#x",
  "https://example.org/v1/../x",
])("rejects unsafe base URL %s", async (url) => {
  expect(validateMuse2ApiBaseUrl(url)).toBeNull();
  expect(await testMuse2ApiConnection(url, config.apiKey, send)).toEqual({
    ok: false,
    code: "invalid_url",
  });
  expect(send).not.toHaveBeenCalled();
});
it("guards API DNS at the connection itself", async () => {
  lookup.mockImplementationOnce((_host, _opts, callback) =>
    callback(null, [{ address: "10.1.2.3", family: 4 }]),
  );
  expect(await testMuse2ApiConnection(config.baseUrl, config.apiKey, fetch)).toEqual({
    ok: false,
    code: "network",
  });
  expect(lookup).toHaveBeenCalledWith("muse.example.org", { all: true }, expect.any(Function));
});
it("preserves optimistic versions and requires a fresh key on origin changes", async () => {
  expect(await saveMuse2ApiConfig("actor", { ...meta, version: 3 })).toEqual({
    ok: false,
    code: "stale",
  });
  expect(
    await saveMuse2ApiConfig("actor", { ...meta, baseUrl: "https://other.example.org/v1" }),
  ).toEqual({ ok: false, code: "reenter_key" });
  rpc
    .mockResolvedValueOnce({ data: { ...meta, secret: config.apiKey } })
    .mockResolvedValueOnce({ data: { ok: true, secret: config.apiKey } });
  expect(
    await saveMuse2ApiConfig("actor", { ...meta, baseUrl: "https://muse.example.org/other" }),
  ).toEqual({ ok: true });
  expect(rpc).toHaveBeenLastCalledWith("save_muse2api_config", {
    _actor: "actor",
    _base_url: "https://muse.example.org/other",
    _enabled: true,
    _version: 4,
    _secret: null,
  });
  rpc.mockResolvedValue({ data: { ok: true, secret: config.apiKey } });
  expect(await saveMuse2ApiConfig("actor", meta, config.apiKey)).toEqual({ ok: true });
  expect(rpc).toHaveBeenLastCalledWith("save_muse2api_config", {
    _actor: "actor",
    _base_url: config.baseUrl,
    _enabled: true,
    _version: 4,
    _secret: config.apiKey,
  });
  expect(await deleteMuse2ApiKey("actor", 4)).toEqual({ ok: true });
  expect(rpc).toHaveBeenLastCalledWith("delete_muse2api_key", { _actor: "actor", _version: 4 });
});
it("tests only read-only models and never forwards stored keys to changed destinations", async () => {
  expect(await testStoredMuse2ApiConnection("https://other.example.org", 4, send)).toEqual({
    ok: false,
    code: "reenter_key",
  });
  expect(send).not.toHaveBeenCalled();
  send.mockResolvedValue(Response.json({ data: [{ id: "muse-image" }] }));
  expect(await testStoredMuse2ApiConnection(config.baseUrl, 4, send)).toEqual({ ok: true });
  expect(send.mock.calls[0]?.[0]).toBe(config.baseUrl + "/models");
  expect(send.mock.calls[0]?.[1]).toMatchObject({
    method: "GET",
    redirect: "manual",
    headers: { Authorization: `Bearer ${config.apiKey}` },
  });
  send.mockResolvedValue(new Response(config.apiKey, { status: 401 }));
  expect(await testMuse2ApiConnection(config.baseUrl, config.apiKey, send)).toEqual({
    ok: false,
    code: "auth",
  });
});
it("sends the exact image contract once and rebases internal media paths", async () => {
  send
    .mockResolvedValueOnce(
      Response.json({ data: [{ url: "http://127.0.0.1:8080/v1/media/image.png" }] }),
    )
    .mockResolvedValueOnce(new Response(png));
  expect(await generateMuseImage(image, deps)).toEqual({
    kind: "accepted",
    value: {
      imageUrl: "https://muse.example.org/v1/media/image.png",
      bytes: png,
      mime: "image/png",
    },
  });
  expect(send).toHaveBeenCalledTimes(2);
  expect(send.mock.calls[0]?.[0]).toBe(config.baseUrl + "/images/generations");
  expect(JSON.parse(String(send.mock.calls[0]?.[1]?.body))).toEqual({
    model: "muse-image",
    prompt: image.prompt,
    size: "4:3",
    response_format: "url",
  });
});
it.each(["1:1", "16:9", "9:16", "4:3"])("supports image shape %s", async (aspectRatio) => {
  send
    .mockResolvedValueOnce(Response.json({ data: [{ url: "/v1/media/result.png" }] }))
    .mockResolvedValueOnce(new Response(png));
  expect(await generateMuseImage({ ...image, aspectRatio }, deps)).toMatchObject({
    kind: "accepted",
  });
});
it("sends the exact video contract and URL-encodes task identifiers", async () => {
  send.mockResolvedValueOnce(Response.json({ id: "task/a?x=1", status: "queued" }));
  expect(await createMuseVideo(video, deps)).toEqual({
    kind: "accepted",
    value: { taskId: "task/a?x=1", status: "queued" },
  });
  expect(JSON.parse(String(send.mock.calls[0]?.[1]?.body))).toEqual({
    model: "muse-video",
    prompt: video.prompt,
    duration: 5,
    aspect_ratio: "9:16",
    size: "9:16",
  });
  send.mockResolvedValueOnce(Response.json({ status: "pending" }));
  expect(await pollMuseVideo("task/a?x=1", deps)).toEqual({ state: "pending", pollAfterMs: null });
  expect(send.mock.calls[1]?.[0]).toBe(config.baseUrl + "/videos/task%2Fa%3Fx%3D1");
});
it.each(["queued", "pending", "processing"])(
  "recognizes documented pending state %s",
  async (status) => {
    send.mockResolvedValue(Response.json({ status }));
    expect(await pollMuseVideo("task", deps)).toEqual({ state: "pending", pollAfterMs: null });
  },
);
it("recognizes success and failure but treats unknown or missing media as uncertain", async () => {
  send.mockResolvedValueOnce(
    Response.json({ status: "succeeded", result: { url: "/v1/media/result.mp4" } }),
  );
  expect(await pollMuseVideo("task", deps)).toEqual({
    state: "completed",
    videoUrl: "https://muse.example.org/v1/media/result.mp4",
  });
  send.mockResolvedValueOnce(Response.json({ status: "failed", error: config.apiKey }));
  expect(await pollMuseVideo("task", deps)).toEqual({
    state: "failed",
    code: "provider_failed",
    message: "Muse2API generation failed",
    retryable: false,
  });
  for (const body of [
    { status: "running" },
    { status: ["queued"] },
    { status: ["completed"], url: "/v1/media/x" },
    { status: "completed" },
    { status: "succeeded" },
    { status: "succeeded", result: { url: "/other/file" } },
    {},
  ]) {
    send.mockResolvedValue(Response.json(body));
    expect(await pollMuseVideo("task", deps)).toMatchObject({ state: "unrecognized" });
  }
});
it("never automatically redispatches ambiguous POSTs or reflects upstream errors", async () => {
  for (const action of [
    () => generateMuseImage(image, deps),
    () => createMuseVideo(video, deps),
    () => createMuseImageTask({ ...image, idempotencyKey: "job-123" }, deps),
  ]) {
    for (const status of [200, 302, 408, 500, 503]) {
      send.mockReset().mockResolvedValue(new Response(config.apiKey, { status }));
      expect(await action()).toMatchObject({ kind: "uncertain" });
      expect(send).toHaveBeenCalledTimes(1);
    }
    send.mockReset().mockRejectedValue(new Error(config.apiKey));
    expect(JSON.stringify(await action())).not.toContain(config.apiKey);
    expect(send).toHaveBeenCalledTimes(1);
    send.mockReset().mockResolvedValue(new Response(config.apiKey, { status: 401 }));
    expect(await action()).toMatchObject({ kind: "rejected", code: "http_401" });
  }
});
it("refuses unsupported input before any request", async () => {
  expect(await generateMuseImage({ ...image, aspectRatio: "3:2" }, deps)).toMatchObject({
    kind: "rejected",
  });
  expect(await createMuseVideo({ ...video, duration: 10 }, deps)).toMatchObject({
    kind: "rejected",
  });
  expect(await createMuseVideo({ ...video, aspectRatio: "4:3" }, deps)).toMatchObject({
    kind: "rejected",
  });
  expect(send).not.toHaveBeenCalled();
});
it.each([
  "/v1/media/../secret",
  "/v1/media/%2e%2e/secret",
  "/v1/media/%252e%252e/secret",
  "/v1/media/%2e%2e%2fsecret",
  "/v1/media/a%5c..%5csecret",
  "/v1/media/%ZZ",
  "/v1/media/a#x",
  "//evil.org/v1/media/a",
  "/other/media/x",
  "http://127.0.0.1/v1/media/../secret",
  "https://user:pass@example.org/v1/media/a",
])("rejects unsafe raw media path %s", (raw) => {
  expect(resolveMuseMediaUrl(raw, config.baseUrl)).toBeNull();
});
it.each([
  "/v1/media/a.png",
  "v1/media/a.png",
  "http://internal:8080/v1/media/a.png",
  "https://cdn.example.org/v1/media/a.png",
])("resolves %s strictly against configured origin", (raw) => {
  expect(resolveMuseMediaUrl(raw, config.baseUrl)).toBe("https://muse.example.org/v1/media/a.png");
});
it("downloads magic-checked image and mp4 without Authorization/cookies", async () => {
  for (const [kind, bytes, mime] of [
    ["image", png, "image/png"],
    ["video", mp4, "video/mp4"],
  ] as const) {
    send.mockReset().mockResolvedValue(new Response(bytes));
    expect(
      await downloadMuseMedia("http://internal/v1/media/file", {
        baseUrl: config.baseUrl,
        kind,
        fetchImpl: send,
      }),
    ).toEqual({ ok: true, bytes, mime });
    expect(send.mock.calls[0]?.[0]).toBe("https://muse.example.org/v1/media/file");
    const init = send.mock.calls[0]?.[1];
    expect(init).toMatchObject({
      redirect: "manual",
      credentials: "omit",
      dispatcher: expect.anything(),
    });
    expect(init?.headers).toBeUndefined();
  }
});
it("rejects content-type lies and non-mp4 video", async () => {
  send.mockResolvedValue(
    new Response("<html>not media</html>", { headers: { "content-type": "image/png" } }),
  );
  expect(
    await downloadMuseMedia("/v1/media/x", {
      baseUrl: config.baseUrl,
      kind: "image",
      fetchImpl: send,
    }),
  ).toMatchObject({ ok: false, code: "media_bad_type" });
  send.mockResolvedValue(new Response(png));
  expect(
    await downloadMuseMedia("/v1/media/x", {
      baseUrl: config.baseUrl,
      kind: "video",
      fetchImpl: send,
    }),
  ).toMatchObject({ ok: false, code: "media_bad_type" });
});
it.each(["image", "video"] as const)("enforces declared and streamed %s caps", async (kind) => {
  const limit = MUSE_MEDIA_LIMITS[kind];
  send.mockResolvedValue(new Response(png, { headers: { "content-length": String(limit + 1) } }));
  expect(
    await downloadMuseMedia("/v1/media/x", { baseUrl: config.baseUrl, kind, fetchImpl: send }),
  ).toMatchObject({ ok: false, code: "media_too_large" });
  const cancel = vi.fn();
  send.mockResolvedValue(
    new Response(
      new ReadableStream({
        start(c) {
          c.enqueue(new Uint8Array(limit + 1));
        },
        cancel,
      }),
    ),
  );
  expect(
    await downloadMuseMedia("/v1/media/x", { baseUrl: config.baseUrl, kind, fetchImpl: send }),
  ).toMatchObject({ ok: false, code: "media_too_large" });
  expect(cancel).toHaveBeenCalled();
});
it.each([
  "https://cdn.example.org/v1/media/file",
  "http://cdn.example.org/file",
  "https://127.0.0.1/file",
  "https://169.254.169.254/file",
  "https://app.internal/file",
  "https://cdn.example.org/a/%2e%2e/file",
])("rejects redirect %s before fetching it", async (location) => {
  send.mockResolvedValue(new Response(null, { status: 302, headers: { location } }));
  expect(
    await downloadMuseMedia("/v1/media/x", {
      baseUrl: config.baseUrl,
      kind: "image",
      fetchImpl: send,
    }),
  ).toMatchObject({ ok: false, code: "unsafe_media_host" });
  expect(send).toHaveBeenCalledTimes(1);
});
it("permits bounded public HTTPS redirects without carrying credentials", async () => {
  send
    .mockResolvedValueOnce(
      new Response(null, {
        status: 302,
        headers: { location: "https://muse.example.org/v1/media/file.png?sig=public" },
      }),
    )
    .mockResolvedValueOnce(new Response(png));
  expect(
    await downloadMuseMedia("/v1/media/x", {
      baseUrl: config.baseUrl,
      kind: "image",
      fetchImpl: send,
    }),
  ).toMatchObject({ ok: true });
  expect(send.mock.calls[1]?.[0]).toBe("https://muse.example.org/v1/media/file.png?sig=public");
  expect(send.mock.calls[1]?.[1]?.headers).toBeUndefined();
});

it.each([".", "..", "..."])("rejects dot-only task ID %s before poll", async (taskId) => {
  expect(await pollMuseVideo(taskId, deps)).toMatchObject({ state: "unrecognized" });
  expect(send).not.toHaveBeenCalled();
  send.mockResolvedValue(Response.json({ id: taskId, status: "queued" }));
  expect(await createMuseVideo(video, deps)).toMatchObject({ kind: "uncertain" });
});
it("returns uncertain if a completed image cannot be downloaded or is not image bytes", async () => {
  send
    .mockResolvedValueOnce(Response.json({ data: [{ url: "/v1/media/x" }] }))
    .mockResolvedValueOnce(new Response("not an image"));
  expect(await generateMuseImage(image, deps)).toMatchObject({ kind: "uncertain" });
  expect(send).toHaveBeenCalledTimes(2);
});
it("applies guarded DNS to media requests as well as API requests", async () => {
  lookup.mockImplementationOnce((_host, _opts, callback) =>
    callback(null, [{ address: "169.254.169.254", family: 4 }]),
  );
  expect(
    await downloadMuseMedia("/v1/media/a", { baseUrl: config.baseUrl, kind: "image" }),
  ).toMatchObject({ ok: false, code: "media_fetch_failed" });
});
it("bounds redirect chains even when every location is same-origin media", async () => {
  send.mockImplementation(
    async () => new Response(null, { status: 302, headers: { location: "/v1/media/next" } }),
  );
  expect(
    await downloadMuseMedia("/v1/media/a", {
      baseUrl: config.baseUrl,
      kind: "image",
      fetchImpl: send,
    }),
  ).toMatchObject({ ok: false });
  expect(send).toHaveBeenCalledTimes(4);
});
it("bounds provider JSON without retrying a potentially billable dispatch", async () => {
  const cancel = vi.fn();
  send.mockResolvedValue(
    new Response(
      new ReadableStream({
        start(c) {
          c.enqueue(new Uint8Array(2_000_001));
        },
        cancel,
      }),
    ),
  );
  expect(await createMuseVideo(video, deps)).toMatchObject({ kind: "uncertain" });
  expect(send).toHaveBeenCalledTimes(1);
  expect(cancel).toHaveBeenCalled();
});
it("supports object-shaped connection tests and embedded save keys", async () => {
  send.mockResolvedValue(Response.json({ data: [{ id: "muse-image" }] }));
  expect(await testMuse2ApiConnection(config, send)).toEqual({ ok: true });
  rpc.mockResolvedValue({ data: { ok: true } });
  expect(await saveMuse2ApiConfig("actor", { ...meta, key: config.apiKey })).toEqual({ ok: true });
});

it.each(["queued", "processing"])("accepts video task_id and %s create status", async (status) => {
  send.mockResolvedValue(Response.json({ task_id: "video-123", status }, { status: 202 }));
  expect(await createMuseVideo({ ...video, duration: 5 }, deps)).toEqual({
    kind: "accepted",
    value: { taskId: "video-123", status },
  });
  expect(send.mock.calls[0]?.[1]?.headers).not.toHaveProperty("Idempotency-Key");
});
it.each(["completed", "succeeded", "success", "done"])(
  "recognizes video terminal %s with URL fallbacks",
  async (status) => {
    for (const result of [
      { result: { url: "/v1/media/v.mp4" } },
      { video: { url: "http://internal:8080/v1/media/v.mp4" } },
      { url: "/v1/media/v.mp4" },
    ]) {
      send.mockResolvedValueOnce(Response.json({ status, ...result }));
      expect(await pollMuseVideo("video", deps)).toEqual({
        state: "completed",
        videoUrl: "https://muse.example.org/v1/media/v.mp4",
      });
    }
  },
);
it.each([200, 202])(
  "creates async image tasks on HTTP %s without downloading or resending",
  async (httpStatus) => {
    for (const status of ["queued", "processing", "completed"]) {
      send
        .mockReset()
        .mockResolvedValue(Response.json({ task_id: "image/a?b", status }, { status: httpStatus }));
      expect(
        await createMuseImageTask({ ...image, idempotencyKey: "job-image-123" }, deps),
      ).toEqual({
        kind: "accepted",
        value: { taskId: "image/a?b", status },
      });
      expect(send).toHaveBeenCalledTimes(1);
      expect(send.mock.calls[0]?.[0]).toBe(config.baseUrl + "/images/tasks");
      expect(send.mock.calls[0]?.[1]).toMatchObject({
        method: "POST",
        redirect: "manual",
        credentials: "omit",
        headers: { Authorization: `Bearer ${config.apiKey}`, "Idempotency-Key": "job-image-123" },
      });
      expect(JSON.parse(String(send.mock.calls[0]?.[1]?.body))).toEqual({
        model: "muse-image",
        prompt: image.prompt,
        aspect_ratio: "4:3",
        size: "4:3",
        response_format: "url",
      });
    }
  },
);
it("prefers id over task_id for both create APIs", async () => {
  send.mockImplementation(async () =>
    Response.json({ id: "preferred", task_id: "fallback", status: "queued" }),
  );
  expect(await createMuseImageTask({ ...image, idempotencyKey: "job" }, deps)).toMatchObject({
    value: { taskId: "preferred" },
  });
  expect(await createMuseVideo(video, deps)).toMatchObject({ value: { taskId: "preferred" } });
});
it.each(["", " ", "x\r\nInjected: value", "x\t", "x\x7f", "မြန်မာ", "x".repeat(201)])(
  "rejects unsafe image idempotency key %j before sending",
  async (idempotencyKey) => {
    expect(await createMuseImageTask({ ...image, idempotencyKey }, deps)).toMatchObject({
      kind: "rejected",
      code: "invalid_input",
    });
    expect(send).not.toHaveBeenCalled();
  },
);
it("accepts the maximum printable idempotency key and rejects invalid image inputs/config", async () => {
  send.mockResolvedValue(Response.json({ id: "image", status: "queued" }));
  expect(
    await createMuseImageTask({ ...image, idempotencyKey: "x".repeat(200) }, deps),
  ).toMatchObject({ kind: "accepted" });
  send.mockClear();
  for (const input of [
    { ...image, prompt: " " },
    { ...image, aspectRatio: "3:2" },
  ]) {
    expect(await createMuseImageTask({ ...input, idempotencyKey: "job" }, deps)).toMatchObject({
      kind: "rejected",
      code: "invalid_input",
    });
  }
  expect(
    await createMuseImageTask({ ...image, idempotencyKey: "job" }, { ...deps, config: null }),
  ).toMatchObject({ kind: "rejected", code: "muse2api_not_configured" });
  expect(send).not.toHaveBeenCalled();
});
it("rejects ambiguous async image create statuses, HTTP codes and invalid identifiers without resend", async () => {
  for (const body of [
    {},
    { status: "completed" },
    { id: "x", status: "succeeded" },
    { id: "..", status: "queued" },
    { id: "a\n", status: "queued" },
    { id: config.apiKey, status: "queued" },
    { id: "x".repeat(501), status: "queued" },
    { id: "", task_id: "fallback", status: "queued" },
  ]) {
    send.mockReset().mockResolvedValue(Response.json(body));
    expect(await createMuseImageTask({ ...image, idempotencyKey: "job" }, deps)).toMatchObject({
      kind: "uncertain",
    });
    expect(send).toHaveBeenCalledTimes(1);
  }
  send.mockReset().mockResolvedValue(Response.json({ id: "x", status: "queued" }, { status: 201 }));
  expect(await createMuseImageTask({ ...image, idempotencyKey: "job" }, deps)).toMatchObject({
    kind: "uncertain",
  });
  expect(send).toHaveBeenCalledTimes(1);
});
it.each(["queued", "pending", "processing"])(
  "polls encoded image task ids and recognizes %s",
  async (status) => {
    send.mockResolvedValue(Response.json({ status }));
    expect(await pollMuseImageTask("image/a?b=1", deps)).toEqual({
      state: "pending",
      pollAfterMs: null,
    });
    expect(send.mock.calls[0]?.[0]).toBe(config.baseUrl + "/images/tasks/image%2Fa%3Fb%3D1");
    expect(send.mock.calls[0]?.[1]).toMatchObject({
      method: "GET",
      headers: { Authorization: `Bearer ${config.apiKey}` },
    });
    expect(send.mock.calls[0]?.[1]?.headers).not.toHaveProperty("Idempotency-Key");
  },
);
it.each(["completed", "succeeded"])(
  "resolves safe image %s URL fallbacks without a media fetch",
  async (status) => {
    for (const body of [
      { result: { url: "/v1/media/i.png" } },
      { data: [{ url: "http://127.0.0.1:8080/v1/media/i.png" }] },
      { url: "/v1/media/i.png" },
    ]) {
      send.mockReset().mockResolvedValue(Response.json({ status, ...body }));
      expect(await pollMuseImageTask("image", deps)).toEqual({
        state: "completed",
        imageUrl: "https://muse.example.org/v1/media/i.png",
      });
      expect(send).toHaveBeenCalledTimes(1);
    }
  },
);
it("classifies image failures and malformed/unsafe statuses conservatively", async () => {
  send.mockResolvedValue(Response.json({ status: "failed", error: config.apiKey }));
  expect(await pollMuseImageTask("image", deps)).toEqual({
    state: "failed",
    code: "provider_failed",
    message: "Muse2API generation failed",
    retryable: false,
  });
  for (const body of [
    {},
    { status: "running" },
    { status: "done", url: "/v1/media/i.png" },
    { status: "completed" },
    { status: "succeeded", result: { url: "/v1/media/%252e%252e/secret" } },
    { status: "completed", url: "https://evil.org/not-media/x" },
  ]) {
    send.mockResolvedValue(Response.json(body));
    expect(await pollMuseImageTask("image", deps)).toMatchObject({ state: "unrecognized" });
  }
  for (const status of [302, 401, 404, 500]) {
    send.mockResolvedValue(new Response(config.apiKey, { status }));
    expect(await pollMuseImageTask("image", deps)).toEqual({
      state: "unknown",
      reason: "Muse2API status check unavailable",
      pollAfterMs: null,
    });
  }
  send.mockRejectedValue(new Error(config.apiKey));
  expect(await pollMuseImageTask("image", deps)).toMatchObject({ state: "unknown" });
  expect(await pollMuseImageTask("image", { ...deps, config: null })).toMatchObject({
    state: "unknown",
  });
});
it("blocks dot and control task ids on both async poll APIs without network calls", async () => {
  for (const poll of [pollMuseImageTask, pollMuseVideo]) {
    for (const id of ["", ".", "..", "...", "a\n", "x".repeat(501)]) {
      expect(await poll(id, deps)).toMatchObject({ state: "unrecognized" });
    }
  }
  expect(send).not.toHaveBeenCalled();
});
it("bounds image create and poll JSON and never resends oversized responses", async () => {
  for (const [action, expected] of [
    [() => createMuseImageTask({ ...image, idempotencyKey: "job" }, deps), { kind: "uncertain" }],
    [() => pollMuseImageTask("image", deps), { state: "unrecognized" }],
  ] as const) {
    send
      .mockReset()
      .mockImplementation(
        async () => new Response("{}", { headers: { "content-length": "2000001" } }),
      );
    expect(await action()).toMatchObject(expected);
    expect(send).toHaveBeenCalledTimes(1);
  }
});
it("times out image task creation and polling without automatic resend", async () => {
  vi.useFakeTimers();
  try {
    for (const [action, timeoutMs, expected] of [
      [
        () => createMuseImageTask({ ...image, idempotencyKey: "job" }, deps),
        60_000,
        { kind: "uncertain" },
      ],
      [() => pollMuseImageTask("image", deps), 15_000, { state: "unknown" }],
    ] as const) {
      send.mockReset().mockImplementation(
        (_url, init) =>
          new Promise((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => reject(new Error("aborted")), {
              once: true,
            });
          }),
      );
      const result = action();
      await vi.advanceTimersByTimeAsync(timeoutMs);
      expect(await result).toMatchObject(expected);
      expect(send).toHaveBeenCalledTimes(1);
    }
  } finally {
    vi.useRealTimers();
  }
});
