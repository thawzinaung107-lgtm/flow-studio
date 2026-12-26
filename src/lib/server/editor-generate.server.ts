// Scene generation + render for editor projects. Scenes reuse the normal
// generation jobs (credits reserved in the database); rendering forks the
// same Docker worker snapshot and runs editor-worker/render.py with ffmpeg.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pat, Sandboxes } from "@docker/sandboxes";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { editorStyleLabel } from "../editor";
import type { Storyboard } from "../editor-storyboard";
import { dockerSandboxCreds, editorWorkerSnapshot, r2Env } from "./env.server";
import { submitJobs } from "./jobs.server";
import { presignGet, presignPut } from "./r2.server";

type Row = Record<string, unknown>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = supabaseAdmin as unknown as { from: (table: string) => any };

export type SceneMode = "image" | "video";

const RATIO_SIZE: Record<string, { width: number; height: number }> = {
  "16:9": { width: 1920, height: 1080 },
  "9:16": { width: 1080, height: 1920 },
  "1:1": { width: 1080, height: 1080 },
  "4:5": { width: 1080, height: 1350 },
};

async function loadProject(userId: string, projectId: string): Promise<Row | null> {
  const { data } = await db
    .from("editor_projects")
    .select("*")
    .eq("id", projectId)
    .eq("user_id", userId)
    .maybeSingle();
  return (data as Row | null) ?? null;
}

async function cheapestModel(kind: SceneMode): Promise<{ modelKey: string; credits: number } | null> {
  const { data } = await supabaseAdmin
    .from("model_prices")
    .select("model_key, credits")
    .eq("kind", kind)
    .eq("active", true)
    .order("credits", { ascending: true })
    .limit(1);
  const row = data?.[0];
  return row ? { modelKey: row.model_key, credits: row.credits } : null;
}

export async function sceneQuote(sceneCount: number) {
  const [image, video] = await Promise.all([cheapestModel("image"), cheapestModel("video")]);
  return {
    image: image ? { credits: image.credits * sceneCount, perScene: image.credits } : null,
    video: video ? { credits: video.credits * sceneCount, perScene: video.credits } : null,
  };
}

export async function generateScenes(
  userId: string,
  projectId: string,
  mode: SceneMode,
): Promise<{ ok: true; total: number; balance: number } | { ok: false; code: string; needed?: number; balance?: number }> {
  const project = await loadProject(userId, projectId);
  if (!project) return { ok: false, code: "not_found" };
  const storyboard = project.storyboard as Storyboard | null;
  if (!storyboard?.scenes?.length) return { ok: false, code: "no_storyboard" };
  if (project.status === "generating" || project.status === "rendering")
    return { ok: false, code: "busy" };
  const model = await cheapestModel(mode);
  if (!model) return { ok: false, code: "unknown_model" };

  const styleLabel = editorStyleLabel(String(project.style));
  const items = storyboard.scenes.map((scene) => ({
    modelKey: model.modelKey,
    prompt:
      `${scene.visualPrompt}\nStyle: ${styleLabel}. ` +
      (mode === "video"
        ? "Cinematic motion matching the scene, no text, no watermark, no subtitles."
        : "One clear cinematic frame, no text, no watermark, no subtitles."),
    aspectRatio: String(project.aspect_ratio),
    ...(mode === "video" ? { seconds: 8 } : {}),
  }));
  const batchKey = `editor-${projectId}-${mode}-${Date.now()}`;
  const result = await submitJobs(userId, batchKey, items, 1);
  if (!result.ok)
    return { ok: false, code: result.code, needed: result.needed, balance: result.balance };

  await db
    .from("editor_projects")
    .update({
      status: "generating",
      scene_mode: mode,
      scene_jobs: result.jobIds,
      result_path: null,
      error_message: null,
      updated_at: new Date().toISOString(),
    })
    .eq("id", projectId);
  return { ok: true, total: result.total, balance: result.balance };
}

export interface SceneProgress {
  total: number;
  done: number;
  failed: number;
  ready: boolean;
}

