import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import type { ComponentType } from "react";
import { Route } from "@/routes/_authenticated/editor";

const api = vi.hoisted(() => ({
  listEditorProjectsFn: vi.fn(),
  getEditorProjectFn: vi.fn(),
  saveEditorStoryboardFn: vi.fn(),
  generateEditorScenesFn: vi.fn(),
  renderEditorProjectFn: vi.fn(),
  analyzeEditorProjectFn: vi.fn(),
  confirmEditorUploadsFn: vi.fn(),
  createEditorProjectFn: vi.fn(),
}));
vi.mock("@/lib/editor.functions", () => api);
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
async function mount() {
  api.listEditorProjectsFn.mockResolvedValue({ projects, analysisConfigured: true });
  api.getEditorProjectFn.mockImplementation(async ({ data: { projectId } }) => ({
    ...projects[Number(projectId)],
    revision: "rev1",
    storyboard: projectId === "4" ? null : board,
    quote: { image: { credits: 1, count: 1 }, video: null },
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

it("reopens completed downloads and does not leak the board into a failed analysis", async () => {
  await mount();
  fireEvent.click(screen.getByText("View & download"));
  expect(await screen.findByRole("link", { name: "Download MP4" })).toHaveAttribute(
    "href",
    "https://example.org/video",
  );
  fireEvent.click(screen.getByText("Projects"));
  fireEvent.click(screen.getByText("Open project"));
  await screen.findByText("Retry analysis");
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
