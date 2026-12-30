import { afterEach, describe, expect, it, vi } from "vitest";
import {
  feedScenes,
  generateScenes,
  regenerateScene,
  renderDiagnostic,
  renderTiming,
  sceneSlots,
  sceneQuote,
  sourceRatio,
  startRender,
  summarizeScenes,
} from "@/lib/server/editor-generate.server";
import type { Project } from "@/lib/server/editor-project.server";
import { saveEditorStoryboard } from "@/lib/server/editor-analyze.server";
import * as sandboxSlots from "@/lib/server/editor-sandbox.server";
import * as r2 from "@/lib/server/r2.server";
import { Sandboxes } from "@docker/sandboxes";
const mocks = vi.hoisted(() => ({
  load: vi.fn(),
  change: vi.fn(),
  submit: vi.fn(),
  catalog: vi.fn(),
  jobs: vi.fn(),
  rpc: vi.fn(),
  wallet: vi.fn(),
  owned: vi.fn(),
  renderStore: vi.fn(),
}));
vi.mock("@/lib/server/editor-project.server", () => ({
  loadProject: mocks.load,
  ownedEditorImages: mocks.owned,
  changeProject: mocks.change,
  projectFile: vi.fn(),
  db: {
    from: () => ({
      update: () => {
        const q = { eq: () => q };
        return q;
      },
    }),
  },
}));
vi.mock("@/lib/server/jobs.server", () => ({ submitJobs: mocks.submit }));
vi.mock("@/lib/server/public.server", () => ({ loadEditorCatalog: mocks.catalog }));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    rpc: mocks.rpc,
    from: (table: string) =>
      table === "editor_render_workers"
        ? mocks.renderStore()
        : { select: () => ({ eq: () => ({ in: mocks.jobs, maybeSingle: mocks.wallet }) }) },
  },
}));
vi.mock("@docker/sandboxes", () => ({ pat: vi.fn(), Sandboxes: vi.fn() }));

const scene = {
  start: 0,
  end: 1,
  narration: "One",
  visualPrompt: "Trees",
  motion: "pan",
  onScreenText: "",
};
const storyboard = { title: "", summary: "", scenes: [scene] };
it("serializes transcript timing and scene motion for rendering", () => {
  const segments = [{ start: 0.1, end: 0.9, text: "One" }];
  const timing = renderTiming({ transcript: { duration: 1, segments } } as Project, scene);
  expect(JSON.parse(JSON.stringify(timing))).toEqual({
    transcriptSegments: segments,
    motion: "pan",
  });
  expect(renderTiming({ transcript: null } as Project, scene).transcriptSegments).toEqual([]);
});
it("redacts complete signed URLs before truncating render diagnostics", () => {
  const secret = "X-Amz-Signature=secret";
  const input = `failure https://example.test/a?X-Amz-Token=${"x".repeat(2000)}&${secret} end`;
  expect(renderDiagnostic(input)).toBe("failure [URL redacted] end");
  expect(renderDiagnostic("a".repeat(2000) + " error")).toHaveLength(1500);
  expect(renderDiagnostic(input)).not.toContain(secret);
  expect(renderDiagnostic("/file?X-Amz-Signature=secret")).toBe("/file?[redacted]");
});
const project = {
  id: "project",
  user_id: "owner",
  updated_at: "rev1",
  status: "generating",
  aspect_ratio: "4:5",
  style: "educational",
  storyboard,
  scene_mode: "image",
  scene_jobs: { slots: [null], modelKey: "image.demo", free: 0, perScene: 1, runId: "same-run" },
};
function mockRenderStore() {
  mocks.renderStore.mockImplementation(() => {
    let row = {};
    const table = {
      insert: (input: object) => {
        row = input;
        return table;
      },
      select: () => table,
      eq: () => table,
      update: () => table,
      delete: () => table,
      single: async () => ({
        data: { ...row, phase: "queued", created_at: new Date().toISOString() },
      }),
      maybeSingle: async () => ({ data: { attempt_id: "a" } }),
    };
    return table;
  });
}
afterEach(() => {
  vi.resetAllMocks();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});
