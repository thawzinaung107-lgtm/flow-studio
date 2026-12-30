import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import type { ComponentType } from "react";
import { Route } from "@/routes/_authenticated/editor";
import { toast } from "sonner";

const api = vi.hoisted(() => ({
  createHarnessProjectFn: vi.fn(),
  generateHarnessPlanFn: vi.fn(),
  updateProjectAudioMixFn: vi.fn(),
  generateProjectBgmFn: vi.fn(),
  generateProjectVoiceoverFn: vi.fn(),
  listEditorProjectsFn: vi.fn(),
  listEditorVoicesFn: vi.fn(),
  getEditorProjectFn: vi.fn(),
  saveEditorStoryboardFn: vi.fn(),
  saveEditorAssetsFn: vi.fn(),
  uploadVideoInputFn: vi.fn(),
  generateEditorScenesFn: vi.fn(),
  regenerateEditorSceneFn: vi.fn(),
  renderEditorProjectFn: vi.fn(),
  analyzeEditorProjectFn: vi.fn(),
  confirmEditorUploadsFn: vi.fn(),
  createEditorProjectFn: vi.fn(),
  editorLlmExtractAssetsFn: vi.fn(),
  editorLlmPlanScriptFn: vi.fn(),
  editorLlmPolishSceneFn: vi.fn(),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/editor.functions", () => api);
vi.mock("@/lib/studio.functions", () => ({ uploadVideoInputFn: api.uploadVideoInputFn }));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: unknown) => ({ options }),
}));

const projects = ["storyboard", "generating", "rendering", "done", "failed"].map((status, i) => ({
  id: String(i),
  status,
  title: "Project " + i,
  style: "educational",
  aspectRatio: "4:5",
  audioSeconds: 59.9,
}));
const board = {
  title: "",
  summary: "",
  scenes: [
    { start: 0, end: 2, narration: "Hello", visualPrompt: "Sky", motion: "", onScreenText: "" },
  ],
};
afterEach(() => {
  cleanup();
  sessionStorage.clear();
  vi.resetAllMocks();
});

