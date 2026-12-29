import { afterEach, expect, it, vi } from "vitest";
import {
  monitorRender,
  readProgress,
  saveProgress,
  forgetProgress,
} from "@/lib/server/render-progress.server";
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
it("survives missing files and malformed snapshots, deduplicates, stops on completion", async () => {
  vi.useFakeTimers();
  const read = vi
    .fn()
    .mockRejectedValueOnce(Error())
    .mockResolvedValueOnce("invalid")
    .mockResolvedValueOnce(JSON.stringify({ ...value, percent: 101 }))
    .mockResolvedValueOnce(JSON.stringify({ ...value, total: 4 }))
    .mockResolvedValue(JSON.stringify(value));
  const save = vi.fn().mockRejectedValueOnce(Error()).mockResolvedValue(undefined);
  const stop = monitorRender(read, save, 3);
  await vi.advanceTimersByTimeAsync(21000);
  stop();
  await vi.advanceTimersByTimeAsync(9000);
  expect(read).toHaveBeenCalledTimes(7);
  expect(save.mock.calls).toEqual([[value], [value]]);
});