it("allows a completed project with ready scenes to claim a new render", async () => {
  const completed = {
    ...project,
    status: "done",
    scene_jobs: { ...project.scene_jobs, slots: ["job"] },
  };
  mocks.load.mockResolvedValue(completed);
  mocks.jobs.mockResolvedValue({
    data: [{ id: "job", status: "succeeded", result_path: "owner/result" }],
    error: null,
  });
  mocks.change.mockResolvedValue(completed);
  mockRenderStore();
  const slot = vi
    .spyOn(sandboxSlots, "acquireSandboxSlot")
    .mockImplementation(() => new Promise(() => {}));
  vi.stubEnv("DOCKER_ID", "test");
  vi.stubEnv("DOCKER_PAT", "test");
  vi.stubEnv("R2_ACCOUNT_ID", "1234567890123456");
  vi.stubEnv("R2_ACCESS_KEY_ID", "test");
  vi.stubEnv("R2_SECRET_ACCESS_KEY", "test");
  vi.stubEnv("R2_BUCKET", "test-bucket");
  expect(await startRender("owner", "project", "rev1")).toEqual({ ok: true });
  expect(mocks.change).toHaveBeenCalledWith(completed, {
    status: "rendering",
    error_message: null,
  });
  slot.mockRestore();
  mocks.change.mockClear();
  expect(await startRender("owner", "project", "stale")).toEqual({
    ok: false,
    code: "project_changed",
  });
  expect(mocks.change).not.toHaveBeenCalled();
  mocks.jobs.mockResolvedValue({
    data: [{ id: "job", status: "running", result_path: null }],
    error: null,
  });
  expect(await startRender("owner", "project", "rev1")).toEqual({
    ok: false,
    code: "scenes_not_ready",
  });
});
it("rejects legacy cPanel rendering before claiming a project without Docker", async () => {
  vi.stubEnv("RENDER_BACKEND", "cpanel");
  vi.stubEnv("DOCKER_ID", "");
  vi.stubEnv("DOCKER_PAT", "");
  vi.stubEnv("R2_ACCOUNT_ID", "1234567890123456");
  vi.stubEnv("R2_ACCESS_KEY_ID", "test");
  vi.stubEnv("R2_SECRET_ACCESS_KEY", "test");
  vi.stubEnv("R2_BUCKET", "test-bucket");
  mocks.load.mockResolvedValue({
    ...project,
    status: "done",
    scene_jobs: { ...project.scene_jobs, slots: ["job"] },
  });
  mocks.jobs.mockResolvedValue({
    data: [{ id: "job", status: "succeeded", result_path: "owner/result" }],
    error: null,
  });
  expect(await startRender("owner", "project", "rev1")).toEqual({
    ok: false,
    code: "not_configured",
  });
  expect(mocks.change).not.toHaveBeenCalled();
  expect(Sandboxes).not.toHaveBeenCalled();
});
it.each([undefined, "cpanel"])(
  "uses Docker and redacts failures with legacy backend %s",
  async (backend) => {
    vi.stubEnv("RENDER_BACKEND", backend);
    const completed = {
      ...project,
      status: "done",
      scene_jobs: { ...project.scene_jobs, slots: ["job"] },
    };
    mocks.load.mockResolvedValue(completed);
    mocks.jobs.mockResolvedValue({
      data: [{ id: "job", status: "succeeded", result_path: "owner/result", kind: "image" }],
      error: null,
    });
    const claim = { ...completed, status: "rendering" };
    mocks.change.mockResolvedValue(claim);
    mockRenderStore();
    const head = vi.spyOn(r2, "r2Head").mockResolvedValue(null);
    vi.stubEnv("DOCKER_ID", "test");
    vi.stubEnv("DOCKER_PAT", "test");
    vi.stubEnv("R2_ACCOUNT_ID", "1234567890123456");
    vi.stubEnv("R2_ACCESS_KEY_ID", "test");
    vi.stubEnv("R2_SECRET_ACCESS_KEY", "test");
    vi.stubEnv("R2_BUCKET", "test-bucket");
    const get = vi
      .spyOn(r2, "presignGet")
      .mockReturnValue("https://example.test/a?X-Amz-Signature=secret");
    const put = vi
      .spyOn(r2, "presignPut")
      .mockReturnValue("https://example.test/b?X-Amz-Signature=secret");
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const fork = {
      name: "sandboxes/test",
      waitUntilRunning: vi.fn().mockResolvedValue(undefined),
      files: { write: vi.fn().mockResolvedValue(undefined) },
      processes: {
        start: vi.fn().mockResolvedValue({ name: "processes/test" }),
        get: vi.fn().mockResolvedValue({
          state: "exited",
          exitCode: 137,
          readOutput: async () => ({
            chunks: [
              {
                stream: "stderr",
                data: new TextEncoder().encode(
                  "out of memory https://example.test/a?X-Amz-Signature=secret",
                ),
              },
            ],
          }),
        }),
      },
      delete: vi.fn().mockResolvedValue(undefined),
    };
    const restore = vi.fn().mockResolvedValue(fork);
    vi.mocked(Sandboxes).mockImplementation(function () {
      return {
        snapshots: { get: async () => ({ restore }) },
      } as unknown as Sandboxes;
    });
    try {
      expect(await startRender("owner", "project", "rev1")).toEqual({ ok: true });
      await vi.waitFor(() => expect(fork.delete).toHaveBeenCalledOnce());
      expect(log).toHaveBeenCalledWith("[editor] render failed", "project", "[worker] exit 137");
      expect(log).toHaveBeenCalledWith(
        "[editor] worker diagnostic",
        "project",
        "out of memory [URL redacted]",
      );
      expect(JSON.stringify(log.mock.calls)).not.toContain("secret");
      expect(mocks.change).toHaveBeenCalledWith(claim, {
        status: "failed",
        error_message: "Render failed. Retry Render MP4 using your existing scenes.",
      });
      expect(restore).toHaveBeenCalledWith({
        displayName: expect.stringMatching(/^flow-render-[a-f0-9]{16}$/),
      });
      restore.mockRejectedValueOnce(new Error("alreadyExists"));
      expect(await startRender("owner", "project", "rev1")).toEqual({ ok: true });
      await vi.waitFor(() =>
        expect(log).toHaveBeenCalledWith(
          "[editor] render failed",
          "project",
          "[restore] alreadyExists",
        ),
      );
      expect(restore.mock.calls[1]![0].displayName).not.toBe(restore.mock.calls[0]![0].displayName);
      expect(fork.delete).toHaveBeenCalledOnce();
      expect(fork.processes.start).toHaveBeenCalledOnce();
    } finally {
      head.mockRestore();
      get.mockRestore();
      put.mockRestore();
      log.mockRestore();
    }
  },
);
describe("Editor scene queue", () => {
  it.each([undefined, 1])(
    "enriches video requests and limits references (onlyIndex %s)",
    async (onlyIndex) => {
      const assets = ["Ada", "Wash", "Ax", "Hill", "Sun", "Untagged"].map((name, i) => ({
        id: name,
        name,
        kind: i === 1 ? "style" : "character",
        description: `detail ${i}`,
        imageInputId: `input-${i}`,
      }));
      const target = { ...scene, assetIds: ["Ada", "Hill", "Ax", "Sun"] };
      const model = { model_key: "video.veo-3.1-lite", provider: "flow2api", kind: "video" };
      mocks.catalog.mockResolvedValue({ models: [model] });
      mocks.owned.mockResolvedValue(["input-0", "input-1", "input-3", "input-4"]);
      mocks.load.mockResolvedValue({
        ...project,
        assets,
        scene_mode: "video",
        storyboard: { ...storyboard, scenes: onlyIndex ? [scene, target] : [target] },
        scene_jobs: {
          ...project.scene_jobs,
          modelKey: model.model_key,
          onlyIndex,
          slots: onlyIndex ? [null, null] : [null],
        },
      });
      mocks.submit.mockResolvedValue({ ok: true, jobIds: ["new"] });
      mocks.change.mockResolvedValue(null);
      await feedScenes("owner", "project");
      expect(mocks.owned).toHaveBeenCalledWith("owner", assets.slice(0, 5));
      expect(mocks.submit).toHaveBeenCalledWith(
        "owner",
        `editor-same-run-${onlyIndex ?? 0}`,
        [
          expect.objectContaining({
            imageMode: "reference",
            imageIds: ["input-0", "input-1", "input-3"],
            prompt: expect.stringContaining(
              "Trees\nCharacter: Ada — detail 0\nStyle: Wash — detail 1",
            ),
          }),
        ],
        1,
        1,
        "editor",
      );
      expect(mocks.submit.mock.calls[0]?.[2][0].prompt).not.toContain("Untagged");
    },
  );
  it.each(["image", "unsupported", "expired"])(
    "keeps enriched text without unusable references: %s",
    async (mode) => {
      mocks.load.mockResolvedValue({
        ...project,
        scene_mode: mode === "image" ? "image" : "video",
        assets: [
          {
            id: "look",
            kind: "style",
            name: "Ink",
            description: "a".repeat(4000),
            imageInputId: "gone",
          },
        ],
      });
      mocks.catalog.mockResolvedValue({
        models: [
          {
            model_key: project.scene_jobs.modelKey,
            kind: "video",
            provider: mode === "expired" ? "topapi" : "flow2api",
          },
        ],
      });
      mocks.owned.mockResolvedValue([]);
      mocks.submit.mockResolvedValue({ ok: true, jobIds: ["new"] });
      mocks.change.mockResolvedValue(null);
      await feedScenes("owner", "project");
      const item = mocks.submit.mock.calls[0]?.[2][0];
      expect(item.prompt).toContain("Style: Ink");
      expect(item.prompt.length).toBeLessThanOrEqual(4000);
      expect(item.prompt).toContain("Titles are added later.");
      expect(item).not.toHaveProperty("imageMode");
      expect(item).not.toHaveProperty("imageIds");
      expect(mocks.owned).toHaveBeenCalledTimes(mode === "expired" ? 1 : 0);
    },
  );
  it("uses supported source shapes for cropped outputs", () => {
    expect(sourceRatio("image", "4:5")).toBe("1:1");
    expect(sourceRatio("video", "1:1")).toBe("9:16");
    expect(sourceRatio("video", "4:5")).toBe("9:16");
    expect(sourceRatio("video", "16:9")).toBe("16:9");
  });
  it("reads legacy arrays and separates pending jobs from uncertain and cancelled outcomes", () => {
    const slots = sceneSlots({ scene_jobs: ["a", "b", "c", "missing", null] } as Project);
    expect(
      summarizeScenes(slots, [
        { id: "a", status: "dispatching", result_path: null },
        { id: "b", status: "canceled", result_path: null },
        { id: "c", status: "needs_review", result_path: null },
      ]),
    ).toMatchObject({ total: 5, active: 1, review: 2, failed: 1, ready: false });
  });
  it("refuses generation or storyboard writes from a stale tab", async () => {
    mocks.load.mockResolvedValue({ ...project, status: "storyboard" });
    expect(await generateScenes("owner", "project", "image", "old", 1)).toEqual({
      ok: false,
      code: "project_changed",
    });
    expect(await saveEditorStoryboard("owner", "project", storyboard, "old")).toEqual({
      ok: false,
    });
    expect(
      await saveEditorStoryboard(
        "owner",
        "project",
        { ...storyboard, scenes: [{ ...scene, end: 500 }] },
        "rev1",
      ),
    ).toEqual({ ok: false });
    expect(mocks.change).not.toHaveBeenCalled();
  });
  it.each(["concurrency_limit", "rate_limit"])(
    "waits for %s and reuses the same reservation key",
    async (code) => {
      vi.useFakeTimers();
      mocks.load
        .mockResolvedValueOnce(project)
        .mockResolvedValueOnce(project)
        .mockResolvedValue(null);
      mocks.submit
        .mockResolvedValueOnce({ ok: false, code, limit: 2 })
        .mockResolvedValueOnce({ ok: true, jobIds: ["a"] });
      mocks.change.mockResolvedValue(project);
      const feeding = feedScenes("owner", "project");
      await vi.advanceTimersByTimeAsync(17000);
      await feeding;
      expect(mocks.submit).toHaveBeenCalledTimes(2);
      expect(mocks.submit.mock.calls[0]?.[1]).toBe(mocks.submit.mock.calls[1]?.[1]);
      expect(mocks.submit).toHaveBeenCalledWith(
        "owner",
        "editor-same-run-0",
        [expect.objectContaining({ aspectRatio: "1:1" })],
        1,
        1,
        "editor",
      );
      expect(mocks.change).toHaveBeenCalledWith(project, {
        scene_jobs: expect.objectContaining({ slots: ["a"] }),
      });
    },
  );
  it("finishes generation when every scene has a real asset", async () => {
    mocks.load.mockResolvedValue({ ...project, scene_jobs: ["a"] });
    mocks.jobs.mockResolvedValue({
      data: [{ id: "a", status: "succeeded", result_path: "owner/a.png" }],
    });
    await feedScenes("owner", "project");
    expect(mocks.change).toHaveBeenCalledWith(expect.anything(), {
      status: "storyboard",
      error_message: null,
    });
    expect(mocks.submit).not.toHaveBeenCalled();
  });
  it("keeps completed scenes on retry and checks price and balance before starting", async () => {
    const retry = {
      ...project,
      status: "failed",
      scene_jobs: ["a", "b"],
      storyboard: { ...storyboard, scenes: [scene, scene] },
    };
    mocks.load.mockResolvedValue(retry);
    mocks.jobs.mockResolvedValue({
      data: [
        { id: "a", status: "succeeded", result_path: "owner/a.png" },
        { id: "b", status: "failed", result_path: null },
      ],
    });
    mocks.catalog.mockResolvedValue({
      ready: { image: true },
      models: [{ model_key: "image.demo", kind: "image", provider: "topapi", credits: 1 }],
    });
    mocks.wallet
      .mockResolvedValueOnce({ data: { balance: 0 } })
      .mockResolvedValue({ data: { balance: 1 } });
    expect(await generateScenes("owner", "project", "image", "rev1", 1)).toMatchObject({
      ok: false,
      code: "insufficient_credits",
    });
    expect(await generateScenes("owner", "project", "image", "rev1", 2)).toMatchObject({
      ok: false,
      code: "quote_changed",
    });
    expect(mocks.change).not.toHaveBeenCalled();
    mocks.change.mockResolvedValue(retry);
    expect(await generateScenes("owner", "project", "image", "rev1", 1)).toEqual({
      ok: true,
      count: 1,
      total: 1,
    });
    expect(mocks.change).toHaveBeenCalledWith(
      retry,
      expect.objectContaining({ scene_jobs: expect.objectContaining({ slots: ["a", null] }) }),
    );
  });
  it("regenerates one scene with a server quote and preserves the other slots", async () => {
    const readyProject = {
      ...project,
      status: "storyboard",
      scene_mode: "image",
      storyboard: { ...storyboard, scenes: [scene, { ...scene, narration: "Two" }] },
      scene_jobs: { ...project.scene_jobs, slots: ["old-a", "old-b"] },
    };
    mocks.load.mockResolvedValue(readyProject);
    mocks.jobs.mockResolvedValue({
      data: [
        { id: "old-a", status: "succeeded", result_path: "owner/a.png" },
        { id: "old-b", status: "succeeded", result_path: "owner/b.png" },
      ],
    });
    mocks.catalog.mockResolvedValue({
      starterEnabled: false,
      ready: { image: true },
      models: [{ model_key: "image.demo", kind: "image", provider: "topapi", credits: 7 }],
    });
    mocks.wallet.mockResolvedValue({ data: { balance: 10 } });
    mocks.change.mockResolvedValue({ ...readyProject, status: "generating" });

    await expect(regenerateScene("owner", "project", 0, "rev1", 7)).resolves.toEqual({
      ok: true,
      count: 1,
      total: 7,
    });
    expect(mocks.change).toHaveBeenCalledWith(
      readyProject,
      expect.objectContaining({
        status: "generating",
        scene_jobs: expect.objectContaining({ slots: [null, "old-b"] }),
      }),
    );
  });
  it("clears the single-scene target when the selected scene finishes", async () => {
    const regenerating = {
      ...project,
      status: "generating",
      scene_jobs: {
        ...project.scene_jobs,
        slots: ["new-a", "old-b"],
        onlyIndex: 0,
      },
    };
    mocks.load.mockResolvedValue(regenerating);
    mocks.jobs.mockResolvedValue({
      data: [
        { id: "new-a", status: "succeeded", result_path: "owner/a.png" },
        { id: "old-b", status: "succeeded", result_path: "owner/b.png" },
      ],
    });
    await feedScenes("owner", "project");
    expect(mocks.change).toHaveBeenCalledWith(
      regenerating,
      expect.objectContaining({
        status: "storyboard",
        scene_jobs: expect.not.objectContaining({ onlyIndex: expect.anything() }),
      }),
    );
  });
});