function studio() {
  api.listEditorProjectsFn.mockResolvedValue({ projects: [] });
  const Page = Route.options.component as ComponentType;
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })}
    >
      <Page />
    </QueryClientProvider>,
  );
}
it("defaults to Studio and saves the edited silent plan before quoting and rendering", async () => {
  const p = {
    ...projects[0],
    id: "studio",
    revision: "created",
    status: "uploaded",
    voiceoverMode: "off",
    bgmMode: "off",
    assets: [],
    storyboard: null as typeof board | null,
    sceneItems: [] as unknown[],
    quote: { image: { credits: 17, singleCredits: 4 }, video: null },
    scenes: { ready: false, done: 0 },
    errorMessage: "Vibi MySandbox Suno TopAPI private",
  };
  api.getEditorProjectFn.mockImplementation(async () => ({ ...p }));
  api.createHarnessProjectFn.mockResolvedValue({ ok: true, projectId: p.id, uploads: [] });
  api.generateHarnessPlanFn.mockResolvedValue({
    ok: true,
    title: "Dawn",
    script: null,
    bgmPrompt: null,
    sceneOutline: [{ visualPrompt: "Morning", durationSec: 30 }],
  });
  api.updateProjectAudioMixFn.mockResolvedValue({ ok: true, revision: "mixed" });
  api.saveEditorAssetsFn.mockResolvedValue({ ok: true, revision: "assets" });
  api.saveEditorStoryboardFn.mockImplementation(async ({ data }) => {
    p.storyboard = data.storyboard;
    p.status = "storyboard";
    p.revision = data.revision === "assets" ? "planned" : "edited";
    return { ok: true, revision: p.revision };
  });
  api.generateEditorScenesFn.mockImplementation(async () => {
    p.revision = "produced";
    p.sceneItems = [
      { status: "succeeded", previewUrl: "https://example.org/sun.jpg", previewType: "image" },
    ];
    p.scenes = { ready: true, done: 1 };
    return { ok: true };
  });
  api.renderEditorProjectFn.mockImplementation(async () => {
    p.status = "rendering";
    return { ok: true };
  });
  studio();
  fireEvent.click(screen.getByText("Native Audio / Silent"));
  expect(screen.queryByText("Voiceover")).not.toBeInTheDocument();
  expect(screen.queryByText("Background Music")).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("Topic / idea"), { target: { value: "Sunrise" } });
  fireEvent.click(screen.getByText("Generate Plan"));
  fireEvent.change(await screen.findByDisplayValue("Morning"), {
    target: { value: "Sunrise over water" },
  });
  fireEvent.click(screen.getAllByText(/Next: Storyboard/)[0]!);
  const prompt = await screen.findByLabelText("Visual prompt 1");
  expect(prompt).toHaveValue("Sunrise over water");
  expect(api.saveEditorStoryboardFn).toHaveBeenCalledWith({
    data: expect.objectContaining({ revision: "assets" }),
  });
  fireEvent.change(prompt, { target: { value: "Sunrise over hills" } });
  expect(api.generateEditorScenesFn).not.toHaveBeenCalled();
  fireEvent.click(screen.getAllByText("Save Storyboard")[0]!);
  await screen.findByText(/Est. 17 credits/);
  fireEvent.click(screen.getAllByText(/Approve & Produce/)[0]!);
  await screen.findByText("Ready");
  expect(api.generateEditorScenesFn).toHaveBeenCalledWith({
    data: { projectId: "studio", mode: "image", revision: "edited", expected: 17 },
  });
  expect(screen.getByRole("img")).toHaveAttribute("src", "https://example.org/sun.jpg");
  fireEvent.click(screen.getAllByText(/Continue to Export/)[0]!);
  fireEvent.click(screen.getAllByText(/Render 1080p MP4/)[0]!);
  await screen.findByRole("progressbar", { name: "Waiting for render worker" });
  expect(api.renderEditorProjectFn).toHaveBeenCalledWith({
    data: { projectId: "studio", revision: "produced" },
  });
  expect(document.body.textContent).not.toMatch(/Vibi|MySandbox|Suno|TopAPI|private/i);
  sessionStorage.removeItem("flow:editor:active-render");
});
it("keeps the generated script editable and sends the chosen music setting on the same project", async () => {
  api.generateHarnessPlanFn.mockResolvedValue({
    ok: true,
    title: "Sky",
    script: "Look up",
    bgmPrompt: "Airy",
    sceneOutline: [{ visualPrompt: "Sky", durationSec: 30 }],
  });
  api.createHarnessProjectFn.mockResolvedValue({ ok: true, projectId: "abc", uploads: [] });
  api.getEditorProjectFn.mockResolvedValue({
    id: "abc",
    revision: "rev",
    status: "uploaded",
    audioPath: "https://example.org/voice",
    bgmPath: "https://example.org/music",
    assets: [],
  });
  api.generateProjectVoiceoverFn.mockResolvedValue({ ok: true });
  api.generateProjectBgmFn.mockResolvedValue({ ok: true });
  studio();
  fireEvent.change(screen.getByLabelText("Topic / idea"), { target: { value: "Clouds" } });
  fireEvent.click(screen.getByText("Generate Plan"));
  fireEvent.change(await screen.findByDisplayValue("Look up"), {
    target: { value: "Edited script" },
  });
  fireEvent.click(screen.getByText("Generate Voiceover"));
  await waitFor(() => expect(screen.getByText("Regenerate Music")).toBeEnabled());
  expect(api.generateProjectVoiceoverFn).toHaveBeenCalledWith({
    data: {
      projectId: "abc",
      script: "Edited script",
      languageCode: "en",
      conceptLanguage: "en",
      followConcept: true,
      voiceSettings: { stability: 0.5, speed: 1 },
    },
  });
  fireEvent.click(screen.getByLabelText("Instrumental"));
  fireEvent.click(screen.getByText("Regenerate Music"));
  await waitFor(() =>
    expect(api.generateProjectBgmFn).toHaveBeenCalledWith({
      data: { projectId: "abc", mode: "simple", prompt: "Airy", instrumental: false },
    }),
  );
  expect(api.createHarnessProjectFn).toHaveBeenCalledTimes(1);
  expect(document.querySelectorAll("audio[controls]")).toHaveLength(2);
});

