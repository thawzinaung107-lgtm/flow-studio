import { beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  reserve: vi.fn(),
  load: vi.fn(),
  change: vi.fn(),
  settings: vi.fn(),
  put: vi.fn(),
  createTask: vi.fn(),
  getTask: vi.fn(),
  downloadAudio: vi.fn(),
  plan: vi.fn(),
}));
vi.mock("@/lib/server/harness-rate-guard.server", () => ({ reserveHarnessAttempt: mocks.reserve }));
vi.mock("@/lib/server/editor-project.server", () => ({
  loadProject: mocks.load,
  changeProject: mocks.change,
  db: {},
  projectFile: vi.fn(),
  projectReferences: vi.fn(),
}));
vi.mock("@/lib/server/env.server", () => ({
  r2Env: () => ({}),
  editorAiKey: vi.fn(),
  dockerSandboxCreds: vi.fn(),
}));
vi.mock("@/lib/server/r2.server", () => ({
  r2Put: mocks.put,
  presignPut: vi.fn(),
  r2Head: vi.fn(),
}));
vi.mock("@/lib/server/voice-catalog.server", () => ({
  voiceSettings: mocks.settings,
  editorVoices: vi.fn(),
}));
vi.mock("@/lib/server/vibi-tts.server", () => ({
  createVibiTts: () => ({
    createTask: mocks.createTask,
    getTask: mocks.getTask,
    downloadAudio: mocks.downloadAudio,
  }),
}));
vi.mock("@/lib/server/editor-llm.server", () => ({ generateHarnessPlan: mocks.plan }));
import { generateProjectVoiceover, generateGuardedHarnessPlan } from "@/lib/server/editor.server";
const planInput = {
  topic: "test",
  language: "en" as const,
  targetSeconds: 30,
  style: "cinematic",
  voiceoverMode: "ai" as const,
  bgmMode: "off" as const,
};
beforeEach(() => {
  vi.clearAllMocks();
  mocks.reserve.mockResolvedValue({ ok: true });
  mocks.load.mockResolvedValue({ id: "project", user_id: "owner", harness_meta: {} });
  mocks.settings.mockResolvedValue({
    enabled: true,
    apiKey: "secret",
    defaultVoiceId: "voice",
    modelId: "model",
  });
  mocks.createTask.mockResolvedValue("history");
  mocks.getTask.mockResolvedValue({
    state: "completed",
    audioUrl: "https://audio.invalid",
    seconds: 3,
  });
  mocks.downloadAudio.mockResolvedValue(new Uint8Array([1, 2]));
  mocks.put.mockResolvedValue(true);
  mocks.change.mockResolvedValue({});
  mocks.plan.mockResolvedValue({ ok: true });
});
it.each(["suspended", "rate_limited", "unavailable"])(
  "does not call VO provider when guard says %s",
  async (code) => {
    mocks.reserve.mockResolvedValue({ ok: false, code });
    expect(await generateProjectVoiceover("owner", "project", "script")).toEqual({
      ok: false,
      code,
    });
    expect(mocks.settings).not.toHaveBeenCalled();
    expect(mocks.createTask).not.toHaveBeenCalled();
    expect(mocks.put).not.toHaveBeenCalled();
  },
);
it.each(["my", "th", ""] as const)(
  "normalizes only spoken Burmese and keeps the draft for %s",
  async (languageCode) => {
    const script = "**သြော်** ။";
    const voiceSettings = { stability: 1, speed: 0.85 } as const;
    expect(
      await generateProjectVoiceover(
        "owner",
        "project",
        script,
        "chosen",
        languageCode,
        voiceSettings,
      ),
    ).toEqual({ ok: true });
    expect(mocks.createTask).toHaveBeenCalledWith({
      voiceId: "chosen",
      modelId: "model",
      text: languageCode === "my" ? "ဪ။" : script,
      ...(languageCode && { languageCode }),
      voiceSettings,
    });
    expect(mocks.change).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        script_draft: script,
        harness_meta: expect.objectContaining({ languageCode, voiceSettings }),
      }),
    );
  },
);
it("does not reserve a paid attempt for empty cleaned narration", async () => {
  expect(await generateProjectVoiceover("owner", "project", "[00:00]", "chosen", "my")).toEqual({
    ok: false,
    code: "invalid_input",
  });
  expect(mocks.reserve).not.toHaveBeenCalled();
  expect(mocks.createTask).not.toHaveBeenCalled();
});
function plannedProject() {
  return {
    id: "project",
    user_id: "owner",
    updated_at: "revision",
    harness_meta: {},
    storyboard: {
      title: "Original title",
      summary: "Original summary",
      scenes: [7, 20, 30].map((end, i) => ({
        start: [0, 7, 20][i],
        end,
        narration: `line ${i}`,
        visualPrompt: `visual ${i}`,
        onScreenText: `title ${i}`,
        motion: "zoom in",
        assetIds: [`asset-${i}`],
      })),
    },
  };
}