it.each([
  ["image", "topapi", "PROVIDER_OVERLOADED", true],
  ["image", "flow2api", "PROVIDER_OVERLOADED", true],
  ["image", "jcsdo", "PROVIDER_OVERLOADED", false],
  ["image", "topapi", "unknown", false],
  ["video", "topapi", "PROVIDER_OVERLOADED", false],
])(
  "restricts automatic recovery to primary Editor image overloads (%s %s %s)",
  async (kind, provider, error_code, allowed) => {
    vi.useFakeTimers();
    vi.stubEnv("EDITOR_JENCA_FAILOVER", "true")
      .stubEnv("JENCA_API_KEY", "test")
      .stubEnv("JENCA_IMAGE_MAX_CREDITS", "50");
    mocks.load
      .mockResolvedValueOnce({
        ...project,
        scene_mode: kind,
        scene_jobs: { ...project.scene_jobs, slots: ["source"] },
      })
      .mockResolvedValue(null);
    mocks.jobs.mockResolvedValue({
      data: [
        {
          id: "source",
          status: "failed",
          kind,
          provider,
          error_code,
          credits: 1,
          result_path: null,
        },
      ],
    });
    mocks.rpc.mockResolvedValue({ data: "reserved", error: null });
    const task = feedScenes("owner", "project");
    await vi.advanceTimersByTimeAsync(2000);
    await task;
    if (allowed) {
      expect(mocks.rpc).toHaveBeenCalledWith("reserve_editor_image_failover", {
        _user: "owner",
        _project: "project",
        _source: "source",
        _revision: "rev1",
      });
      expect(mocks.change).not.toHaveBeenCalled();
    } else expect(mocks.rpc).not.toHaveBeenCalled();
    expect(mocks.submit).not.toHaveBeenCalled();
  },
);