it("browses neutral voice labels, selects a voice and generates in the selected language", async () => {
  api.listEditorVoicesFn.mockResolvedValue({
    defaultVoiceId: "a",
    voices: [
      {
        id: "a",
        name: "Aria",
        gender: "Female",
        accent: "American",
        previewUrl: "https://example.org/aria.mp3",
      },
      { id: "b", name: "Alex", gender: "Male", accent: "British", previewUrl: null },
    ],
  });
  api.createHarnessProjectFn.mockResolvedValue({ ok: true, projectId: "abc", uploads: [] });
  api.getEditorProjectFn.mockResolvedValue({
    id: "abc",
    revision: "rev",
    status: "uploaded",
    assets: [],
  });
  api.generateProjectVoiceoverFn.mockResolvedValue({ ok: true });
  studio();
  fireEvent.click(await screen.findByRole("button", { name: /Aria · Female · American/ }));
  expect(screen.getByRole("button", { name: "Preview Aria" })).toBeInTheDocument();
  expect(document.body.textContent).not.toMatch(
    /Vibi|ElevenLabs|MiniMax|CapCut|MySandbox|Suno|TopAPI/i,
  );
  fireEvent.change(screen.getByLabelText("Search voices"), { target: { value: "Alex" } });
  await waitFor(() =>
    expect(api.listEditorVoicesFn).toHaveBeenCalledWith({ data: { search: "Alex" } }),
  );
  fireEvent.click(await screen.findByRole("button", { name: "Alex · Male · British" }));
  fireEvent.change(screen.getByLabelText("Language"), { target: { value: "my" } });
  fireEvent.change(screen.getByLabelText("Script"), { target: { value: "မင်္ဂလာပါ" } });
  fireEvent.click(screen.getByText("Generate Voiceover"));
  await waitFor(() =>
    expect(api.generateProjectVoiceoverFn).toHaveBeenCalledWith({
      data: {
        projectId: "abc",
        voiceId: "b",
        languageCode: "my",
        script: "မင်္ဂလာပါ",
        conceptLanguage: "my",
        followConcept: true,
        voiceSettings: { stability: 0.5, speed: 1 },
      },
    }),
  );
});

function detail(overrides: Record<string, unknown> = {}) {
  return {
    ...projects[0],
    revision: "rev1",
    assets: [],
    storyboard: structuredClone(board),
    voiceoverMode: "off",
    bgmMode: "off",
    sceneMode: "image",
    scriptDraft: "A flight",
    llm: { configured: true, capabilities: { extractAssets: true, polishPrompt: true } },
    quote: { image: { credits: 1, count: 1, singleCredits: 1 }, video: null },
    sceneItems: [],
    ...overrides,
  };
}
async function openProject(p = detail()) {
  api.listEditorProjectsFn.mockResolvedValue({ projects });
  api.getEditorProjectFn.mockResolvedValue(p);
  const Page = Route.options.component as ComponentType;
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })}
    >
      <Page />
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Projects" }));
  fireEvent.click(await screen.findByRole("button", { name: /Project 0/ }));
  await waitFor(() =>
    expect(api.getEditorProjectFn).toHaveBeenCalledWith({ data: { projectId: "0" } }),
  );
  return p;
}
const primary = (name: RegExp) => screen.getAllByRole("button", { name })[0]!;

it("keeps spoken language independent and reuses voice tuning on regeneration", async () => {
  await openProject(detail({ voiceoverMode: "ai", languageCode: "my", voiceId: "a" }));
  await screen.findByLabelText("Visual prompt 1");
  fireEvent.click(primary(/1\s*Setup/));
  expect(screen.getByLabelText("Spoken Language")).toHaveValue("my");
  fireEvent.change(screen.getByLabelText("Spoken Language"), { target: { value: "ja" } });
  fireEvent.change(screen.getByLabelText("Language"), { target: { value: "en" } });
  fireEvent.click(screen.getByText("Voice tuning"));
  fireEvent.change(screen.getByLabelText("Stability"), { target: { value: "0" } });
  fireEvent.change(screen.getByLabelText("Speed"), { target: { value: "0.85" } });
  fireEvent.click(primary(/3\s*Produce/));
  fireEvent.click(screen.getByText("Audio Mix"));
  api.generateProjectVoiceoverFn.mockResolvedValue({ ok: true });
  fireEvent.click(await screen.findByText("Generate Voiceover"));
  await waitFor(() =>
    expect(api.generateProjectVoiceoverFn).toHaveBeenCalledWith({
      data: {
        projectId: "0",
        script: "A flight",
        voiceId: "a",
        languageCode: "ja",
        conceptLanguage: "en",
        followConcept: false,
        voiceSettings: { stability: 0, speed: 0.85 },
      },
    }),
  );
});

