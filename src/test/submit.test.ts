import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  conn: { topapiKey: true, flowSandbox: false },
  rpc: [] as {
    name: string;
    args: { _user: string; _batch_key: string; _items: Record<string, unknown>[] };
  }[],
  reply: { ok: true, replayed: false, job_ids: ["j1"], total: 70, balance: 30 } as Record<
    string,
    unknown
  >,
  /** Image inputs in storage, by owner. */
  inputs: [] as { id: string; user_id: string }[],
  inputLookups: 0,
  museReady: true,
}));
const MODELS = [
  { model_key: "muse.image", kind: "image", provider: "muse2api" },
  { model_key: "muse.video", kind: "video", provider: "muse2api" },
  { model_key: "image.jpi.nano-banana-2", kind: "image", provider: "jcsdo" },
  { model_key: "image.grok.medium", kind: "image", provider: "topapi" },
  { model_key: "video.omni-1.2-flash", kind: "video", provider: "flow2api" },
  { model_key: "video.topapi.omni-flash-10s", kind: "video", provider: "topapi" },
];

vi.mock("@/lib/server/muse2api.server", () => ({ muse2ApiConnected: async () => state.museReady }));
vi.mock("@/lib/server/public.server", () => ({ providerReadiness: async () => state.conn }));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from: (table: string) => ({
      select: () => ({
        in: (_col: string, keys: string[]) => ({
          eq: async () => ({ data: MODELS.filter((m) => keys.includes(m.model_key)), error: null }),
        }),
        eq: (_col: string, user: string) => ({
          in: async (_c: string, ids: string[]) => {
            if (table !== "video_inputs") throw new Error(`unexpected table ${table}`);
            state.inputLookups++;
            return {
              data: state.inputs
                .filter((r) => r.user_id === user && ids.includes(r.id))
                .map((r) => ({ id: r.id })),
              error: null,
            };
          },
        }),
      }),
    }),
    rpc: async (name: string, args: never) => {
      state.rpc.push({ name, args });
      return { data: state.reply, error: null };
    },
  },
}));

import { submitJobs } from "@/lib/server/jobs.server";

const KEY = "3f0c0f0e-1111-4222-8333-444455556666";
const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const C = "33333333-3333-4333-8333-333333333333";
const TOP = "video.topapi.omni-flash-10s";