export async function sceneProgress(project: Row): Promise<SceneProgress | null> {
  const jobIds = project.scene_jobs as string[] | null;
  if (!jobIds?.length) return null;
  const { data } = await supabaseAdmin
    .from("jobs")
    .select("id, status, result_path")
    .in("id", jobIds);
  const rows = data ?? [];
  const done = rows.filter((r) => r.status === "done" && r.result_path).length;
  const failed = rows.filter((r) =>
    ["failed", "cancelled", "needs_review"].includes(String(r.status)),
  ).length;
  return { total: jobIds.length, done, failed, ready: done === jobIds.length };
}

export async function startRender(
  userId: string,
  projectId: string,
): Promise<{ ok: true } | { ok: false; code: string }> {
  const project = await loadProject(userId, projectId);
  if (!project) return { ok: false, code: "not_found" };
  if (project.status === "rendering") return { ok: true };
  const progress = await sceneProgress(project);
  if (!progress?.ready) return { ok: false, code: "scenes_not_ready" };
  const creds = dockerSandboxCreds();
  const r2 = r2Env();
  if (!creds || !r2) return { ok: false, code: "not_configured" };

  await db
    .from("editor_projects")
    .update({ status: "rendering", error_message: null, updated_at: new Date().toISOString() })
    .eq("id", projectId);

  void (async () => {
    let fork: Awaited<ReturnType<Sandboxes["create"]>> | null = null;
    try {
      const storyboard = project.storyboard as Storyboard;
      const jobIds = project.scene_jobs as string[];
      const { data: jobs } = await supabaseAdmin
        .from("jobs")
        .select("id, result_path, kind")
        .in("id", jobIds);
      const byId = new Map((jobs ?? []).map((j) => [j.id, j]));
      const size = RATIO_SIZE[String(project.aspect_ratio)] ?? RATIO_SIZE["9:16"];
      const manifest = {
        audioUrl: presignGet(r2, String(project.audio_path), 7200),
        logoUrl: project.logo_path ? presignGet(r2, String(project.logo_path), 7200) : null,
        width: size.width,
        height: size.height,
        brandColor: String(project.brand_color ?? "#7c3aed"),
        scenes: storyboard.scenes.map((scene, i) => {
          const job = byId.get(jobIds[i]);
          return {
            start: scene.start,
            end: scene.end,
            narration: scene.narration,
            assetKind: job?.kind === "video" ? "video" : "image",
            assetUrl: presignGet(r2, String(job?.result_path), 7200),
          };
        }),
      };
      const resultPath = `editor/${userId}/${projectId}/final.mp4`;
      const uploadUrl = presignPut(r2, resultPath, 7200);

      const client = new Sandboxes({
        auth: pat({ username: creds.username, personalAccessToken: creds.pat }),
      });
      const snapshot = await client.snapshots.get(editorWorkerSnapshot());
      fork = await snapshot.restore({ displayName: "flow-editor-render" });
      await fork.waitUntilRunning({ timeoutMs: 300_000 });
      const renderPy = readFileSync(join(process.cwd(), "editor-worker", "render.py"), "utf8");
      await fork.files.write("/tmp/render.py", renderPy);
      await fork.files.write("/tmp/manifest.json", JSON.stringify(manifest));
      const run = await fork.processes.run(
        { args: ["python3", "/tmp/render.py", "/tmp/manifest.json", "/tmp/final.mp4"] },
        { timeoutMs: 55 * 60 * 1000 },
      );
      if (run.exitCode !== 0)
        throw new Error(`Render failed: ${(run.stderr || run.stdout).slice(-400)}`);
      const upload = await fork.processes.run(
        {
          args: [
            "curl", "-sS", "-f", "-X", "PUT", "-H", "Content-Type: video/mp4",
            "--data-binary", "@/tmp/final.mp4", uploadUrl,
          ],
        },
        { timeoutMs: 10 * 60 * 1000 },
      );
      if (upload.exitCode !== 0) throw new Error("Rendered video upload failed");
      await db
        .from("editor_projects")
        .update({
          status: "done",
          result_path: resultPath,
          updated_at: new Date().toISOString(),
        })
        .eq("id", projectId);
    } catch (err) {
      console.error("[editor] render failed", projectId, err);
      await db
        .from("editor_projects")
        .update({
          status: "failed",
          error_message: err instanceof Error ? err.message.slice(0, 500) : "Render failed",
          updated_at: new Date().toISOString(),
        })
        .eq("id", projectId)
        .catch(() => undefined);
    } finally {
      await fork?.delete().catch(() => undefined);
    }
  })();
  return { ok: true };
}