it("round-trips custom music between setup and audio mix and omits hidden lyrics", async () => {
  const prompt = "soft ".repeat(100).trim();
  await openProject(
    detail({
      bgmMode: "ai",
      bgmPrompt: prompt,
      bgmVolumeDb: -6,
      instrumental: false,
      musicSettings: {
        mode: "custom",
        title: "Sunset",
        tags: "Jazz",
        negativeTags: "Drums",
        lyrics: "Stay",
      },
      bgmPath: "https://example.org/music",
      voiceoverMode: "ai",
      languageCode: "",
      conceptLanguage: "my",
      followConcept: false,
      voiceSettings: { stability: 1, speed: 1.15 },
    }),
  );
  await screen.findByLabelText("Visual prompt 1");
  fireEvent.click(primary(/1\s*Setup/));
  expect(screen.getByLabelText("Language")).toHaveValue("my");
  expect(screen.getByLabelText("Spoken Language")).toHaveValue("");
  expect(screen.getByLabelText("Speed")).toHaveValue("1.15");
  expect(screen.getByLabelText("Track Title")).toHaveValue("Sunset");
  expect(screen.getByLabelText("Lyrics")).toHaveValue("Stay");
  fireEvent.click(screen.getByText("Warm Acoustic"));
  fireEvent.change(screen.getByLabelText("Track Title"), { target: { value: "Dawn" } });
  fireEvent.click(primary(/3\s*Produce/));
  fireEvent.click(screen.getByText("Audio Mix"));
  expect(await screen.findByLabelText("Style & Tempo Tags")).toHaveValue("Warm Acoustic");
  expect(screen.getByLabelText("Track Title")).toHaveValue("Dawn");
  expect(screen.getByLabelText("BGM volume")).toHaveValue("-6");
  expect(document.body.textContent).not.toMatch(/Vibi|ElevenLabs|MySandbox|Suno|TopAPI/i);
  fireEvent.change(screen.getByLabelText("Exclude (Negative Tags)"), { target: { value: "Bass" } });
  fireEvent.change(screen.getByLabelText("Lyrics"), { target: { value: "Sky" } });
  api.generateProjectBgmFn.mockResolvedValue({ ok: true });
  fireEvent.click(screen.getByText("Regenerate Music"));
  const options = { mode: "custom", title: "Dawn", tags: "Warm Acoustic", negativeTags: "Bass" };
  await waitFor(() =>
    expect(api.generateProjectBgmFn).toHaveBeenCalledWith({
      data: {
        projectId: "0",
        ...options,
        prompt,
        instrumental: false,
        lyrics: "Sky",
      },
    }),
  );
  await waitFor(() => expect(screen.getByLabelText("Instrumental")).toBeEnabled());
  fireEvent.click(screen.getByLabelText("Instrumental"));
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  fireEvent.click(primary(/1\s*Setup/));
  expect(screen.queryByLabelText("Lyrics")).not.toBeInTheDocument();
  expect(screen.getByLabelText("Exclude (Negative Tags)")).toHaveValue("Bass");
  fireEvent.click(screen.getByText("Regenerate Music"));
  await waitFor(() =>
    expect(api.generateProjectBgmFn).toHaveBeenLastCalledWith({
      data: {
        projectId: "0",
        ...options,
        prompt,
        instrumental: true,
      },
    }),
  );
  await waitFor(() => expect(screen.getByLabelText("BGM volume")).toBeEnabled());
  api.updateProjectAudioMixFn.mockResolvedValue({ ok: true, revision: "mixed" });
  fireEvent.change(screen.getByLabelText("BGM volume"), { target: { value: "-36" } });
  fireEvent.pointerUp(screen.getByLabelText("BGM volume"));
  await waitFor(() =>
    expect(api.updateProjectAudioMixFn).toHaveBeenCalledWith({
      data: expect.objectContaining({
        bgmVolumeDb: -36,
        bgmPrompt: prompt,
        instrumental: true,
        musicSettings: options,
        revision: "rev1",
      }),
    }),
  );
});

