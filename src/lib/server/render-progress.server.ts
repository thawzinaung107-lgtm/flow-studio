import { renderProgressSchema, type RenderProgress } from "../render-progress";
import { db, type Project } from "./editor-project.server";

export const progressPath = "/tmp/render-progress.json";

// Legacy array-only projects must retain their original slots. Also keep a
// process-local snapshot while a database update is delayed or unavailable.
const active = new Map<string, RenderProgress>();
const key = (p: Project) => `${p.user_id}:${p.id}:${p.updated_at}`;
export function forgetProgress(p: Project) {
  active.delete(key(p));
}

// A new claim owns a new revision. Never advance the revision for telemetry:
// terminal writes and stale-work recovery both compare this exact timestamp.
export function readProgress(project: Project) {
  const jobs = project.scene_jobs;
  if (project.status !== "rendering") return null;
  const current = active.get(key(project));
  if (current) return current;
  if (!jobs || Array.isArray(jobs) || jobs.render?.revision !== project.updated_at) return null;
  return renderProgressSchema.safeParse(jobs.render.value).data ?? null;
}

export async function saveProgress(project: Project, value: RenderProgress) {
  const jobs = project.scene_jobs;
  active.set(key(project), value);
  if (!jobs || Array.isArray(jobs)) return;
  const { error } = await db
    .from("editor_projects")
    .update({ scene_jobs: { ...jobs, render: { revision: project.updated_at, value } } })
    .eq("id", project.id)
    .eq("user_id", project.user_id)
    .eq("status", "rendering")
    .eq("updated_at", project.updated_at);
  if (error) throw new Error("Progress update failed");
}

export function monitorRender(
  read: () => Promise<string>,
  save: (p: RenderProgress) => Promise<void>,
  total: number,
) {
  let stopped = false,
    busy = false,
    previous = "";
  async function tick() {
    if (busy || stopped) return;
    busy = true;
    try {
      const raw = await read();
      if (stopped || raw === previous || raw.length > 1024) return;
      const p = renderProgressSchema.parse(JSON.parse(raw));
      if (p.total !== total) return;
      await save(p);
      previous = raw;
    } catch {
      /* Missing initial file or transient telemetry errors must not fail an export. */
    } finally {
      busy = false;
    }
  }
  const timer = setInterval(() => void tick(), 3000);
  return () => {
    stopped = true;
    clearInterval(timer);
  };
}
