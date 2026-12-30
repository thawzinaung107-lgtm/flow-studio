import type { Sandbox, Sandboxes } from "@docker/sandboxes";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { renderProgressSchema, type RenderProgress } from "../render-progress";
import { changeProject, loadProject, type Project } from "./editor-project.server";
import { forgetProgress, progressPath, saveProgress } from "./render-progress.server";
import { acquireSandboxSlot, releaseSandboxSlot } from "./editor-sandbox.server";
import { r2Head, type R2Config } from "./r2.server";
import { dockerSandboxCreds, r2Env } from "./env.server";
import { pat, Sandboxes as Docker } from "@docker/sandboxes";

/** Redact complete URLs before taking a tail so truncated signatures cannot leak. */
export function renderDiagnostic(message: string) {
  return message
    .replace(/https?:\/\/[^\s"'<>]+/gi, "[URL redacted]")
    .replace(/\?[^\s"'<>]*/g, "?[redacted]")
    .slice(-1500);
}

export interface Worker {
  attempt_id: string;
  project_id: string;
  user_id: string;
  revision: string;
  preview_scene?: number | null;
  phase: "queued" | "starting" | "running";
  sandbox_name: string | null;
  process_name: string | null;
  created_at: string;
  heartbeat_at: string | null;
  activity_at: string | null;
}

// Never take Docker resource names from editor_projects (owner writable).
const workers = () =>
  (
    supabaseAdmin as unknown as {
      // This table postdates the generated Supabase types.
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      from(table: "editor_render_workers"): any;
    }
  ).from("editor_render_workers");
const busy = new Set<string>();
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const retryMessage = "Render failed. Retry Render MP4 using your existing scenes.";
const minute = 60000;

export function outputKey(w: Worker) {
  return `editor/${w.user_id}/${w.project_id}/final-${w.attempt_id}.mp4`;
}

export async function enqueueRender(project: Project) {
  const { data, error } = await workers()
    .insert({
      attempt_id: crypto.randomUUID(),
      project_id: project.id,
      user_id: project.user_id,
      revision: project.updated_at,
    })
    .select("*")
    .single();
  if (error || !data) throw new Error("Could not persist render request");
  return data as Worker;
}

async function patch(w: Worker, fields: Partial<Worker>) {
  const { error } = await workers().update(fields).eq("attempt_id", w.attempt_id);
  if (error) throw new Error("Could not save render state");
  Object.assign(w, fields);
}

export function workerHealth(
  now: number,
  heartbeat: number,
  activity: number,
  stage: RenderProgress["stage"],
) {
  // Uploads may take ten minutes. A large final join can also be CPU-bound.
  const limit =
    stage === "upload" || stage === "join"
      ? 12 * minute
      : stage === "assets"
        ? 6 * minute
        : 4 * minute;
  if (now - heartbeat > 3 * minute || now - activity > limit) return "stalled";
  if (now - heartbeat > 35000) return "reconnecting";
  if (now - activity > 90000) return "slow";
  return "live";
}

export function dockerClient(): Sandboxes {
  const creds = dockerSandboxCreds();
  if (!creds) throw new Error("Docker unavailable");
  return new Docker({ auth: pat({ username: creds.username, personalAccessToken: creds.pat }) });
}

async function deleteWorker(attemptId: string) {
  const { error } = await workers().delete().eq("attempt_id", attemptId);
  if (error) throw error;
}

async function uploaded(w: Worker, r2: R2Config) {
  return ((await r2Head(r2, outputKey(w))) ?? 0) > 0;
}

// Docker owns the process. A failed read or cPanel restart must never launch another one.
export async function observe(w: Worker, project: Project, r2: R2Config, initial?: Sandbox) {
  let box = initial;
  let lastBeat = Date.parse(w.heartbeat_at ?? w.created_at);
  let activity = Date.parse(w.activity_at ?? w.created_at);
  let state: RenderProgress = {
    stage: "sandbox",
    scene: 0,
    total: project.storyboard!.scenes.length,
    percent: null,
  };
  const prior = project.scene_jobs;
  if (prior && !Array.isArray(prior) && prior.render?.revision === w.revision)
    state = renderProgressSchema.safeParse(prior.render.value).data ?? state;
  let saved = "",
    lastCheck = 0,
    failures = 0,
    lastReopen = 0;
  const started = Date.now();
  const deadline = Date.parse(w.created_at) + 72 * minute;
  let client: Sandboxes | undefined;
  let badScene = 0;
  try {
    while (true) {
      let exited = false;
      let code: number | null | undefined;
      try {
        if (!box) {
          client ??= dockerClient();
          box = await client.get(w.sandbox_name!, { timeoutMs: 10000 });
        }
        if (w.process_name && Date.now() - lastCheck >= 15000) {
          lastCheck = Date.now();
          const proc = await box.processes
            .get(w.process_name, { timeoutMs: 8000 })
            .catch(() => null);
          exited = proc?.state === "exited";
          code = proc?.exitCode;
          if (exited && code) {
            const output = await proc
              ?.readOutput({ maxBytes: 16000 }, { timeoutMs: 5000 })
              .catch(() => null);
            const stderr = (output?.chunks ?? [])
              .filter((c) => c.stream === "stderr")
              .map((c) => new TextDecoder().decode(c.data))
              .join("");
            const invalid = /invalid image at scene (\d+)/.exec(stderr);
            if (invalid && code === 42) badScene = Number(invalid[1]);
            if (stderr)
              console.error("[editor] worker diagnostic", project.id, renderDiagnostic(stderr));
          }
        }
        if (!exited) {
          const raw = await box.files.read(
            progressPath,
            { encoding: "utf8", maxBytes: 1024 },
            { timeoutMs: 6000 },
          );
          const data = JSON.parse(raw);
          const p = renderProgressSchema.parse(data);
          if (
            p.total !== state.total ||
            !Number.isFinite(data.heartbeat) ||
            !Number.isFinite(data.activity)
          )
            throw new Error("Unusable progress");
          state = p;
          lastBeat = Math.max(lastBeat, Math.min(Date.now(), data.heartbeat));
          activity = Math.max(activity, Math.min(lastBeat, data.activity));
        }
        failures = 0;
      } catch {
        failures++;
        if (failures === 3 || failures % 12 === 0)
          console.warn("[editor] reconnecting", project.id, failures);
        if (failures >= 2) {
          box = undefined;
          await client?.close?.().catch(() => undefined);
          client = undefined;
        }
      }
      const now = Date.now();
      const health = workerHealth(now, lastBeat, activity, state.stage);
      if (health === "reconnecting" && box && now - lastReopen > 30000) {
        lastReopen = now;
        box = undefined;
        await client?.close?.().catch(() => undefined);
        client = undefined;
      }
      const timeout = now > deadline || (health === "stalled" && now - started > 30000);
      if (exited || timeout || (failures > 0 && failures % 5 === 0) || state.stage === "upload") {
        if (await uploaded(w, r2)) return true;
        if (exited || timeout) {
          console.error(
            "[editor] render failed",
            project.id,
            exited
              ? `[worker] exit ${code ?? "unknown"}`
              : `[heartbeat] stalled at ${state.stage} ${state.scene}`,
          );
          if (badScene > 0 && badScene <= state.total) return { badScene };
          return false;
        }
      }
      const payload: RenderProgress = { ...state, health };
      const signature = JSON.stringify(payload);
      const heartbeatDue = lastBeat - Date.parse(w.heartbeat_at ?? w.created_at) >= 15000;
      if (heartbeatDue || !saved) {
        const current = await loadProject(w.user_id, w.project_id);
        if (!current || current.status !== "rendering" || current.updated_at !== w.revision)
          return false;
        await patch(w, {
          heartbeat_at: new Date(lastBeat).toISOString(),
          activity_at: new Date(activity).toISOString(),
        });
      }
      if (signature !== saved) {
        await saveProgress(project, payload);
        saved = signature;
      }
      await sleep(3000);
    }
  } finally {
    await client?.close?.().catch(() => undefined);
  }
}

type Launch = (project: Project, w: Worker, box: Sandbox, r2: R2Config) => Promise<void>;
type Restore = (client: Sandboxes, w: Worker) => Promise<Sandbox>;
export async function followRender(
  w: Worker,
  restore: Restore,
  launch: Launch,
  original?: Project,
) {
  if (busy.has(w.attempt_id)) return;
  busy.add(w.attempt_id);
  let box: Sandbox | undefined, client: Sandboxes | undefined;
  let finished = false;
  let project: Project | null = null;
  let phase = "prepare";
  await acquireSandboxSlot();
  try {
    project = original ?? (await loadProject(w.user_id, w.project_id));
    if (!project || project.status !== "rendering" || project.updated_at !== w.revision) {
      finished = true;
      return;
    }
    const r2 = r2Env();
    if (!r2 || !dockerSandboxCreds()) throw new Error("Missing worker settings");
    if (w.phase === "queued") {
      const { data, error } = await workers()
        .update({ phase: "starting" })
        .eq("attempt_id", w.attempt_id)
        .eq("phase", "queued")
        .select("attempt_id")
        .maybeSingle();
      if (error || !data) return;
      try {
        client = dockerClient();
        phase = "restore";
        box = await restore(client, w);
        await patch(w, { sandbox_name: box.name, phase: "starting" });
        phase = "startup";
        await box.waitUntilRunning({ timeoutMs: 300000 });
        phase = "prepare";
        await launch(project, w, box, r2);
        phase = "worker";
        const process = await box.processes.start(
          { args: ["python3", "/tmp/render.py", "/tmp/manifest.json", "/tmp/final.mp4"] },
          { timeoutMs: 30000, idempotencyKey: w.attempt_id },
        );
        await patch(w, {
          phase: "running",
          process_name: process.name,
          heartbeat_at: new Date().toISOString(),
          activity_at: new Date().toISOString(),
        });
      } catch (error) {
        if (phase === "worker" && w.sandbox_name) {
          // The start acknowledgement may be lost. Reconcile via heartbeat and R2.
          console.warn("[editor] checking uncertain worker start", project.id);
        } else {
          const reason = error instanceof Error ? renderDiagnostic(error.message) : "setup failed";
          console.error("[editor] render failed", project.id, `[${phase}] ${reason}`);
          await changeProject(project, { status: "failed", error_message: retryMessage });
          finished = true;
          return;
        }
      }
    }
    const complete = !!w.sandbox_name && (await observe(w, project, r2, box));
    await changeProject(
      project,
      complete === true
        ? { status: "done", result_path: outputKey(w), error_message: null }
        : {
            status: "failed",
            error_message: complete
              ? `Scene ${complete.badScene} has an unreadable image. Replace or regenerate this scene, then retry Render MP4.`
              : retryMessage,
          },
    );
    finished = true;
  } catch {
    console.warn("[editor] recovery pending", w.project_id, phase);
  } finally {
    try {
      if (project) forgetProgress(project);
      if (finished) {
        if (!box && w.sandbox_name) {
          client ??= dockerClient();
          box = await client.get(w.sandbox_name, { timeoutMs: 10000 });
        }
        if (box) await box.delete({}, { timeoutMs: 10000 });
        await deleteWorker(w.attempt_id);
      }
    } catch (error) {
      if (
        (error as { status?: number })?.status === 404 ||
        (error as { httpStatus?: number })?.httpStatus === 404
      )
        await workers().delete().eq("attempt_id", w.attempt_id);
      else console.warn("[editor] cleanup pending", w.project_id);
    } finally {
      await client?.close?.().catch(() => undefined);
      releaseSandboxSlot();
      busy.delete(w.attempt_id);
    }
  }
}

export async function resumeRenders(restore: Restore, launch: Launch) {
  const { data, error } = await workers().select("*").order("created_at").limit(100);
  if (error) throw error;
  for (const w of (data ?? []) as Worker[]) {
    if (w.phase === "starting" && Date.now() - Date.parse(w.created_at) < 6 * minute) continue;
    void followRender(w, restore, launch);
  }
}