describe("Editor model selection and quotes", () => {
  const models = [
    {
      model_key: "image.expensive",
      kind: "image",
      provider: "topapi",
      label: "TopAPI · Premium",
      credits: 9,
    },
    {
      model_key: "video.omni-1.2-flash",
      kind: "video",
      provider: "flow2api",
      label: "Flow2API · Omni Flash",
      credits: 999,
      video_rates: { low: 1, high: 2, lowExtra: 3, highExtra: 4 },
    },
    {
      model_key: "video.top",
      kind: "video",
      provider: "topapi",
      label: "TopAPI · Clip",
      credits: 18,
    },
    {
      model_key: "video.omni-1.2-flash-extend",
      kind: "video",
      provider: "flow2api",
      label: "Extend",
      credits: 1,
    },
    {
      model_key: "video.unsupported",
      kind: "video",
      provider: "flow2api",
      label: "Unsupported",
      credits: 1,
    },
    {
      model_key: "image.demo",
      kind: "image",
      provider: "topapi",
      label: "Basic · TopAPI",
      credits: 3,
    },
  ];
  function setup() {
    mocks.catalog.mockResolvedValue({
      starterEnabled: false,
      ready: { image: true, topapiVideo: true, flowVideo: true },
      models,
    });
    mocks.wallet.mockResolvedValue({ data: { balance: 1000 } });
    mocks.jobs.mockResolvedValue({ data: [] });
    mocks.load.mockResolvedValue({ ...project, status: "storyboard", scene_jobs: null });
    mocks.change.mockResolvedValue(null);
  }
  it("returns every eligible model sorted by authoritative cost and customer labels", async () => {
    setup();
    const result = await sceneQuote(
      { ...project, storyboard: { ...storyboard, scenes: [scene, scene] } } as Project,
      null,
    );
    expect(result.image).toMatchObject({
      modelKey: "image.demo",
      credits: 6,
      perScene: 3,
      count: 2,
      free: 0,
      singleCredits: 3,
    });
    expect(result.image?.models.map((m) => [m.modelKey, m.label, m.credits])).toEqual([
      ["image.demo", "Basic", 6],
      ["image.expensive", "Premium", 18],
    ]);
    expect(result.video?.models.map((m) => [m.modelKey, m.perScene, m.credits])).toEqual([
      ["video.omni-1.2-flash", 16, 32],
      ["video.top", 18, 36],
    ]);
    expect(result.video?.models[0]?.label).toBe("Omni Flash");
    // TopAPI's same per-second model is priced for its fixed 10s, not Flow's 8s.
    mocks.catalog.mockResolvedValue({
      starterEnabled: false,
      ready: { topapiVideo: true },
      models: [{ ...models[1], provider: "topapi" }],
    });
    expect((await sceneQuote(project as Project, null)).video?.perScene).toBe(20);
  });
  it("quotes and reserves the exact ready TopAPI Omni key at its 10-second price", async () => {
    setup();
    mocks.catalog.mockResolvedValue({
      starterEnabled: false,
      ready: { topapiVideo: true, flowVideo: true },
      models: [
        {
          ...models[1],
          model_key: "omni-1.2-flash",
          provider: "topapi",
          credits: 20,
          label: "TopAPI · Omni 1.2 Flash",
        },
        { ...models[1], model_key: "video.omni-1.2-flash", label: "Flow2API · Omni Flash" },
      ],
    });
    const quotes = await sceneQuote(project as Project, null);
    expect(quotes.video?.models.map((model) => model.modelKey)).toEqual([
      "video.omni-1.2-flash",
      "omni-1.2-flash",
    ]);
    expect(quotes.video?.models[1]).toMatchObject({
      modelKey: "omni-1.2-flash",
      label: "Omni 1.2 Flash",
      perScene: 20,
      credits: 20,
    });
    const original = { ...project, status: "storyboard", scene_jobs: null };
    mocks.load.mockResolvedValueOnce(original).mockResolvedValue(null);
    mocks.change.mockResolvedValue(original);
    expect(
      await generateScenes("owner", "project", "video", "rev1", 20, "omni-1.2-flash"),
    ).toMatchObject({ ok: true, total: 20 });
    expect(mocks.change).toHaveBeenCalledWith(
      original,
      expect.objectContaining({
        scene_jobs: expect.objectContaining({ modelKey: "omni-1.2-flash", perScene: 20 }),
      }),
    );
  });
  it("applies allowance and reusable scene counts to each model quote", async () => {
    setup();
    mocks.catalog.mockResolvedValue({ starterEnabled: true, ready: { image: true }, models });
    mocks.wallet.mockResolvedValue({ data: { balance: 1000, free_images: 1, free_videos: 0 } });
    const result = await sceneQuote(
      { ...project, storyboard: { ...storyboard, scenes: [scene, scene, scene] } } as Project,
      { total: 3, done: 1, failed: 2, active: 0, review: 0, ready: false },
    );
    expect(result.image?.models.map((m) => [m.count, m.free, m.credits, m.singleCredits])).toEqual([
      [2, 1, 3, 0],
      [2, 1, 9, 0],
    ]);
  });
  it.each(["missing", "video.top", "video.omni-1.2-flash-extend", ""])(
    "rejects invalid/wrong-kind selection %s",
    async (key) => {
      setup();
      expect(await generateScenes("owner", "project", "image", "rev1", 3, key)).toEqual({
        ok: false,
        code: "unknown_model",
      });
      expect(mocks.change).not.toHaveBeenCalled();
    },
  );
  it("rejects disabled routes and non-editor video models", async () => {
    setup();
    mocks.catalog.mockResolvedValue({
      starterEnabled: false,
      ready: { image: true, flowVideo: false, topapiVideo: false },
      models,
    });
    expect(
      await generateScenes("owner", "project", "video", "rev1", 16, "video.omni-1.2-flash"),
    ).toMatchObject({ code: "unknown_model" });
    setup();
    expect(
      await generateScenes("owner", "project", "video", "rev1", 1, "video.unsupported"),
    ).toMatchObject({ code: "unknown_model" });
  });
  it.each([
    [undefined, "image.demo", 3],
    ["image.expensive", "image.expensive", 9],
  ] as const)("reserves selected/default model %s", async (key, selected, price) => {
    setup();
    const original = { ...project, status: "storyboard", scene_jobs: null };
    mocks.load.mockResolvedValueOnce(original).mockResolvedValue(null);
    mocks.change.mockResolvedValue(original);
    expect(await generateScenes("owner", "project", "image", "rev1", price, key)).toMatchObject({
      ok: true,
      total: price,
    });
    expect(mocks.change).toHaveBeenCalledWith(
      original,
      expect.objectContaining({
        scene_jobs: expect.objectContaining({ modelKey: selected, perScene: price }),
      }),
    );
  });
  it("defaults omitted selection to cheapest even when an older run chose another model", async () => {
    setup();
    const original = {
      ...project,
      status: "failed",
      scene_jobs: { ...project.scene_jobs, modelKey: "image.expensive" },
    };
    mocks.load.mockResolvedValueOnce(original).mockResolvedValue(null);
    mocks.change.mockResolvedValue(original);
    expect(await generateScenes("owner", "project", "image", "rev1", 3)).toMatchObject({
      ok: true,
      total: 3,
    });
    expect(mocks.change).toHaveBeenCalledWith(
      original,
      expect.objectContaining({ scene_jobs: expect.objectContaining({ modelKey: "image.demo" }) }),
    );
  });
  it("rechecks authoritative price rather than accepting a selected model's client quote", async () => {
    setup();
    expect(
      await generateScenes("owner", "project", "video", "rev1", 999, "video.omni-1.2-flash"),
    ).toMatchObject({ code: "quote_changed" });
    expect(mocks.change).not.toHaveBeenCalled();
  });
  it.each(["retry", "regenerate"])("retains an expensive stored model on %s", async (action) => {
    setup();
    const original = {
      ...project,
      status: "failed",
      scene_jobs: { ...project.scene_jobs, modelKey: "image.expensive", slots: ["old"] },
    };
    mocks.load.mockResolvedValueOnce(original).mockResolvedValue(null);
    mocks.jobs.mockResolvedValue({
      data: [{ id: "old", status: "failed", model_key: "image.expensive" }],
    });
    mocks.change.mockResolvedValue(original);
    const result =
      action === "retry"
        ? await generateScenes("owner", "project", "image", "rev1", 9, "image.expensive")
        : await regenerateScene("owner", "project", 0, "rev1", 9);
    expect(result).toMatchObject({ ok: true, total: 9 });
    expect(mocks.change).toHaveBeenCalledWith(
      original,
      expect.objectContaining({
        scene_jobs: expect.objectContaining({ modelKey: "image.expensive" }),
      }),
    );
  });
  it("does not replace a disabled stored model during regeneration or explicit retry", async () => {
    setup();
    mocks.load.mockResolvedValue({
      ...project,
      status: "failed",
      scene_jobs: { ...project.scene_jobs, modelKey: "retired" },
    });
    expect(await generateScenes("owner", "project", "image", "rev1", 3, "retired")).toMatchObject({
      code: "unknown_model",
    });
    expect(await regenerateScene("owner", "project", 0, "rev1", 3)).toMatchObject({
      code: "unknown_model",
    });
    expect(mocks.change).not.toHaveBeenCalled();
  });
  it.each(["topapi", "flow2api"])(
    "dispatches exact %s video settings and retains stored route",
    async (provider) => {
      setup();
      mocks.catalog.mockResolvedValue({ models: [{ ...models[1], provider }] });
      const assets = Array.from({ length: 6 }, (_, i) => ({
        id: `a${i}`,
        kind: "character",
        name: `Actor ${i}`,
        description: "look",
        imageInputId: `input-${i}`,
      }));
      mocks.owned.mockResolvedValue(assets.map((a) => a.imageInputId));
      mocks.load.mockResolvedValue({
        ...project,
        scene_mode: "video",
        assets,
        storyboard: { ...storyboard, scenes: [{ ...scene, assetIds: assets.map((a) => a.id) }] },
        scene_jobs: { ...project.scene_jobs, modelKey: "video.omni-1.2-flash" },
      });
      mocks.submit.mockResolvedValue({ ok: true, jobIds: ["new"] });
      await feedScenes("owner", "project");
      const item = mocks.submit.mock.calls[0]?.[2][0];
      expect(item).toMatchObject({
        modelKey: "video.omni-1.2-flash",
        aspectRatio: "9:16",
        seconds: provider === "topapi" ? 10 : 8,
        imageMode: "reference",
        imageIds: assets.slice(0, provider === "topapi" ? 5 : 3).map((a) => a.imageInputId),
      });
      if (provider === "topapi") expect(item).not.toHaveProperty("size");
      else expect(item.size).toBe("720p");
    },
  );
});