it("keeps a new project's volume local until creation and generates from tags alone", async () => {
  api.createHarnessProjectFn.mockResolvedValue({ ok: true, projectId: "abc", uploads: [] });
  api.getEditorProjectFn.mockResolvedValue({ id: "abc", status: "uploaded", assets: [] });
  api.generateProjectBgmFn.mockResolvedValue({ ok: true });
  studio();
  fireEvent.change(screen.getByLabelText("BGM volume"), { target: { value: "0" } });
  fireEvent.keyUp(screen.getByLabelText("BGM volume"));
  expect(api.createHarnessProjectFn).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Custom"));
  fireEvent.click(screen.getByText("Lofi Chill"));
  fireEvent.click(screen.getByText("Generate Music"));
  await waitFor(() =>
    expect(api.generateProjectBgmFn).toHaveBeenCalledWith({
      data: {
        projectId: "abc",
        mode: "custom",
        tags: "Lofi Chill",
        prompt: "Lofi Chill",
        instrumental: true,
      },
    }),
  );
  expect(api.createHarnessProjectFn).toHaveBeenCalledWith({
    data: expect.objectContaining({ bgmVolumeDb: 0 }),
  });
});

it("opens projects directly in the four-stage Studio and switches storyboard layouts", async () => {
  await openProject();
  await screen.findByLabelText("Visual prompt 1");
  expect(screen.getByRole("navigation", { name: "Editor stages" }).textContent).toBe(
    "1Setup2Storyboard3Produce4Export",
  );
  expect(screen.getByRole("button", { name: /2\s*Storyboard/ })).toHaveAttribute(
    "aria-current",
    "step",
  );
  fireEvent.click(screen.getByRole("button", { name: "List" }));
  expect(screen.getByRole("button", { name: "List" })).toHaveAttribute("aria-pressed", "true");
  fireEvent.click(screen.getByRole("button", { name: "Grid" }));
  expect(screen.getByRole("button", { name: "Grid" })).toHaveAttribute("aria-pressed", "true");
});

it("preserves storyboard edits and prevents production after a rejected save", async () => {
  await openProject();
  const input = await screen.findByLabelText("Visual prompt 1");
  fireEvent.change(input, { target: { value: "Preserve me" } });
  expect(primary(/Approve & Produce/)).toBeDisabled();
  expect(screen.getByText(/Save to refresh estimate/)).toBeInTheDocument();
  api.saveEditorStoryboardFn.mockResolvedValue({ ok: false, detail: "TopAPI SECRET_ERROR" });
  fireEvent.click(primary(/Save Storyboard/));
  await waitFor(() => expect(api.saveEditorStoryboardFn).toHaveBeenCalledOnce());
  await waitFor(() => expect(primary(/Save Storyboard/)).toBeEnabled());
  expect(input).toHaveValue("Preserve me");
  expect(api.generateEditorScenesFn).not.toHaveBeenCalled();
  expect(toast.error).toHaveBeenCalledWith(
    "Could not complete that action. Check your project and try again.",
  );
  expect(document.body.textContent).not.toMatch(/TopAPI|SECRET_ERROR/);
});

it("uses the saved revision and displayed backward-compatible quote for production", async () => {
  const p = await openProject();
  fireEvent.change(await screen.findByLabelText("Visual prompt 1"), {
    target: { value: "Edited sky" },
  });
  api.saveEditorStoryboardFn.mockImplementation(async ({ data }) => {
    p.storyboard = data.storyboard;
    p.revision = "rev2";
    return { ok: true, revision: "rev2" };
  });
  api.generateEditorScenesFn.mockResolvedValue({ ok: true });
  fireEvent.click(primary(/Save Storyboard/));
  await screen.findByText(/Est. 1 credits/);
  fireEvent.click(primary(/Approve & Produce/));
  await waitFor(() =>
    expect(api.generateEditorScenesFn).toHaveBeenCalledWith({
      data: expect.objectContaining({
        projectId: "0",
        mode: "image",
        revision: "rev2",
        expected: 1,
      }),
    }),
  );
});

