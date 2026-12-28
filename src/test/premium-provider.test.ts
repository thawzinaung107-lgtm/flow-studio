import { matrix } from "./premium-matrix";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  premiumReady,
  premiumSubmit,
  premiumPoll,
  premiumMediaHosts,
} from "../lib/server/premium-provider.server";
import type { FetchLike } from "../lib/server/http.server";
const model = "bytedance/seedance-2.5";
const grok = "model-60368777-545f-4804-bf5c-4fcfa9fbd39d";
const kling = "model-7b15e0c8-1ba8-40ee-b366-b086167faf6d";
const input = {
  model,
  prompt: "Lake",
  duration: 10,
  resolution: "720p",
  ratio: "16:9",
  mode: "t2v",
  images: [] as string[],
};
const a = "https://storage.example/a?sig=1",
  b = "https://storage.example/b?sig=2";
const api = "https://api.jencastudio.com";
const json = (data: unknown, status = 200) => Response.json(data, { status });
describe("premium Jcsdo REST", () => {
  beforeEach(() => {
    vi.stubEnv("JENCA_VIDEO_ENABLED", "true");
    vi.stubEnv("JENCA_API_KEY", "test");
    vi.stubEnv("JENCA_VIDEO_MAX_CREDITS", "500");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });
  it("requires independent opt-in and a key", async () => {
    const send = vi.fn<FetchLike>();
    expect(premiumReady()).toBe(true);
    vi.stubEnv("JENCA_VIDEO_ENABLED", "false");
    expect(premiumReady()).toBe(false);
    expect(await premiumSubmit(input, send)).toEqual({ status: "failed" });
    vi.stubEnv("JENCA_VIDEO_ENABLED", "true");
    vi.stubEnv("JENCA_API_KEY", " ");
    expect(premiumReady()).toBe(false);
    expect(send).not.toHaveBeenCalled();
  });
  it("never dispatches the retired 720p Kling model", async () => {
    const send = vi.fn<FetchLike>();
    expect(await premiumSubmit({ ...input, model: kling, mode: "i2v", images: [a] }, send)).toEqual(
      { status: "failed" },
    );
    expect(send).not.toHaveBeenCalled();
  });
  it.each([
    [model, "t2v", []],
    [grok, "t2v", []],
    [grok, "i2v", [a]],
    [grok, "startend", [a, b]],
    [grok, "r2v", [a, b]],
  ] as [string, string, string[]][])(
    "quotes exactly the submitted %s %s options",
    async (model, mode, images) => {
      const send = vi
        .fn<FetchLike>()
        .mockResolvedValueOnce(json(model === grok ? { cost: 500 } : matrix(input, 500)))
        .mockResolvedValueOnce(json({ jobId: 42, cost: 500 }, 201));
      expect(await premiumSubmit({ ...input, model, mode, images }, send)).toEqual({
        status: "pending",
        id: "42",
      });
      const standard = {
        prompt: "Lake",
        mode,
        duration: "10s",
        resolution: "720p",
        aspectRatio: "16:9",
        ...(images.length ? { referenceImages: images } : {}),
      };
      expect(
        send.mock.calls.map(([url, init]) => [
          url,
          init?.method,
          init?.redirect,
          init?.body ? JSON.parse(String(init.body)) : null,
        ]),
      ).toEqual([
        model === grok
          ? [api + "/v1/jobs/estimate", "POST", "manual", { model, standard }]
          : [api + "/v1/models", "GET", "manual", null],
        [api + "/v1/jobs", "POST", "manual", { model, ...standard }],
      ]);
    },
  );
  it("rejects unsupported combinations before any calls", async () => {
    const send = vi.fn<FetchLike>();
    for (const patch of [
      { duration: 31 },
      { duration: 3 },
      { mode: "i2v", images: [a] },
      { model: kling, mode: "startend", images: [a] },
      { model: kling, mode: "i2v", images: [a, b] },
      { model: kling, resolution: "1080p" },
      { model: kling, mode: "r2v", images: ["http://example.org"] },
      { model: "other" },
    ])
      expect(await premiumSubmit({ ...input, ...patch }, send)).toEqual({ status: "failed" });
    expect(send).not.toHaveBeenCalled();
  });
  it.each([501, 0, -1, "1", null])("never spends with quote %s", async (cost) => {
    const send = vi.fn<FetchLike>().mockResolvedValueOnce(json(matrix(input, cost)));
    expect(await premiumSubmit(input, send)).toEqual({ status: "failed" });
    expect(send).toHaveBeenCalledTimes(1);
  });
  it("never repeats an ambiguous submission", async () => {
    for (const response of [
      null,
      json({}, 502),
      json({ cost: 100 }, 201),
      json({ jobId: 42, cost: 105 }, 201),
    ]) {
      const send = vi.fn<FetchLike>().mockResolvedValueOnce(json(matrix(input, 100)));
      if (response) send.mockResolvedValueOnce(response);
      else send.mockRejectedValueOnce(new Error("lost"));
      expect(await premiumSubmit(input, send)).toEqual({ status: "review" });
      expect(send).toHaveBeenCalledTimes(2);
    }
  });
  it("checks identity, state and output host on polling", async () => {
    expect(premiumMediaHosts()).toEqual(["api.jencastudio.com"]);
    const poll = (patch: object) =>
      premiumPoll("42", async (url, init) =>
        url === api + "/v1/jobs/42" && init?.method === "GET"
          ? json({
              job: {
                model,
                id: 42,
                status: "completed",
                outputs: ["/media/relay/result"],
                ...patch,
              },
            })
          : json({}, 404),
      );
    expect(await poll({})).toEqual({ status: "done", url: api + "/media/relay/result" });
    expect(await poll({ status: "running", outputs: [] })).toEqual({ status: "pending", id: "42" });
    expect(await poll({ status: "failed", outputs: [] })).toEqual({ status: "failed" });
    for (const patch of [
      { status: "other" },
      { id: 43 },
      { outputs: [] },
      { outputs_expired: true },
      { outputs: ["https://other.example/media/video"] },
      { outputs: ["/v1/jobs"] },
    ])
      expect(await poll(patch)).toEqual({ status: "review" });
  });
});