describe("Muse editor scenes", () => {
  it.each(["image", "video"] as const)(
    "quotes and reserves %s at the database catalog price",
    async (kind) => {
      const modelKey = `muse.${kind}`;
      const credits = kind === "image" ? 3 : 7;
      mocks.catalog.mockResolvedValue({
        starterEnabled: false,
        ready: { editorImage: true, editorVideo: true },
        models: [
          {
            model_key: modelKey,
            kind,
            provider: "muse2api",
            label: kind === "image" ? "Muse Image" : "Muse Video",
            credits,
          },
        ],
      });
      mocks.wallet.mockResolvedValue({ data: { balance: 100 } });
      mocks.jobs.mockResolvedValue({ data: [] });
      const quote = await sceneQuote(project as Project, null);
      expect(quote[kind]).toMatchObject({ modelKey, perScene: credits, credits });
      const original = { ...project, status: "storyboard", scene_jobs: null };
      mocks.load.mockResolvedValueOnce(original).mockResolvedValue(null);
      mocks.change.mockResolvedValue(original);
      expect(
        await generateScenes("owner", "project", kind, "rev1", credits, modelKey),
      ).toMatchObject({ ok: true, total: credits });
      expect(mocks.change).toHaveBeenCalledWith(
        original,
        expect.objectContaining({
          scene_jobs: expect.objectContaining({ modelKey, perScene: credits }),
        }),
      );
    },
  );
  it.each(["image", "video"] as const)(
    "feeds the exact %s route with editor scope and fixed native controls",
    async (kind) => {
      const modelKey = `muse.${kind}`;
      mocks.load.mockResolvedValue({
        ...project,
        scene_mode: kind,
        aspect_ratio: "1:1",
        scene_jobs: { ...project.scene_jobs, modelKey },
      });
      mocks.catalog.mockResolvedValue({
        models: [{ model_key: modelKey, kind, provider: "muse2api" }],
      });
      mocks.jobs.mockResolvedValue({ data: [] });
      mocks.submit.mockResolvedValue({ ok: true, jobIds: ["muse-job"] });
      mocks.change.mockResolvedValue(null);
      await feedScenes("owner", "project");
      expect(mocks.submit).toHaveBeenCalledWith(
        "owner",
        "editor-same-run-0",
        [
          expect.objectContaining({
            modelKey,
            aspectRatio: "1:1",
            ...(kind === "video" ? { seconds: 5 } : {}),
          }),
        ],
        1,
        1,
        "editor",
      );
      expect(mocks.submit.mock.calls[0]?.[2][0]).not.toHaveProperty("size");
      expect(mocks.change).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ scene_jobs: expect.objectContaining({ slots: ["muse-job"] }) }),
      );
    },
  );
  it("retains square video and safely maps unsupported crops", () => {
    expect(sourceRatio("video", "1:1", "muse.video")).toBe("1:1");
    expect(sourceRatio("video", "4:5", "muse.video")).toBe("9:16");
    expect(sourceRatio("video", "4:3", "muse.video")).toBe("9:16");
  });
});

