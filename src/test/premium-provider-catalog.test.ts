import { matrix } from "./premium-matrix";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MODELS } from "@/lib/premium-models";
import {
  premiumSubmit,
  premiumPoll,
  premiumStatus,
  premiumEstimate,
} from "@/lib/server/premium-provider.server";
import type { FetchLike } from "@/lib/server/http.server";
const api = "https://api.jencastudio.com/v1";
const a = "https://storage.example/a.png",
  b = "https://storage.example/b.png",
  clip = "https://storage.example/clip.mp4";
const base = {
  prompt: "Lake",
  model: "seedance",
  mode: "t2v",
  duration: 10,
  resolution: "720p",
  ratio: "16:9",
  images: [] as string[],
};
const image = { ...base, model: "flux", mode: "t2i", duration: 1, resolution: "1k" };
const live = (key: string) => ["grok", "mini", "kling"].includes(key);
const quoted = (input: typeof base = image) =>
  vi
    .fn<FetchLike>()
    .mockResolvedValueOnce(Response.json(live(input.model) ? { cost: 100 } : matrix(input, 100)));
beforeEach(() => {
  vi.stubEnv("JENCA_VIDEO_ENABLED", "true");
  vi.stubEnv("JENCA_API_KEY", "dummy");
  vi.stubEnv("JENCA_VIDEO_MAX_CREDITS", "150");
});
afterEach(() => {
  vi.unstubAllEnvs();
});
it.each([
  { ...base },
  {
    ...base,
    model: "kling",
    mode: "i2v",
    duration: 8,
    resolution: "1080p",
    ratio: "auto",
    images: [a],
  },
  { ...base, model: "grok", mode: "startend", images: [a, b] },
  { ...base, model: "lite", mode: "i2v", images: [a] },
  { ...base, model: "mini", mode: "motion", motionUrl: clip, images: [a], resolution: "auto" },
  { ...image, model: "grokimg", mode: "i2i", resolution: "2k", images: [a, b] },
  { ...image, model: "gpt" },
  image,
])("quotes then dispatches $model $mode exactly once", async (input) => {
  const m = MODELS.find((m) => m.key === input.model)!;
  const send = quoted(input).mockResolvedValueOnce(
    m.kind === "image"
      ? Response.json({ images: ["/media/images/a.png"], cost: 100 })
      : Response.json({ jobId: 73, cost: 100 }, { status: 201 }),
  );
  expect(await premiumSubmit({ ...input, maxCost: 100 }, send)).toEqual(
    m.kind === "image"
      ? { status: "done", url: "https://api.jencastudio.com/media/images/a.png" }
      : { status: "pending", id: "73" },
  );
  const standard = {
    prompt: "Lake",
    mode: input.mode,
    ...(m.kind === "video" ? { duration: `${input.duration}s` } : {}),
    ...(input.ratio === "auto" ? {} : { aspectRatio: input.ratio }),
    ...(input.resolution === "auto" ? {} : { resolution: input.resolution }),
    ...(input.images.length ? { referenceImages: input.images } : {}),
    ...(input.mode === "motion" ? { referenceVideos: [clip] } : {}),
  };
  expect(
    send.mock.calls.map(([url, init]) => [url, init?.body ? JSON.parse(String(init.body)) : null]),
  ).toEqual([
    live(input.model)
      ? [api + "/jobs/estimate", { model: m.id, standard }]
      : [api + "/models", null],
    [api + "/jobs", { model: m.id, ...standard }],
  ]);
  const estimate = quoted(input);
  expect(await premiumEstimate({ ...input, model: m.id }, estimate)).toBe(100);
  expect(estimate).toHaveBeenCalledTimes(1);
});
it("rejects retired IDs and invalid motion before quoting", async () => {
  const send = vi.fn<FetchLike>();
  const motion = { ...base, model: "mini", resolution: "auto", mode: "motion", images: [a] };
  for (const input of [
    { ...base, model: "model-7b15e0c8-1ba8-40ee-b366-b086167faf6d" },
    motion,
    { ...motion, motionUrl: "http://example.com/a.mp4" },
    { ...base, motionUrl: clip },
  ])
    expect(await premiumSubmit(input, send)).toEqual({ status: "failed" });
  expect(send).not.toHaveBeenCalled();
});
it("checks both price limits before spending", async () => {
  for (const [cost, maxCost] of [
    [100, 99],
    [151, 200],
    [100, NaN],
  ] as const) {
    const send = vi.fn<FetchLike>().mockResolvedValueOnce(Response.json(matrix(image, cost)));
    expect(await premiumSubmit({ ...image, maxCost }, send)).toEqual({ status: "failed" });
    expect(send.mock.calls.length).toBeLessThanOrEqual(1);
  }
});
it("holds mismatched charges and untrusted image results for review", async () => {
  for (const body of [
    { cost: 101, images: ["/media/a"] },
    { cost: 100, images: ["https://bad.example/media/a"] },
    { cost: 100, images: ["/media/a", "/media/b"] },
    { cost: 100, jobId: 33 },
  ]) {
    const send = quoted().mockResolvedValueOnce(Response.json(body));
    expect(await premiumSubmit(image, send)).toEqual({ status: "review" });
    expect(send).toHaveBeenCalledTimes(2);
  }
});
it("polls a new Kling job by model key", async () => {
  const job = {
    model: "model-ee1de0db-6785-4813-b898-d4ff62e56857",
    id: 22,
    status: "running",
    outputs: [],
  };
  const send = async () => Response.json({ job });
  expect(await premiumPoll("22", send, "kling")).toEqual({ status: "pending", id: "22" });
  expect(await premiumPoll("22", send, "grok")).toEqual({ status: "review" });
});
it("reports active catalog keys and wallet only when enabled", async () => {
  const models = MODELS.map((m) => ({
    id: m.id,
    is_active: Number(m.key !== "lite"),
    is_maintenance: Number(m.key !== "gpt"),
  }));
  const send = vi.fn<FetchLike>(async (url) =>
    url === api + "/models"
      ? Response.json({ models })
      : url === api + "/wallet"
        ? Response.json({ wallet: { balance: 540, reserved: 120, available: 420 } })
        : Response.json({}, { status: 404 }),
  );
  expect(await premiumStatus(send)).toEqual({ available: ["gpt"], balance: 420, connected: true });
  vi.stubEnv("JENCA_VIDEO_ENABLED", "false");
  expect(await premiumStatus(send)).toEqual({ available: [], balance: null, connected: false });
  expect(send).toHaveBeenCalledTimes(2);
});

it("rejects duplicate, missing, mismatched and paused matrix rates before dispatch", async () => {
  const valid = matrix(base, 100);
  for (const altered of [
    { ...valid, pricing: [] },
    { ...valid, pricing: [...valid.pricing, ...valid.pricing] },
    { ...valid, models: [{ ...valid.models[0], is_maintenance: 1 }] },
    { ...valid, models: [{ ...valid.models[0], is_active: 0 }] },
    ...[
      { input_mode: "i2v" },
      { duration: "11s" },
      { resolution: "1080p" },
      { price_unit: "per_second" },
    ].map((change) => ({ ...valid, pricing: [{ ...valid.pricing[0], ...change }] })),
  ]) {
    const send = vi.fn<FetchLike>().mockResolvedValueOnce(Response.json(altered));
    expect(await premiumSubmit({ ...base, maxCost: 100 }, send)).toEqual({ status: "failed" });
    expect(send).toHaveBeenCalledTimes(1);
  }
});