function completedVoiceover(seconds?: number | null) {
  mocks.getTask.mockResolvedValue({
    state: "completed",
    audioUrl: "https://audio.invalid",
    seconds,
  });
}

it.each([
  { seconds: 25.81, first: 6.02, second: 17.21 },
  { seconds: 36.123, first: 8.43, second: 24.08 },
])(
  "saves a contiguous storyboard with the $seconds second VO in one CAS",
  async ({ seconds, first, second }) => {
    const project = plannedProject();
    mocks.load.mockResolvedValue(project);
    completedVoiceover(seconds);
    expect(await generateProjectVoiceover("owner", "project", "script")).toEqual({ ok: true });
    expect(project).toEqual(plannedProject());
    expect(mocks.change).toHaveBeenCalledTimes(1);
    const { storyboard } = project;
    expect(mocks.change).toHaveBeenCalledWith(
      project,
      expect.objectContaining({
        audio_path: mocks.put.mock.calls[0]![1],
        audio_seconds: seconds,
        storyboard: {
          ...storyboard,
          scenes: [
            { ...storyboard.scenes[0], start: 0, end: first },
            { ...storyboard.scenes[1], start: first, end: second },
            { ...storyboard.scenes[2], start: second, end: seconds },
          ],
        },
      }),
    );
  },
);

it.each([undefined, null, NaN, Infinity, 0, -1, 0.01, 29.85, 30, 30.1, 30.15])(
  "leaves storyboard out of the VO update for invalid, collapsed or close duration %s",
  async (seconds) => {
    const project = plannedProject();
    mocks.load.mockResolvedValue(project);
    completedVoiceover(seconds);
    expect(await generateProjectVoiceover("owner", "project", "script")).toEqual({ ok: true });
    expect(mocks.change.mock.calls[0]![1]).not.toHaveProperty("storyboard");
    expect(project).toEqual(plannedProject());
  },
);

it.each([null, { scenes: [] }, { scenes: [{ start: 0, end: NaN }] }])(
  "does not replace a missing, empty or invalid storyboard: %j",
  async (storyboard) => {
    mocks.load.mockResolvedValue({ ...plannedProject(), storyboard });
    expect(await generateProjectVoiceover("owner", "project", "script")).toEqual({ ok: true });
    expect(mocks.change.mock.calls[0]![1]).not.toHaveProperty("storyboard");
  },
);

it("returns conflict when VO loses CAS instead of reporting success", async () => {
  const project = plannedProject();
  mocks.load.mockResolvedValue(project);
  completedVoiceover(25.81);
  mocks.change.mockResolvedValue(null);
  expect(await generateProjectVoiceover("owner", "project", "script")).toEqual({
    ok: false,
    code: "conflict",
  });
  expect(mocks.change).toHaveBeenCalledTimes(1);
  expect(mocks.change.mock.calls[0]![1].storyboard.scenes.at(-1).end).toBe(25.81);
  expect(project).toEqual(plannedProject());
});
it("concurrent VO attempts store unique immutable audio keys", async () => {
  const results = await Promise.all([
    generateProjectVoiceover("owner", "project", "one"),
    generateProjectVoiceover("owner", "project", "two"),
  ]);
  expect(results).toEqual([{ ok: true }, { ok: true }]);
  const paths = mocks.put.mock.calls.map((call) => call[1]);
  expect(paths).toHaveLength(2);
  expect(paths[0]).not.toBe(paths[1]);
  for (const path of paths)
    expect(path).toMatch(/^owner\/editor\/project\/voice-over-[0-9a-f-]{36}\.mp3$/);
  expect(mocks.reserve).toHaveBeenCalledWith("owner", "vo");
});
it("blocks paid plans before the LLM call", async () => {
  mocks.reserve.mockResolvedValue({ ok: false, code: "suspended" });
  expect(await generateGuardedHarnessPlan("owner", planInput)).toEqual({
    ok: false,
    code: "suspended",
  });
  expect(mocks.plan).not.toHaveBeenCalled();
});
it("reserves plans before calling the LLM", async () => {
  expect(await generateGuardedHarnessPlan("owner", planInput)).toEqual({ ok: true });
  expect(mocks.reserve).toHaveBeenCalledWith("owner", "plan");
  expect(mocks.plan).toHaveBeenCalledWith(planInput);
});