it.each(["image", "video"] as const)(
  "regenerates one Muse %s scene without rerouting other slots",
  async (kind) => {
    const modelKey = `muse.${kind}`;
    mocks.catalog.mockResolvedValue({
      starterEnabled: false,
      ready: { editorImage: true, editorVideo: true },
      models: [
        {
          model_key: modelKey,
          kind,
          provider: "muse2api",
          label: kind === "image" ? "Muse Image" : "Muse Video",
          credits: 5,
        },
      ],
    });
    mocks.wallet.mockResolvedValue({ data: { balance: 100 } });
    const original = {
      ...project,
      status: "storyboard",
      scene_mode: kind,
      storyboard: { ...storyboard, scenes: [scene, scene] },
      scene_jobs: { ...project.scene_jobs, modelKey, slots: ["old-0", "old-1"] },
    };
    mocks.jobs.mockResolvedValue({
      data: ["old-0", "old-1"].map((id) => ({
        id,
        status: "succeeded",
        result_path: `owner/${id}`,
        kind,
        model_key: modelKey,
        provider: "muse2api",
      })),
    });
    mocks.load.mockResolvedValueOnce(original).mockResolvedValue(null);
    mocks.change.mockResolvedValue(original);
    expect(await regenerateScene("owner", "project", 1, "rev1", 5)).toMatchObject({
      ok: true,
      count: 1,
      total: 5,
    });
    expect(mocks.change).toHaveBeenCalledWith(
      original,
      expect.objectContaining({
        scene_jobs: expect.objectContaining({ modelKey, slots: ["old-0", null], onlyIndex: 1 }),
      }),
    );
  },
);
