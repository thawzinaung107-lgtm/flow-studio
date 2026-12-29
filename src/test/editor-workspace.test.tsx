import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import type { ComponentType } from "react";
import { Route } from "@/routes/_authenticated/editor";
import { toast } from "sonner";

const api = vi.hoisted(() => ({
  listEditorProjectsFn: vi.fn(),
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
async function mount(configured = false) {
  api.listEditorProjectsFn.mockResolvedValue({ projects, analysisConfigured: true });
  api.getEditorProjectFn.mockImplementation(async ({ data: { projectId } }) => ({
    ...projects[Number(projectId)],
    revision: "rev1",
    assets: [],
    scriptDraft: null,
    llm: {
      configured,
      capabilities: {
        extractAssets: configured,
        planFromScript: configured,
        polishPrompt: configured,
      },
    },
    errorMessage: projectId === "4" ? "TopAPI SECRET_ERROR" : null,
    storyboard: projectId === "4" ? null : board,
    quote: { image: { credits: 1, count: 1, singleCredits: 1 }, video: null },
    ...(projectId === "3"
      ? { scenes: { done: 1, total: 1, ready: true, active: 0, review: 0 } }
      : {}),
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
    downloadUrl: projectId === "3" ? "https://example.org/video" : null,
  }));
  const Page = Route.options.component as ComponentType;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  render(
    <QueryClientProvider client={client}>
      <Page />
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByText("Projects"));
  await screen.findByText("Project 0");
}
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

it("keeps one workbench across the mobile tabs and desktop columns", async () => {
  await mount();
  fireEvent.click(screen.getAllByText("Storyboard").at(-1)!);
  const tabs = await screen.findByRole("tablist", { name: "Workbench" });
  expect(tabs).toHaveClass("lg:hidden");
  expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual([
    "Scenes",
    "Assets",
    "Script",
    "Render",
  ]);
  expect(
    screen.getByRole("heading", { name: "Project 0" }).parentElement?.parentElement,
  ).toHaveClass("sticky", "top-0");
  const scenes = screen.getByRole("tabpanel", { name: "Scenes" });
  expect(scenes.parentElement).toHaveClass("lg:grid-cols-[minmax(16rem,32%)_minmax(0,1fr)]");
  for (const name of ["Assets", "Script", "Render", "Scenes"]) {
    const tab = screen.getByRole("tab", { name });
    fireEvent.mouseDown(tab, { button: 0 });
    expect(tab).toHaveAttribute("aria-selected", "true");
    const panel = screen.getByRole("tabpanel", { name });
    expect(panel).toHaveAttribute("data-state", "active");
    expect(panel).toHaveClass("data-[state=inactive]:hidden", "lg:data-[state=inactive]:block");
  }
  expect(screen.getByText("Beat #1")).toBeInTheDocument();
  expect(screen.getByLabelText("Scene 1 Narration")).toHaveClass("leading-relaxed");
  for (const name of ["Auto-extract with AI", "AI Plan Scenes", "Polish with AI"]) {
    expect(screen.getByRole("button", { name })).toBeDisabled();
  }
});

it("extracts unique draft assets, plans scenes and polishes only the selected beat before review and save", async () => {
  await mount(true);
  fireEvent.click(screen.getAllByText("Storyboard").at(-1)!);
  fireEvent.click(await screen.findByLabelText("Add character"));
  fireEvent.change(screen.getByLabelText("character 1 name"), { target: { value: "Nwe" } });
  fireEvent.change(screen.getByLabelText("Script draft"), { target: { value: "A flight" } });
  const prop = { kind: "prop", name: "Plane", description: "Blue" };
  api.editorLlmExtractAssetsFn.mockResolvedValue({
    ok: true,
    assets: [{ ...prop, kind: "character", name: " nwe " }, prop, prop],
  });
  fireEvent.click(screen.getByText("Auto-extract with AI"));
  expect(await screen.findByLabelText("prop 1 name")).toHaveValue("Plane");
  expect(screen.queryByLabelText("prop 2 name")).toBeNull();
  expect(screen.queryByLabelText("character 2 name")).toBeNull();
  expect(api.editorLlmExtractAssetsFn).toHaveBeenCalledWith({
    data: { script: "A flight", transcript: "Hello", style: "educational" },
  });
  const planned = { ...board.scenes[0], visualPrompt: "Runway", motion: "Pan" };
  api.editorLlmPlanScriptFn.mockResolvedValue({
    ok: true,
    storyboard: { ...board, scenes: [planned] },
  });
  fireEvent.click(screen.getByText("AI Plan Scenes"));
  await screen.findByDisplayValue("Runway");
  const request = api.editorLlmPlanScriptFn.mock.calls[0]?.[0].data;
  expect(request).toMatchObject({
    script: "A flight",
    aspectRatio: "4:5",
    style: "educational",
    timings: [{ start: 0, end: 2 }],
  });
  expect(request.assets[1].id).toMatch(/^[a-f0-9-]{36}$/);
  expect(request.assets[1].id).not.toBe(request.assets[0].id);
  fireEvent.click(screen.getByText("Plane"));
  api.editorLlmPolishSceneFn
    .mockResolvedValueOnce({ ok: true, visualPrompt: "Blue plane" })
    .mockResolvedValueOnce({ ok: true, visualPrompt: "Blue plane in sky", motion: "Zoom" });
  fireEvent.click(screen.getByText("Polish with AI"));
  await screen.findByDisplayValue("Blue plane");
  expect(screen.getByLabelText("Scene 1 Motion")).toHaveValue("Pan");
  expect(api.editorLlmPolishSceneFn.mock.calls[0]?.[0].data.scene.assetIds).toEqual([
    request.assets[1].id,
  ]);
  fireEvent.click(screen.getByText("Polish with AI"));
  await screen.findByDisplayValue("Zoom");
  fireEvent.change(screen.getByLabelText("Scene 1 Narration"), { target: { value: "မင်္ဂလာပါ" } });
  expect(api.saveEditorAssetsFn).not.toHaveBeenCalled();
  expect(api.saveEditorStoryboardFn).not.toHaveBeenCalled();
  api.saveEditorAssetsFn.mockResolvedValue({ ok: true, revision: "rev2" });
  fireEvent.click(screen.getByText("Save changes"));
  await waitFor(() => expect(api.saveEditorAssetsFn).toHaveBeenCalledOnce());
  expect(api.saveEditorAssetsFn.mock.calls[0]?.[0].data).toMatchObject({
    assets: request.assets,
    scriptDraft: "A flight",
    storyboard: {
      scenes: [
        { ...planned, visualPrompt: "Blue plane in sky", motion: "Zoom", narration: "မင်္ဂလာပါ" },
      ],
    },
  });
  expect(api.generateEditorScenesFn).not.toHaveBeenCalled();
});

it("creates a first storyboard from the script and audio duration, then saves both together", async () => {
  await mount(true);
  fireEvent.click(screen.getByText("Open project"));
  const script = await screen.findByLabelText("Script draft");
  fireEvent.change(script, { target: { value: "Fly over the city" } });
  const storyboard = { ...board, scenes: [{ ...board.scenes[0], end: 59.9 }] };
  api.editorLlmPlanScriptFn.mockResolvedValue({ ok: true, storyboard });
  api.saveEditorAssetsFn.mockResolvedValue({ ok: true, revision: "rev2" });
  fireEvent.click(screen.getByText("AI Plan Scenes"));
  await screen.findByDisplayValue("Sky");
  expect(api.editorLlmPlanScriptFn.mock.calls[0]?.[0].data).toMatchObject({
    durationSeconds: 59.9,
    timings: undefined,
  });
  fireEvent.click(screen.getByText("Save changes"));
  await waitFor(() =>
    expect(api.saveEditorAssetsFn).toHaveBeenCalledWith({
      data: {
        projectId: "4",
        revision: "rev1",
        assets: [],
        scriptDraft: "Fly over the city",
        storyboard,
      },
    }),
  );
});

it("keeps edits and only shows a safe toast on an AI failure", async () => {
  await mount(true);
  api.editorLlmPolishSceneFn.mockResolvedValue({
    ok: false,
    code: "llm_unavailable",
    detail: "SECRET_ERROR",
  });
  fireEvent.click(screen.getAllByText("Storyboard").at(-1)!);
  fireEvent.click(await screen.findByText("Polish with AI"));
  await waitFor(() =>
    expect(toast.error).toHaveBeenCalledWith("AI Assist is unavailable. Please try again later."),
  );
  expect(screen.getByDisplayValue("Sky")).toBeEnabled();
  expect(screen.getByText("Save changes")).toBeDisabled();
});

it("uploads an asset, tags a beat and saves the script and beat before regenerating", async () => {
  await mount();
  api.uploadVideoInputFn.mockResolvedValue({ ok: true, id: "private-image" });
  api.saveEditorAssetsFn.mockResolvedValue({ ok: true, revision: "rev2" });
  api.regenerateEditorSceneFn.mockResolvedValue({ ok: true, total: 1 });
  fireEvent.click(screen.getAllByText("Storyboard").at(-1)!);
  await screen.findByText("Asset Bible");
  for (const name of ["Characters", "Locations", "Props", "Style"])
    expect(screen.getByRole("heading", { name })).toBeInTheDocument();
  fireEvent.click(screen.getByLabelText("Add character"));
  fireEvent.change(screen.getByLabelText("character 1 name"), { target: { value: "Nwe" } });
  fireEvent.change(screen.getByLabelText("character 1 description"), {
    target: { value: "Pilot" },
  });
  const file = new File(["image"], "hero.png", { type: "image/png" });
  fireEvent.change(screen.getByLabelText("character 1 reference image"), {
    target: { files: [file] },
  });
  await screen.findByText("Remove image");
  expect(api.uploadVideoInputFn.mock.calls[0]?.[0].data.get("file").name).toBe("hero.png");
  fireEvent.change(screen.getByLabelText("Script draft"), { target: { value: "A flight" } });
  const chip = screen.getByRole("button", { name: "Nwe" });
  fireEvent.click(chip);
  expect(chip).toHaveAttribute("aria-pressed", "true");
  fireEvent.change(screen.getByDisplayValue("Hello"), { target: { value: "မင်္ဂလာပါ" } });
  fireEvent.click(screen.getByText("Regenerate scene · 1 credits"));
  await waitFor(() =>
    expect(api.regenerateEditorSceneFn).toHaveBeenCalledWith({
      data: { projectId: "0", sceneIndex: 0, revision: "rev2", expected: 1 },
    }),
  );
  const saved = api.saveEditorAssetsFn.mock.calls[0]?.[0].data;
  expect(saved).toMatchObject({
    revision: "rev1",
    scriptDraft: "A flight",
    assets: [{ name: "Nwe", description: "Pilot", imageInputId: "private-image" }],
  });
  expect(saved.storyboard.scenes[0]).toMatchObject({
    assetIds: [saved.assets[0].id],
    narration: "မင်္ဂလာပါ",
  });
  expect(api.saveEditorStoryboardFn).not.toHaveBeenCalled();
});

it("removes deleted tags and keeps edits if asset validation prevents generation", async () => {
  await mount();
  api.saveEditorAssetsFn.mockResolvedValue({ ok: false, code: "bad_images" });
  fireEvent.click(screen.getAllByText("Storyboard").at(-1)!);
  fireEvent.click(await screen.findByLabelText("Add prop"));
  fireEvent.change(screen.getByLabelText("prop 1 name"), { target: { value: "Compass" } });
  fireEvent.click(screen.getByText("Compass"));
  fireEvent.click(screen.getByLabelText("Remove prop 1"));
  expect(screen.queryByText("Compass")).toBeNull();
  fireEvent.change(screen.getByLabelText("Script draft"), { target: { value: "Keep this" } });
  fireEvent.click(screen.getByText("Generate scenes"));
  await waitFor(() => expect(api.saveEditorAssetsFn).toHaveBeenCalledOnce());
  expect(api.saveEditorAssetsFn.mock.calls[0]?.[0].data.storyboard.scenes[0].assetIds).toEqual([]);
  expect(api.generateEditorScenesFn).not.toHaveBeenCalled();
  expect(screen.getByLabelText("Script draft")).toHaveValue("Keep this");
});

it("reopens completed downloads and does not leak the board into a failed analysis", async () => {
  await mount();
  fireEvent.click(screen.getByText("View & download"));
  expect(await screen.findByRole("link", { name: "Download MP4" })).toHaveAttribute(
    "href",
    "https://example.org/video",
  );
  const desktop = screen
    .getAllByRole("button", { name: "Re-render MP4" })
    .find((button) => button.classList.contains("lg:inline-flex"))!;
  expect(desktop).toBeEnabled();
  expect(desktop).toHaveClass("hidden", "lg:inline-flex", "border");
  fireEvent.mouseDown(screen.getByRole("tab", { name: "Render" }), { button: 0 });
  const buttons = screen.getAllByRole("button", { name: "Re-render MP4" });
  expect(buttons).toHaveLength(2);
  const mobile = buttons.find((button) => button.classList.contains("lg:hidden"))!;
  expect(mobile).toBeEnabled();
  expect(mobile).toHaveClass("border");
  api.renderEditorProjectFn.mockResolvedValue({ ok: true });
  fireEvent.click(mobile);
  await waitFor(() =>
    expect(api.renderEditorProjectFn).toHaveBeenCalledWith({
      data: { projectId: "3", revision: "rev1" },
    }),
  );
  fireEvent.click(screen.getByText("Projects"));
  fireEvent.click(screen.getByText("Open project"));
  await screen.findByText("Retry analysis");
  expect(screen.getAllByText("Could not complete. Please try again.")).toHaveLength(1);
  expect(document.body).not.toHaveTextContent("SECRET_ERROR");
  expect(screen.queryByDisplayValue("Hello")).toBeNull();
  expect(screen.queryByText("Save storyboard")).toBeNull();
});

it("does not submit a paid request after a rejected storyboard save", async () => {
  await mount();
  api.saveEditorStoryboardFn.mockResolvedValue({ ok: false });
  fireEvent.click(screen.getAllByText("Storyboard").at(-1)!);
  const input = await screen.findByDisplayValue("Hello");
  fireEvent.change(input, { target: { value: "Preserve me" } });
  fireEvent.click(screen.getByText("Generate scenes"));
  await waitFor(() => expect(api.saveEditorStoryboardFn).toHaveBeenCalledOnce());
  await waitFor(() => expect(screen.getByText("Generate scenes")).toBeEnabled());
  expect(api.generateEditorScenesFn).not.toHaveBeenCalled();
  expect(input).toHaveValue("Preserve me");
});

it("uses the saved revision and displayed credit quote for generation", async () => {
  await mount();
  api.saveEditorStoryboardFn.mockResolvedValue({ ok: true, revision: "rev2" });
  api.generateEditorScenesFn.mockResolvedValue({ ok: true, count: 1, total: 1 });
  fireEvent.click(screen.getAllByText("Storyboard").at(-1)!);
  fireEvent.change(await screen.findByDisplayValue("Hello"), { target: { value: "Edited" } });
  fireEvent.click(screen.getByText("Generate scenes"));
  await waitFor(() =>
    expect(api.generateEditorScenesFn).toHaveBeenCalledWith({
      data: { projectId: "0", mode: "image", revision: "rev2", expected: 1 },
    }),
  );
});

it("shows progress without allowing edits or new reservations during generation", async () => {
  await mount();
  fireEvent.click(screen.getAllByText("View progress")[0]!);
  expect(await screen.findByDisplayValue("Hello")).toBeDisabled();
  expect(screen.getByText("Generate scenes")).toBeDisabled();
});

it("uses Radix Select controls and shows a scene preview with its regeneration quote", async () => {
  await mount();
  fireEvent.click(screen.getAllByText("Storyboard").at(-1)!);
  expect(await screen.findByRole("combobox", { name: "Scene type" })).toBeInTheDocument();
  expect(screen.getByText("Done")).toBeInTheDocument();
  expect(screen.getByAltText("Scene 1 preview")).toHaveAttribute(
    "src",
    "https://example.org/scene.png",
  );
  expect(screen.getByRole("button", { name: "Regenerate scene · 1 credits" })).toBeEnabled();
  expect(screen.getByLabelText("Editor progress")).toBeInTheDocument();
});

it("keeps a video fallback preview inside a video element", async () => {
  api.getEditorProjectFn.mockImplementation(async () => ({
    ...projects[0],
    revision: "rev1",
    storyboard: board,
    quote: { image: { credits: 1, count: 1, singleCredits: 1 }, video: null },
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
  }));
  api.listEditorProjectsFn.mockResolvedValue({ projects, analysisConfigured: true });
  const Page = Route.options.component as ComponentType;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  render(
    <QueryClientProvider client={client}>
      <Page />
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByText("Projects"));
  fireEvent.click(await screen.findByText("Open project"));
  expect(await screen.findByLabelText("Scene 1 preview")).toHaveProperty("tagName", "VIDEO");
});

it("requires an AlertDialog confirmation before switching away from dirty storyboard edits", async () => {
  await mount();
  fireEvent.click(screen.getAllByText("Storyboard").at(-1)!);
  fireEvent.change(await screen.findByDisplayValue("Hello"), { target: { value: "Edited" } });
  fireEvent.click(screen.getByText("Projects"));
  fireEvent.click(screen.getByText("Open project"));
  expect(await screen.findByRole("alertdialog")).toBeInTheDocument();
  expect(screen.getByText("Discard unsaved edits?")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("alertdialog")).toBeNull();
});

it("restores the active project on reload and waits for measured progress", async () => {
  sessionStorage.setItem("flow:editor:active-render", "2");
  try {
    api.listEditorProjectsFn.mockResolvedValue({ projects, analysisConfigured: true });
    api.getEditorProjectFn.mockResolvedValue({
      ...projects[2],
      revision: "rev2",
      storyboard: board,
      sceneItems: [],
      assets: [],
      llm: { configured: false },
      updatedAt: new Date().toISOString(),
    });
    const Page = Route.options.component as ComponentType;
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
    render(
      <QueryClientProvider client={client}>
        <Page />
      </QueryClientProvider>,
    );
    expect(
      await screen.findByRole("progressbar", { name: "Waiting for render worker" }),
    ).not.toHaveAttribute("aria-valuenow");
    expect(api.getEditorProjectFn).toHaveBeenCalledWith({ data: { projectId: "2" } });
  } finally {
    sessionStorage.removeItem("flow:editor:active-render");
  }
});