it("polishes the selected scene without overwriting motion and saves only after review", async () => {
  const p = detail({ storyboard: { ...board, scenes: [{ ...board.scenes[0], motion: "Pan" }] } });
  await openProject(p);
  api.editorLlmPolishSceneFn.mockResolvedValue({ ok: true, visualPrompt: "Blue plane" });
  fireEvent.click(await screen.findByRole("button", { name: /Polish/ }));
  await screen.findByDisplayValue("Blue plane");
  expect(api.editorLlmPolishSceneFn).toHaveBeenCalledWith({
    data: { scene: p.storyboard.scenes[0], assets: [], style: "educational" },
  });
  expect(api.saveEditorStoryboardFn).not.toHaveBeenCalled();
  expect(primary(/Approve & Produce/)).toBeDisabled();
});

it("uploads an asset reference and tags the storyboard before saving", async () => {
  await openProject();
  await screen.findByLabelText("Visual prompt 1");
  fireEvent.click(screen.getByRole("button", { name: /Cast & Assets/ }));
  fireEvent.click(await screen.findByLabelText("Add character"));
  fireEvent.change(screen.getByLabelText("character 1 name"), { target: { value: "Nwe" } });
  fireEvent.change(screen.getByLabelText("character 1 description"), {
    target: { value: "Pilot" },
  });
  api.uploadVideoInputFn.mockResolvedValue({ ok: true, id: "private-image" });
  fireEvent.change(screen.getByLabelText("character 1 reference image"), {
    target: { files: [new File(["image"], "hero.png", { type: "image/png" })] },
  });
  await screen.findByText("Remove image");
  expect(api.uploadVideoInputFn.mock.calls[0]?.[0].data.get("file").name).toBe("hero.png");
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  fireEvent.click(screen.getByRole("button", { name: "Nwe" }));
  expect(screen.getByRole("button", { name: "Nwe" })).toHaveAttribute("aria-pressed", "true");
  api.saveEditorAssetsFn.mockResolvedValue({ ok: false, code: "bad_images" });
  fireEvent.click(primary(/Save Storyboard/));
  await waitFor(() => expect(api.saveEditorAssetsFn).toHaveBeenCalledOnce());
  expect(api.saveEditorAssetsFn.mock.calls[0]?.[0].data).toMatchObject({
    assets: [{ name: "Nwe", description: "Pilot", imageInputId: "private-image" }],
  });
  expect(api.saveEditorStoryboardFn).not.toHaveBeenCalled();
  expect(api.generateEditorScenesFn).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "Nwe" })).toHaveAttribute("aria-pressed", "true");
});

it("locks storyboard editing and new reservations while production is active", async () => {
  await openProject(detail({ status: "generating" }));
  fireEvent.click(await screen.findByRole("button", { name: /2\s*Storyboard/ }));
  expect(await screen.findByLabelText("Visual prompt 1")).toBeDisabled();
  expect(primary(/Approve & Produce/)).toBeDisabled();
  expect(primary(/Save Storyboard/)).toBeDisabled();
});

it("keeps video previews as video media and shows the regeneration quote", async () => {
  await openProject(
    detail({
      sceneMode: "image",
      sceneItems: [
        {
          index: 0,
          jobId: "job-0",
          status: "succeeded",
          kind: "video",
          previewUrl: "https://example.org/scene.mp4",
          previewType: "video",
        },
      ],
    }),
  );
  const video = await screen.findByLabelText("Scene 1 preview");
  expect(video).toHaveProperty("tagName", "VIDEO");
  expect(video).toHaveAttribute("src", "https://example.org/scene.mp4");
  expect(screen.getByRole("button", { name: /Regenerate/ })).toBeEnabled();
});