describe("submitting jobs", () => {
  beforeEach(() => {
    state.conn = { topapiKey: true, flowSandbox: false };
    state.rpc = [];
    state.inputs = [
      { id: A, user_id: "u1" },
      { id: B, user_id: "u1" },
      { id: C, user_id: "someone-else" },
    ];
    state.inputLookups = 0;
  });

  it("forwards zero as a quote check across multiple outputs without setting a price", async () => {
    await submitJobs("u1", KEY, [{ modelKey: TOP, prompt: "x", aspectRatio: "9:16" }], 2, 0);
    const items = state.rpc[0]?.args._items ?? [];
    expect(items).toHaveLength(2);
    for (const item of items) {
      expect(item).toHaveProperty("expected_total", 0);
      expect(item).not.toHaveProperty("credits");
    }
  });

  it("queues a TopAPI clip with no Flow sandbox, passing only the stored model key and its own inputs", async () => {
    const res = await submitJobs("u1", KEY, [
      {
        modelKey: "video.topapi.omni-flash-10s",
        prompt: "a",
        aspectRatio: "9:16",
        voice: "aria",
        voiceDescription: "calm",
      },
      { modelKey: "video.topapi.omni-flash-10s", prompt: "b", aspectRatio: "16:9" },
    ]);
    expect(res).toMatchObject({ ok: true, total: 70 });
    expect(state.rpc).toHaveLength(1);
    expect(state.rpc[0]?.name).toBe("create_jobs");
    expect(state.rpc[0]?.args._items).toEqual([
      {
        model_key: "video.topapi.omni-flash-10s",
        prompt: "a",
        aspect_ratio: "9:16",
        voice: "aria",
        voice_description: "calm",
      },
      { model_key: "video.topapi.omni-flash-10s", prompt: "b", aspect_ratio: "16:9" },
    ]);
  });

  it("refuses a Flow2API clip when no sandbox is healthy instead of moving it to TopAPI, and reserves nothing", async () => {
    const res = await submitJobs("u1", KEY, [{ modelKey: "video.omni-1.2-flash", prompt: "a" }]);
    expect(res).toEqual({ ok: false, code: "provider_unconfigured" });
    expect(state.rpc).toHaveLength(0);
  });

  it("refuses a TopAPI clip without the key even when Flow2API is healthy", async () => {
    state.conn = { topapiKey: false, flowSandbox: true };
    const res = await submitJobs("u1", KEY, [
      { modelKey: "video.topapi.omni-flash-10s", prompt: "a", aspectRatio: "16:9" },
    ]);
    expect(res).toEqual({ ok: false, code: "provider_unconfigured" });
    expect(state.rpc).toHaveLength(0);
  });

  it("refuses a square or missing shape for a TopAPI clip before anything is reserved", async () => {
    for (const aspectRatio of ["1:1", "4:3", undefined]) {
      const res = await submitJobs("u1", KEY, [
        { modelKey: "video.topapi.omni-flash-10s", prompt: "a", aspectRatio },
      ]);
      expect(res).toEqual({ ok: false, code: "bad_aspect_ratio" });
    }
    expect(state.rpc).toHaveLength(0);
  });

  it("drops voice settings from models that don't take them", async () => {
    state.conn = { topapiKey: true, flowSandbox: true };
    await submitJobs("u1", KEY, [
      { modelKey: "video.omni-1.2-flash", prompt: "a", voice: "aria", voiceDescription: "calm" },
      { modelKey: "image.grok.medium", prompt: "b", aspectRatio: "1:1", voice: "helio" },
    ]);
    expect(state.rpc[0]?.args._items).toEqual([
      { model_key: "video.omni-1.2-flash", prompt: "a", aspect_ratio: null },
      { model_key: "image.grok.medium", prompt: "b", aspect_ratio: "1:1" },
    ]);
  });

  it("refuses a model that isn't in the price list", async () => {
    expect(await submitJobs("u1", KEY, [{ modelKey: "video.made-up", prompt: "a" }])).toEqual({
      ok: false,
      code: "unknown_model",
    });
    expect(state.rpc).toHaveLength(0);
  });

  it("makes one job per output per prompt, in order, under the same key", async () => {
    await submitJobs(
      "u1",
      KEY,
      [
        { modelKey: TOP, prompt: "a", aspectRatio: "16:9" },
        { modelKey: TOP, prompt: "b", aspectRatio: "9:16" },
      ],
      3,
    );
    expect(state.rpc).toHaveLength(1);
    expect(state.rpc[0]?.args._batch_key).toBe(KEY);
    expect(
      state.rpc[0]?.args._items.map((i) => `${String(i["prompt"])}/${String(i["aspect_ratio"])}`),
    ).toEqual(["a/16:9", "a/16:9", "a/16:9", "b/9:16", "b/9:16", "b/9:16"]);
  });

  it("refuses an output count outside 1 to 4 before anything is read or reserved", async () => {
    for (const outputs of [0, 5, 1.5, -1]) {
      expect(
        await submitJobs("u1", KEY, [{ modelKey: TOP, prompt: "a", aspectRatio: "16:9" }], outputs),
      ).toEqual({ ok: false, code: "bad_request" });
    }
    expect(state.rpc).toHaveLength(0);
  });

  it("passes only private image ids for an image-to-video clip, in the given order", async () => {
    await submitJobs(
      "u1",
      KEY,
      [
        {
          modelKey: TOP,
          prompt: "a",
          aspectRatio: "16:9",
          imageMode: "startAndEnd",
          imageIds: [B, A],
        },
      ],
      2,
    );
    expect(state.rpc[0]?.args._items).toEqual([
      {
        model_key: TOP,
        prompt: "a",
        aspect_ratio: "16:9",
        video_image_mode: "startAndEnd",
        images: [B, A],
      },
      {
        model_key: TOP,
        prompt: "a",
        aspect_ratio: "16:9",
        video_image_mode: "startAndEnd",
        images: [B, A],
      },
    ]);
    expect(JSON.stringify(state.rpc[0]?.args)).not.toContain("http");
  });

  it("refuses the wrong image count for a mode, repeats, and images in text mode", async () => {
    const tries: {
      imageMode: "text" | "startFrame" | "startAndEnd" | "reference";
      imageIds: string[];
    }[] = [
      { imageMode: "startFrame", imageIds: [] },
      { imageMode: "startFrame", imageIds: [A, B] },
      { imageMode: "startAndEnd", imageIds: [A] },
      { imageMode: "startAndEnd", imageIds: [A, A] },
      { imageMode: "reference", imageIds: [] },
      { imageMode: "text", imageIds: [A] },
    ];
    for (const t of tries) {
      expect(
        await submitJobs("u1", KEY, [{ modelKey: TOP, prompt: "a", aspectRatio: "16:9", ...t }]),
      ).toEqual({ ok: false, code: "bad_images" });
    }
    expect(state.rpc).toHaveLength(0);
    expect(state.inputLookups).toBe(0);
  });

  it("refuses another person's image or one that no longer exists, reserving nothing", async () => {
    expect(
      await submitJobs("u1", KEY, [
        { modelKey: TOP, prompt: "a", aspectRatio: "16:9", imageMode: "startFrame", imageIds: [C] },
      ]),
    ).toEqual({ ok: false, code: "bad_images" });
    expect(
      await submitJobs("u1", KEY, [
        {
          modelKey: TOP,
          prompt: "a",
          aspectRatio: "16:9",
          imageMode: "reference",
          imageIds: [A, "44444444-4444-4444-8444-444444444444"],
        },
      ]),
    ).toEqual({ ok: false, code: "bad_images" });
    expect(state.rpc).toHaveLength(0);
  });

  it("checks FPI reference ownership and forwards only native controls", async () => {
    state.conn = { topapiKey: false, flowSandbox: true };
    const x = {
      modelKey: "video.omni-1.2-flash",
      prompt: "orbit",
      imageMode: "reference",
      seconds: 5,
      size: "720p",
      aspectRatio: "16:9",
    } as const;
    for (const imageIds of [[C], [A, B, C, KEY], [A, A]]) {
      expect(await submitJobs("u1", KEY, [{ ...x, imageIds }])).toEqual({
        ok: false,
        code: "bad_images",
      });
    }
    expect(state.rpc).toHaveLength(0);
    await submitJobs("u1", KEY, [{ ...x, imageIds: [B, A] }]);
    expect(state.rpc[0]?.args._items).toEqual([
      {
        model_key: x.modelKey,
        prompt: x.prompt,
        aspect_ratio: x.aspectRatio,
        duration: 5,
        resolution: "720p",
        video_image_mode: "reference",
        images: [B, A],
      },
    ]);
  });

  it("rejects exact frames for FPI Omni and image attachments for stills", async () => {
    state.conn = { topapiKey: true, flowSandbox: true };
    expect(
      await submitJobs("u1", KEY, [
        { modelKey: "video.omni-1.2-flash", prompt: "a", imageMode: "startFrame", imageIds: [A] },
      ]),
    ).toEqual({ ok: false, code: "bad_images" });
    expect(
      await submitJobs("u1", KEY, [
        {
          modelKey: "image.grok.medium",
          prompt: "a",
          aspectRatio: "1:1",
          imageMode: "reference",
          imageIds: [A],
        },
      ]),
    ).toEqual({ ok: false, code: "bad_images" });
    expect(state.rpc).toHaveLength(0);
  });
});

