import { afterEach, expect, it, vi } from "vitest";
import {
  workerHealth,
  outputKey,
  observe,
  followRender,
  type Worker,
} from "@/lib/server/render-worker.server";
import type { Project } from "@/lib/server/editor-project.server";
import type { Sandbox } from "@docker/sandboxes";
import type { R2Config } from "@/lib/server/r2.server";
const m = vi.hoisted(() => ({
  head: vi.fn(),
  get: vi.fn(),
  save: vi.fn(),
  load: vi.fn(),
  change: vi.fn(),
  remove: vi.fn(),
}));
vi.mock("@/lib/server/r2.server", () => ({ r2Head: m.head }));
vi.mock("@/lib/server/env.server", () => ({
  r2Env: () => ({}),
  dockerSandboxCreds: () => ({ username: "test", pat: "test" }),
}));
vi.mock("@/lib/server/editor-project.server", () => ({
  loadProject: m.load,
  changeProject: m.change,
}));
vi.mock("@/lib/server/render-progress.server", () => ({
  progressPath: "/tmp/render-progress.json",
  saveProgress: m.save,
  forgetProgress: vi.fn(),
}));
vi.mock("@docker/sandboxes", () => ({
  pat: vi.fn(),
  Sandboxes: class {
    get = m.get;
    close = async () => {};
  },
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from: () => ({
      delete: () => ({ eq: m.remove }),
      update: () => ({ eq: async () => ({ error: null }) }),
    }),
  },
}));
const worker = (): Worker => ({
  attempt_id: "attempt",
  user_id: "u",
  project_id: "p",
  revision: "r",
  sandbox_name: "sandboxes/a",
  process_name: "processes/42",
  phase: "running",
  created_at: new Date().toISOString(),
  heartbeat_at: null,
  activity_at: null,
});
const project = {
  user_id: "u",
  id: "p",
  status: "rendering",
  updated_at: "r",
  storyboard: { scenes: [{}] },
} as Project;
afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
  vi.restoreAllMocks();
});
it("distinguishes a dead connection, slow frame and long join", () => {
  const now = 500000;
  expect(workerHealth(now, now, now, "scene")).toBe("live");
  expect(workerHealth(now, now - 40000, now - 40000, "scene")).toBe("reconnecting");
  expect(workerHealth(now, now, now - 100000, "scene")).toBe("slow");
  expect(workerHealth(now, now, now - 250000, "scene")).toBe("stalled");
  expect(workerHealth(now, now, now - 250000, "join")).toBe("slow");
  expect(workerHealth(now, now - 181000, now, "join")).toBe("stalled");
});
it("resumes a persisted process without restoring another sandbox, verifies isolated upload, and commits only its revision", async () => {
  const w = worker(),
    restore = vi.fn(),
    launch = vi.fn();
  const box = {
    delete: vi.fn().mockResolvedValue(undefined),
    processes: { get: vi.fn().mockResolvedValue({ state: "exited", exitCode: 0 }) },
  };
  m.get.mockResolvedValue(box);
  m.load.mockResolvedValue(project);
  m.head.mockResolvedValue(8192);
  m.remove.mockResolvedValue({ error: null });
  await followRender(w, restore, launch);
  expect(restore).not.toHaveBeenCalled();
  expect(launch).not.toHaveBeenCalled();
  expect(m.get).toHaveBeenCalledWith(w.sandbox_name, expect.anything());
  expect(box.processes.get).toHaveBeenCalledWith(w.process_name, expect.anything());
  expect(m.head).toHaveBeenCalledWith({}, outputKey(w));
  expect(m.change).toHaveBeenCalledWith(project, {
    status: "done",
    result_path: "editor/u/p/final-attempt.mp4",
    error_message: null,
  });
  expect(box.delete).toHaveBeenCalledOnce();
  expect(outputKey({ ...w, attempt_id: "new" })).not.toBe(outputKey(w));
});
it("reconnects after missing and malformed telemetry rather than restarting the process", async () => {
  vi.useFakeTimers();
  const raw = JSON.stringify({
    heartbeat: Date.now(),
    activity: Date.now(),
    stage: "scene",
    scene: 1,
    total: 1,
    percent: 32,
  });
  const read = vi
    .fn()
    .mockRejectedValueOnce(Error())
    .mockResolvedValueOnce("bad")
    .mockResolvedValue(raw);
  const box = {
    files: { read },
    processes: {
      get: vi
        .fn()
        .mockResolvedValueOnce({ state: "running" })
        .mockResolvedValue({ state: "exited", exitCode: 0 }),
    },
  };
  m.get.mockResolvedValue(box);
  m.load.mockResolvedValue(project);
  m.head.mockResolvedValue(42);
  const result = observe(worker(), project, {} as R2Config, box as unknown as Sandbox);
  await vi.advanceTimersByTimeAsync(16000);
  expect(await result).toBe(true);
  expect(m.get).toHaveBeenCalledOnce();
  expect(m.save).toHaveBeenCalledWith(project, expect.objectContaining({ scene: 1, percent: 32 }));
});
it("stops a silent worker after checking storage and never publishes an old MP4", async () => {
  vi.useFakeTimers();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  m.get.mockRejectedValue(Error());
  m.load.mockResolvedValue(project);
  m.head.mockResolvedValue(null);
  const result = observe(worker(), project, {} as R2Config);
  await vi.advanceTimersByTimeAsync(190000);
  expect(await result).toBe(false);
  expect(m.head).toHaveBeenCalled();
  expect(m.save).toHaveBeenCalledWith(project, expect.objectContaining({ health: "reconnecting" }));
});
it("contains worker deletion failures during cleanup and allows a later recovery", async () => {
  const w = worker();
  const box = { delete: vi.fn().mockResolvedValue(undefined) };
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  m.load.mockResolvedValue(null);
  m.get.mockResolvedValue(box);
  m.remove
    .mockResolvedValueOnce({ error: Error("database unavailable") })
    .mockResolvedValue({ error: null });
  await expect(followRender(w, vi.fn(), vi.fn())).resolves.toBeUndefined();
  expect(warn).toHaveBeenCalledWith("[editor] cleanup pending", w.project_id);
  await followRender(w, vi.fn(), vi.fn());
  expect(m.remove).toHaveBeenCalledTimes(2);
  expect(box.delete).toHaveBeenCalledTimes(2);
});
it("removes the worker after its sandbox is already gone", async () => {
  const w = worker();
  const box = { delete: vi.fn().mockRejectedValue({ status: 404 }) };
  m.load.mockResolvedValue(null);
  m.get.mockResolvedValue(box);
  m.remove.mockResolvedValue({ error: null });
  await expect(followRender(w, vi.fn(), vi.fn())).resolves.toBeUndefined();
  expect(m.remove).toHaveBeenCalledWith("attempt_id", w.attempt_id);
});