it("confirms before discarding dirty storyboard edits when opening another project", async () => {
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  await openProject();
  fireEvent.change(await screen.findByLabelText("Visual prompt 1"), {
    target: { value: "Keep this" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Projects" }));
  fireEvent.click(await screen.findByRole("button", { name: /Project 4/ }));
  expect(confirm).toHaveBeenCalledWith("Discard unsaved changes?");
  expect(api.getEditorProjectFn).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  expect(screen.getByLabelText("Visual prompt 1")).toHaveValue("Keep this");
  confirm.mockRestore();
});

it("reopens completed downloads and never exposes provider failures", async () => {
  await openProject(
    detail({
      status: "done",
      scenes: { ready: true, done: 1, total: 1 },
      downloadUrl: "https://example.org/video",
      errorMessage: "TopAPI SECRET_ERROR",
    }),
  );
  expect(await screen.findByRole("link", { name: "Download MP4" })).toHaveAttribute(
    "href",
    "https://example.org/video",
  );
  expect(document.body.textContent).not.toMatch(/TopAPI|SECRET_ERROR/);
});

it("restores the active render and waits for measured progress", async () => {
  sessionStorage.setItem("flow:editor:active-render", "2");
  api.getEditorProjectFn.mockResolvedValue(
    detail({ id: "2", status: "rendering", updatedAt: new Date().toISOString() }),
  );
  studio();
  expect(
    await screen.findByRole("progressbar", { name: "Waiting for render worker" }),
  ).not.toHaveAttribute("aria-valuenow");
  expect(api.getEditorProjectFn).toHaveBeenCalledWith({ data: { projectId: "2" } });
});

const imageModels = [
  {
    modelKey: "image-standard",
    label: "Image Standard",
    perScene: 2,
    credits: 4,
    free: 0,
    singleCredits: 2,
  },
];
const videoModels = [
  {
    modelKey: "video-cinema",
    label: "Cinema",
    perScene: 12,
    credits: 24,
    free: 0,
    singleCredits: 12,
  },
  {
    modelKey: "video-omni-flash",
    label: "Omni 1.2 Flash",
    perScene: 3,
    credits: 6,
    free: 0,
    singleCredits: 3,
  },
  {
    modelKey: "video-motion",
    label: "Motion",
    perScene: 8,
    credits: 16,
    free: 0,
    singleCredits: 8,
  },
];
function modelProject() {
  return detail({
    errorMessage: "Flow2API TopAPI Vibi MySandbox private",
    quote: {
      image: { ...imageModels[0], count: 2, models: imageModels },
      video: { ...videoModels[1], count: 2, models: videoModels },
    },
  });
}

it("offers only active video model options with neutral labels and switches the quote immediately", async () => {
  await openProject(modelProject());
  await screen.findByLabelText("Visual prompt 1");
  expect(screen.getByRole("combobox", { name: "Model" })).toHaveValue("image-standard");
  fireEvent.click(screen.getByRole("button", { name: "Video" }));
  const selector = screen.getByRole("combobox", { name: "Model" });
  expect(
    [...selector.querySelectorAll("option")].map((option) => [option.value, option.textContent]),
  ).toEqual([
    ["video-cinema", "Cinema · 12 credits/scene"],
    ["video-omni-flash", "Omni 1.2 Flash · 3 credits/scene"],
    ["video-motion", "Motion · 8 credits/scene"],
  ]);
  expect(selector).toHaveValue("video-omni-flash");
  expect(screen.getByText(/Est. 6 credits/)).toBeInTheDocument();
  const requests = api.getEditorProjectFn.mock.calls.length;
  fireEvent.change(selector, { target: { value: "video-cinema" } });
  expect(screen.getByText(/Est. 24 credits/)).toBeInTheDocument();
  expect(screen.getByText("12 credits/scene")).toBeInTheDocument();
  expect(api.getEditorProjectFn).toHaveBeenCalledTimes(requests);
  expect(api.generateEditorScenesFn).not.toHaveBeenCalled();
  expect(document.body.textContent).not.toMatch(
    /Flow2API|TopAPI|Vibi|MySandbox|Suno|ElevenLabs|MiniMax|SECRET_ERROR/i,
  );
});

it("sends the selected video model and its matching quote when approved", async () => {
  await openProject(modelProject());
  await screen.findByLabelText("Visual prompt 1");
  fireEvent.click(screen.getByRole("button", { name: "Video" }));
  fireEvent.change(screen.getByRole("combobox", { name: "Model" }), {
    target: { value: "video-motion" },
  });
  expect(screen.getByText(/Est. 16 credits/)).toBeInTheDocument();
  api.generateEditorScenesFn.mockResolvedValue({ ok: true });
  fireEvent.click(primary(/Approve & Produce/));
  await waitFor(() =>
    expect(api.generateEditorScenesFn).toHaveBeenCalledWith({
      data: {
        projectId: "0",
        mode: "video",
        modelKey: "video-motion",
        revision: "rev1",
        expected: 16,
      },
    }),
  );
});

it("resets model selection to the current mode's cheapest active option when switching modes", async () => {
  await openProject(modelProject());
  await screen.findByLabelText("Visual prompt 1");
  fireEvent.click(screen.getByRole("button", { name: "Video" }));
  fireEvent.change(screen.getByRole("combobox", { name: "Model" }), {
    target: { value: "video-cinema" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Image" }));
  expect(screen.getByRole("combobox", { name: "Model" })).toHaveValue("image-standard");
  expect(screen.getByText(/Est. 4 credits/)).toBeInTheDocument();
  expect(screen.queryByRole("option", { name: /Cinema/ })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Video" }));
  expect(screen.getByRole("combobox", { name: "Model" })).toHaveValue("video-omni-flash");
  expect(screen.getByText(/Est. 6 credits/)).toBeInTheDocument();
});

it("does not reuse the previous storyboard after opening a failed analysis", async () => {
  await openProject();
  await screen.findByLabelText("Visual prompt 1");
  api.getEditorProjectFn.mockResolvedValue(
    detail({ id: "4", status: "failed", storyboard: null, errorMessage: "TopAPI SECRET_ERROR" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Projects" }));
  fireEvent.click(await screen.findByRole("button", { name: /Project 4/ }));
  await screen.findByLabelText("Topic / idea");
  expect(screen.getByRole("button", { name: /1\s*Setup/ })).toHaveAttribute("aria-current", "step");
  expect(screen.queryByLabelText("Visual prompt 1")).not.toBeInTheDocument();
  expect(document.body.textContent).not.toMatch(/TopAPI|SECRET_ERROR/);
});

it("keeps current edits and shows only a safe message after an AI failure", async () => {
  await openProject();
  const prompt = await screen.findByLabelText("Visual prompt 1");
  fireEvent.change(prompt, { target: { value: "Keep these clouds" } });
  api.editorLlmPolishSceneFn.mockResolvedValue({
    ok: false,
    code: "llm_unavailable",
    detail: "TopAPI SECRET_ERROR",
  });
  fireEvent.click(screen.getByRole("button", { name: /Polish scene 1/ }));
  await waitFor(() =>
    expect(toast.error).toHaveBeenCalledWith(
      "Could not complete that action. Check your project and try again.",
    ),
  );
  expect(prompt).toHaveValue("Keep these clouds");
  expect(prompt).toBeEnabled();
  expect(api.saveEditorStoryboardFn).not.toHaveBeenCalled();
  expect(document.body.textContent).not.toMatch(/TopAPI|SECRET_ERROR/);
});

it("disables an unavailable video mode while keeping the default image quote usable", async () => {
  await openProject();
  await screen.findByLabelText("Visual prompt 1");
  expect(screen.getByRole("button", { name: "Video" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Image" })).toHaveAttribute("aria-pressed", "true");
  expect(screen.queryByRole("combobox", { name: "Model" })).not.toBeInTheDocument();
  expect(screen.getByText(/Est. 1 credits/)).toBeInTheDocument();
  expect(primary(/Approve & Produce/)).toBeEnabled();
});

it("confirms the single-scene credit quote before regenerating a produced scene", async () => {
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
  await openProject(
    detail({
      sceneItems: [
        {
          index: 0,
          jobId: "job-0",
          status: "succeeded",
          kind: "image",
          previewUrl: "https://example.org/scene.png",
          previewType: "image",
        },
      ],
    }),
  );
  const button = await screen.findByRole("button", { name: "Regenerate scene 1" });
  api.regenerateEditorSceneFn.mockResolvedValue({ ok: true });
  fireEvent.click(button);
  await waitFor(() =>
    expect(api.regenerateEditorSceneFn).toHaveBeenCalledWith({
      data: { projectId: "0", revision: "rev1", sceneIndex: 0, expected: 1 },
    }),
  );
  expect(confirm).toHaveBeenCalledWith("Regenerate scene 1 for 1 credits?");
  expect(screen.getByAltText("Scene 1 preview")).toHaveAttribute(
    "src",
    "https://example.org/scene.png",
  );
  confirm.mockRestore();
});