it("rejects the recovery-only model through ordinary Studio submission", async () => {
  const before = state.rpc.length;
  expect(
    await submitJobs("u1", KEY, [{ modelKey: "image.jpi.nano-banana-2", prompt: "one" }]),
  ).toEqual({ ok: false, code: "unknown_model" });
  expect(state.rpc).toHaveLength(before);
});

describe("Muse editor-only reservations", () => {
  const batch = "editor-00000000-0000-4000-8000-000000000000-0";
  beforeEach(() => {
    state.rpc = [];
    state.museReady = true;
  });
  it.each(["image", "video"])(
    "rejects %s in Studio and accepts it only in editor scope",
    async (kind) => {
      const items = [{ modelKey: `muse.${kind}`, prompt: "scene", aspectRatio: "1:1" }];
      expect(await submitJobs("u1", batch, items)).toMatchObject({
        ok: false,
        code: "unknown_model",
      });
      expect(state.rpc).toHaveLength(0);
      expect(await submitJobs("u1", batch, items, 1, 5, "editor")).toMatchObject({ ok: true });
      expect(state.rpc[0]?.args._items).toEqual([
        { model_key: `muse.${kind}`, prompt: "scene", aspect_ratio: "1:1", expected_total: 5 },
      ]);
    },
  );
  it("does not reserve when disconnected or given unsupported video controls", async () => {
    const item = { modelKey: "muse.video", prompt: "scene", aspectRatio: "1:1" };
    state.museReady = false;
    expect(await submitJobs("u1", batch, [item], 1, 5, "editor")).toMatchObject({
      code: "provider_unconfigured",
    });
    state.museReady = true;
    expect(
      await submitJobs("u1", batch, [{ ...item, aspectRatio: "4:3" }], 1, 5, "editor"),
    ).toMatchObject({ code: "bad_aspect_ratio" });
    expect(await submitJobs("u1", batch, [{ ...item, seconds: 8 }], 1, 5, "editor")).toMatchObject({
      code: "bad_controls",
    });
    expect(
      await submitJobs(
        "u1",
        batch,
        [{ ...item, imageMode: "reference", imageIds: [A] }],
        1,
        5,
        "editor",
      ),
    ).toMatchObject({ code: "bad_images" });
    expect(await submitJobs("u1", "studio-batch", [item], 1, 5, "editor")).toMatchObject({
      code: "bad_request",
    });
    expect(state.rpc).toHaveLength(0);
  });
});
