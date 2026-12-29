import { editorFailureMessage } from "@/lib/render-progress";
import { afterEach, expect, it, vi } from "vitest";
import { readProgress, saveProgress, forgetProgress } from "@/lib/server/render-progress.server";
import type { Project } from "@/lib/server/editor-project.server";
const db = vi.hoisted(() => ({ from: vi.fn(), update: vi.fn(), eq: vi.fn() }));
vi.mock("@/lib/server/editor-project.server", () => ({ db }));
const value = { stage: "scene" as const, scene: 2, total: 3, percent: 37 };
const project = {
  id: "p",
  user_id: "u",
  updated_at: "r1",
  status: "rendering",
  scene_jobs: { slots: ["a", "b", "c"], runId: "x", modelKey: "media", perScene: 1, free: 0 },
} as Project;
afterEach(() => {
  vi.useRealTimers();
  forgetProgress(project);
  vi.clearAllMocks();
});
it("stores progress without changing revision, ignores stale or terminal snapshots", async () => {
  db.from.mockReturnValue(db);
  db.update.mockReturnValue(db);
  db.eq.mockReturnValue(db);
  await saveProgress(project, value);
  expect(db.update).toHaveBeenCalledWith({
    scene_jobs: { ...project.scene_jobs, render: { revision: "r1", value } },
  });
  expect(db.eq.mock.calls).toEqual([
    ["id", "p"],
    ["user_id", "u"],
    ["status", "rendering"],
    ["updated_at", "r1"],
  ]);
  forgetProgress(project);
  const saved = { ...project, ...db.update.mock.calls[0]![0] };
  expect(readProgress(saved)).toEqual(value);
  expect(readProgress({ ...saved, updated_at: "r2" })).toBeNull();
  expect(readProgress({ ...saved, status: "done" })).toBeNull();
});
it("preserves legacy slots without converting them to a priced run", async () => {
  const old = { ...project, scene_jobs: ["a", "b", "c"] };
  await saveProgress(old, value);
  expect(readProgress(old)).toEqual(value);
  expect(db.update).not.toHaveBeenCalled();
  forgetProgress(old);
  expect(readProgress(old)).toBeNull();
});

it("allows a safe scene number and hides provider details", () => {
  const msg =
    "Scene 15 has an unreadable image. Replace or regenerate this scene, then retry Render MP4.";
  expect(editorFailureMessage(msg)).toBe(msg);
  for (const value of ["TopAPI SECRET_ERROR", msg + " internal", msg.replace("15", "61"), null]) {
    expect(editorFailureMessage(value)).toBe("Could not complete. Please try again.");
  }
});
