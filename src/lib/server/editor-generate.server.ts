import { thumbnailPath } from "../thumbnails";
import {
  enqueueRender,
  followRender,
  resumeRenders,
  outputKey,
  type Worker,
} from "./render-worker.server";
import { progressPath, saveProgress } from "./render-progress.server";
// Scene generation + render for editor projects. Scenes reuse the normal
// generation jobs (credits reserved in the database); rendering forks the
// same Docker worker snapshot and runs editor-worker/render.py with ffmpeg.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Sandbox, Sandboxes } from "@docker/sandboxes";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { editorStyleLabel } from "../editor";
import { composeScenePromptWithAssets, sceneAssets, type Storyboard } from "../editor-storyboard";
import { dockerSandboxCreds, editorWorkerSnapshot, r2Env } from "./env.server";
import { jcsdoConfig } from "./jcsdo.server";
import { submitJobs } from "./jobs.server";
import { presignGet, presignPut } from "./r2.server";
import type { R2Config } from "./r2.server";

import {
  customerModelLabel,
  MAX_PROMPT_CHARS,
  modelReady,
  STARTER,
  unitCost,
  walletAllowance,
} from "../catalog";
import { IMAGE_MODE_LIMITS } from "../video-inputs";
import { capabilityOf } from "../studio-options";
import { loadEditorCatalog as loadCatalog } from "./public.server";
import {
  changeProject,
  loadProject,
  ownedEditorImages,
  projectFile,
  type Project,
  type SceneRun,
} from "./editor-project.server";

export type SceneMode = "image" | "video";

export { renderDiagnostic } from "./render-worker.server";
export function renderTiming(project: Project, scene: Storyboard["scenes"][number]) {
  return { transcriptSegments: project.transcript?.segments ?? [], motion: scene.motion };
}

const RATIO_SIZE: Record<string, { width: number; height: number }> = {
  "16:9": { width: 1920, height: 1080 },
  "9:16": { width: 1080, height: 1920 },
  "1:1": { width: 1080, height: 1080 },
  "4:5": { width: 1080, height: 1350 },
};

export function sourceRatio(mode: SceneMode, target: string, modelKey?: string) {
  if (mode === "video" && modelKey === "muse.video")
    return ["16:9", "9:16", "1:1"].includes(target) ? target : "9:16";
  if (target === "4:5") return mode === "image" ? "1:1" : "9:16";
  if (target === "1:1" && mode === "video") return "9:16";
  return target;
}

// Existing projects contain just an array. New runs retain the approved model,
// price and retry key across restarts in the same JSON column.
export function sceneSlots(project: Project) {
  const jobs = project.scene_jobs;
  return Array.isArray(jobs) ? jobs : (jobs?.slots ?? []);
}

async function pricing(userId: string) {
  const [catalog, wallet] = await Promise.all([
    loadCatalog(),
    supabaseAdmin.from("wallets").select("*").eq("user_id", userId).maybeSingle(),
  ]);
  if (wallet.error) throw new Error("Cannot load credits");
  const free = catalog.starterEnabled ? (walletAllowance(wallet.data) ?? STARTER) : null;
  function offers(kind: SceneMode) {
    return catalog.models
      .filter((m) => {
        if (m.kind !== kind || !modelReady(m, catalog.ready)) return false;
        const cap = capabilityOf(m);
        return (
          !cap.extend &&
          (kind === "image" ||
            m.provider === "topapi" ||
            m.provider === "muse2api" ||
            cap.durations?.includes(8))
        );
      })
      .map((model) => ({
        modelKey: model.model_key,
        label: customerModelLabel(model.label ?? model.model_key, model.provider),
        perScene: unitCost(model, {
          seconds: model.kind === "video" && model.provider === "topapi" ? 10 : 8,
          resolution: "720p",
        }),
        free: free?.[kind] ?? 0,
      }))
      .sort((a, b) => a.perScene - b.perScene || a.modelKey.localeCompare(b.modelKey));
  }
  return { image: offers("image"), video: offers("video"), balance: wallet.data?.balance ?? 0 };
}

type Offer = Awaited<ReturnType<typeof pricing>>["image"][number];
function quote(offer: Offer, count: number) {
  return {
    count,
    credits: Math.max(0, count - offer.free) * offer.perScene,
    perScene: offer.perScene,
    free: Math.min(count, offer.free),
    singleCredits: Math.max(0, 1 - offer.free) * offer.perScene,
  };
}

export async function sceneQuote(project: Project, progress: SceneProgress | null) {
  const offers = await pricing(project.user_id);
  const count = project.storyboard!.scenes.length;
  const reuse = progress && !progress.ready ? progress.done : 0;
  function modeQuote(mode: SceneMode) {
    const models = offers[mode].map((offer) => ({
      modelKey: offer.modelKey,
      label: offer.label,
      ...quote(offer, count - (project.scene_mode === mode ? reuse : 0)),
    }));
    return models.length ? { ...models[0]!, models } : null;
  }
  return { image: modeQuote("image"), video: modeQuote("video") };
}

// Existing runs retain their chosen route. A retired model is never silently
// replaced during regeneration; legacy arrays can recover it from jobs.
function storedModel(project: Project, rows: SceneJobRow[]) {
  const run = project.scene_jobs;
  if (run && !Array.isArray(run)) return run.modelKey;
  const keys = [...new Set(rows.map((row) => row.model_key).filter(Boolean))];
  return keys.length === 1 ? keys[0] : undefined;
}

export interface SceneJobRow {
  id: string;
  status: string;
  result_path: string | null;
  kind: string;
  model_key: string;
  provider: string;
  error_code: string | null;
  credits: number;
  created_at: string;
  updated_at: string;
}

export async function sceneRows(project: Project): Promise<SceneJobRow[]> {
  const ids = sceneSlots(project).filter((id): id is string => !!id);
  if (!ids.length) return [];
  const { data, error } = await supabaseAdmin
    .from("jobs")
    .select(
      "id, status, result_path, kind, model_key, provider, error_code, credits, created_at, updated_at",
    )
    .eq("user_id", project.user_id)
    .in("id", ids);
  if (error) throw new Error("Cannot read scene status");
  return (data ?? []) as SceneJobRow[];
}

export function summarizeScenes(
  slots: (string | null)[],
  rows: { id: string; status: string; result_path: string | null }[],
) {
  const jobs = new Map(rows.map((j) => [j.id, j]));
  let done = 0,
    failed = 0,
    review = 0,
    active = 0;
  for (const id of slots) {
    if (!id) continue;
    const job = jobs.get(id);
    if (job?.status === "succeeded" && job.result_path) done++;
    else if (job && ["failed", "canceled", "cancelled"].includes(job.status)) failed++;
    else if (job && ["queued", "dispatching", "running"].includes(job.status)) active++;
    else review++;
  }
  return {
    total: slots.length,
    done,
    failed,
    review,
    active,
    ready: slots.length > 0 && done === slots.length,
  };
}
export type SceneProgress = ReturnType<typeof summarizeScenes>;

export async function sceneProgress(project: Project) {
  const slots = sceneSlots(project);
  return slots.length ? summarizeScenes(slots, await sceneRows(project)) : null;
}

export async function generateScenes(
  userId: string,
  projectId: string,
  mode: SceneMode,
  revision: string,
  expected: number,
  modelKey?: string,
): Promise<
  | { ok: true; total: number; count: number }
  | { ok: false; code: string; needed?: number; balance?: number }
> {
  const project = await loadProject(userId, projectId);
  if (!project?.storyboard?.scenes.length) return { ok: false, code: "no_storyboard" };
  if (project.updated_at !== revision || !["storyboard", "done", "failed"].includes(project.status))
    return { ok: false, code: "project_changed" };
  const rows = await sceneRows(project);
  const slots = sceneSlots(project);
  const progress = summarizeScenes(slots, rows);
  if (progress.active || progress.review) return { ok: false, code: "busy" };
  const reusable = new Set(
    rows.filter((r) => r.status === "succeeded" && r.result_path).map((r) => r.id),
  );
  const next = project.storyboard.scenes.map((_, i) => {
    const id = slots[i];
    return !progress.ready && project.scene_mode === mode && id && reusable.has(id) ? id : null;
  });
  const count = next.filter((id) => !id).length;
  const offers = await pricing(userId);
  const offer =
    modelKey === undefined ? offers[mode][0] : offers[mode].find((m) => m.modelKey === modelKey);
  if (!offer) return { ok: false, code: "unknown_model" };
  const total = quote(offer, count)!.credits;
  if (total !== expected) return { ok: false, code: "quote_changed" };
  if (offers.balance < total)
    return { ok: false, code: "insufficient_credits", needed: total, balance: offers.balance };
  const claimed = await changeProject(project, {
    status: "generating",
    scene_mode: mode,
    error_message: null,
    scene_jobs: { ...offer, slots: next, runId: crypto.randomUUID() },
  });
  if (!claimed) return { ok: false, code: "project_changed" };
  void feedScenes(userId, projectId);
  return { ok: true, total, count };
}

/**
 * Clears one scene slot while retaining every other slot. The subsequent feed
 * uses the same server-side reservation path as a full generation run.
 */
export async function regenerateScene(
  userId: string,
  projectId: string,
  sceneIndex: number,
  revision: string,
  expected: number,
): Promise<
  | { ok: true; total: number; count: number }
  | { ok: false; code: string; needed?: number; balance?: number }
> {
  const project = await loadProject(userId, projectId);
  if (!project?.storyboard?.scenes.length) return { ok: false, code: "no_storyboard" };
  if (
    !Number.isInteger(sceneIndex) ||
    sceneIndex < 0 ||
    sceneIndex >= project.storyboard.scenes.length
  )
    return { ok: false, code: "bad_scene" };
  if (project.updated_at !== revision || !["storyboard", "done", "failed"].includes(project.status))
    return { ok: false, code: "project_changed" };

  const rows = await sceneRows(project);
  const slots = sceneSlots(project);
  const progress = summarizeScenes(slots, rows);
  if (progress.active || progress.review) return { ok: false, code: "busy" };

  const mode = project.scene_mode;
  if (mode !== "image" && mode !== "video") return { ok: false, code: "unknown_model" };
  const offers = await pricing(userId);
  const selected = storedModel(project, rows);
  const offer =
    selected === undefined ? offers[mode][0] : offers[mode].find((m) => m.modelKey === selected);
  if (!offer) return { ok: false, code: "unknown_model" };

  const total = quote(offer, 1)!.credits;
  if (total !== expected) return { ok: false, code: "quote_changed" };
  if (offers.balance < total)
    return { ok: false, code: "insufficient_credits", needed: total, balance: offers.balance };

  const next = project.storyboard.scenes.map((_, index) => slots[index] ?? null);
  next[sceneIndex] = null;
  const claimed = await changeProject(project, {
    status: "generating",
    scene_mode: mode,
    error_message: null,
    scene_jobs: {
      ...offer,
      slots: next,
      runId: crypto.randomUUID(),
      onlyIndex: sceneIndex,
    } as SceneRun & { onlyIndex: number },
  });
  if (!claimed) return { ok: false, code: "project_changed" };
  void feedScenes(userId, projectId);
  return { ok: true, total, count: 1 };
}

// The RPC rechecks owner, run, error, refund and price under a row lock.
// Only a committed replacement changes the slot. No provider call occurs here.
async function recoverOverloads(project: Project, rows: Awaited<ReturnType<typeof sceneRows>>) {
  if (project.scene_mode !== "image" || !jcsdoConfig() || Array.isArray(project.scene_jobs))
    return "skip";
  const candidates = rows
    .filter(
      (row) =>
        row.kind === "image" &&
        row.status === "failed" &&
        row.error_code === "PROVIDER_OVERLOADED" &&
        ["topapi", "flow2api"].includes(row.provider),
    )
    .sort((a, b) => a.credits - b.credits);
  for (const row of candidates) {
    // Generated Supabase types predate the Editor operations.
    const client = supabaseAdmin as unknown as {
      rpc(
        name: "reserve_editor_image_failover",
        args: {
          _user: string;
          _project: string;
          _source: string;
          _revision: string;
        },
      ): PromiseLike<{ data: string | null; error: unknown }>;
    };
    const { data, error } = await client.rpc("reserve_editor_image_failover", {
      _user: project.user_id,
      _project: project.id,
      _source: row.id,
      _revision: project.updated_at,
    });
    if (error || !data) throw new Error("Recovery reservation could not be confirmed");
    if (data === "reserved" || data === "stale" || data === "wait") return data;
    if (data === "disabled") break;
  }
  return "skip";
}

const feeding = new Set<string>();
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// Reserve one slot at a time. create_jobs handles account limits and replays
// the existing job if a process stopped between reservation and recording it.
export async function feedScenes(userId: string, projectId: string) {
  if (feeding.has(projectId)) return;
  feeding.add(projectId);
  try {
    for (;;) {
      const project = await loadProject(userId, projectId);
      if (!project || project.status !== "generating" || !project.storyboard || !project.scene_mode)
        return;
      const mode = project.scene_mode;
      const slots = sceneSlots(project);
      const rows = await sceneRows(project);
      const progress = summarizeScenes(slots, rows);
      const run = project.scene_jobs;
      const onlyIndex = !Array.isArray(run)
        ? (run as (SceneRun & { onlyIndex?: number }) | null)?.onlyIndex
        : undefined;
      const index =
        onlyIndex === undefined ? slots.findIndex((id) => !id) : slots[onlyIndex] ? -1 : onlyIndex;
      if (onlyIndex === undefined && progress.failed && !progress.review && progress.active < 4) {
        const recovery = await recoverOverloads(project, rows);
        if (recovery !== "skip") {
          await wait(recovery === "wait" ? 15000 : 1000);
          continue;
        }
      }
      if (index < 0 || progress.review) {
        if (progress.active) {
          await wait(10000);
          continue;
        }
        const nextRun =
          run && !Array.isArray(run)
            ? (() => {
                const { onlyIndex: _onlyIndex, ...rest } = run as SceneRun & {
                  onlyIndex?: number;
                };
                return rest;
              })()
            : run;
        await changeProject(project, {
          ...(progress.ready
            ? { status: "storyboard" as const, error_message: null }
            : {
                status: "failed" as const,
                error_message: progress.review
                  ? "Could not complete. Please try again."
                  : "Refunded. Tap Retry to try again.",
              }),
          ...(run && !Array.isArray(run) && "onlyIndex" in run ? { scene_jobs: nextRun } : {}),
        });
        return;
      }
      if (progress.active >= 4) {
        await wait(10000);
        continue;
      }
      if (!run || Array.isArray(run)) {
        // Migrate an interrupted legacy queue before reserving more work.
        const available = (await pricing(userId))[mode];
        const selected = storedModel(project, rows);
        const offer = selected ? available.find((m) => m.modelKey === selected) : available[0];
        if (!offer || rows.some((row) => row.model_key !== offer.modelKey)) {
          await changeProject(project, {
            status: "failed",
            error_message: "The original model is unavailable. Review your scenes.",
          });
          return;
        }
        if (
          !(await changeProject(project, {
            scene_jobs: { ...offer, slots, runId: crypto.randomUUID() },
          }))
        )
          return;
        continue;
      }
      const scene = project.storyboard.scenes[index];
      if (!scene) throw new Error("Scene missing");
      const style = project.custom_style || editorStyleLabel(project.style);
      const direction = [
        "Style: " + style,
        mode === "video"
          ? "Camera motion: " + (scene.motion || "cinematic")
          : "One clear cinematic frame.",
        "Center the subject for a " +
          project.aspect_ratio +
          " crop. Show the subject in its setting. No lettering, numerals, dates, labels, " +
          "watermarks, subtitles, title cards or empty text panels. Titles are added later.",
        "No text, no letters, no numbers, no watermark, no typography, no Burmese calligraphy or writing on scrolls, books, signs, maps, or banners.",
      ].join("\n");
      const base = composeScenePromptWithAssets(scene, project.assets ?? []);
      const prompt = `${base.slice(0, MAX_PROMPT_CHARS - direction.length - 1)}\n${direction}`;
      let imageIds: string[] = [];
      const model =
        mode === "video"
          ? (await loadCatalog()).models.find((m) => m.model_key === run.modelKey)
          : undefined;
      if (mode === "video") {
        const selected = sceneAssets(scene, project.assets ?? []);
        if (selected.some((asset) => asset.imageInputId)) {
          const cap = capabilityOf(model, "reference");
          if (cap.imageModes.includes("reference")) {
            const owned = await ownedEditorImages(userId, selected);
            imageIds = owned.slice(0, cap.referenceLimit ?? IMAGE_MODE_LIMITS.reference.max);
          }
        }
      }
      const result = await submitJobs(
        userId,
        `editor-${run.runId}-${index}`,
        [
          {
            modelKey: run.modelKey,
            prompt,
            aspectRatio: sourceRatio(mode, project.aspect_ratio, run.modelKey),
            ...(imageIds.length ? { imageMode: "reference" as const, imageIds } : {}),
            ...(mode === "video"
              ? model?.provider === "muse2api"
                ? { seconds: 5 }
                : model?.provider === "topapi"
                  ? { seconds: 10 }
                  : { seconds: 8, size: "720p" as const }
              : {}),
          },
        ],
        1,
        run.free > 0 ? 0 : run.perScene,
        "editor",
      );
      if (!result.ok) {
        if (
          ["concurrency_limit", "rate_limit", "active_limit", "rate_limited"].includes(
            result.code,
          ) &&
          result.limit !== 0
        ) {
          await wait(15000);
          continue;
        }
        await changeProject(project, {
          status: "failed",
          error_message:
            result.code === "insufficient_credits"
              ? "Insufficient credits. Top up and retry missing scenes."
              : "Could not complete. Please try again.",
        });
        return;
      }
      const id = result.jobIds[0];
      if (!id) throw new Error("Missing job id");
      const next: SceneRun = {
        ...run,
        slots: slots.map((old, i) => (i === index ? id : old)),
        free: Math.max(0, run.free - 1),
      };
      if (!(await changeProject(project, { scene_jobs: next }))) return;
      await wait(1000);
    }
  } catch {
    // Retain the same run and idempotency key on an uncertain database response.
    console.error("[editor] Could not advance scenes", projectId);
  } finally {
    feeding.delete(projectId);
  }
}

export async function startRender(
  userId: string,
  projectId: string,
  revision: string,
): Promise<{ ok: true } | { ok: false; code: string }> {
  const project = await loadProject(userId, projectId);
  if (!project) return { ok: false, code: "not_found" };
  if (
    !project.storyboard ||
    project.updated_at !== revision ||
    !["storyboard", "failed", "generating", "done"].includes(project.status)
  )
    return { ok: false, code: "project_changed" };
  const progress = await sceneProgress(project);
  if (!progress?.ready || progress.total !== project.storyboard.scenes.length)
    return { ok: false, code: "scenes_not_ready" };
  const creds = dockerSandboxCreds();
  const r2 = r2Env();
  if (!creds || !r2) return { ok: false, code: "not_configured" };

  const claim = await changeProject(project, { status: "rendering", error_message: null });
  if (!claim) return { ok: false, code: "project_changed" };

  try {
    const worker = await enqueueRender(claim);
    void followRender(worker, restoreRender, prepareRender, claim);
  } catch {
    await changeProject(claim, {
      status: "failed",
      error_message: "Render failed. Retry Render MP4 using your existing scenes.",
    });
    return { ok: false, code: "render_unavailable" };
  }
  return { ok: true };
}

async function restoreRender(client: Sandboxes, worker: Worker) {
  const snapshot = await client.snapshots.get(editorWorkerSnapshot());
  const displayName = `flow-render-${worker.attempt_id.replaceAll("-", "").slice(0, 16)}`;
  return snapshot.restore({ displayName });
}

export async function recoverEditorRenders() {
  await resumeRenders(restoreRender, prepareRender);
}

async function prepareRender(project: Project, worker: Worker, fork: Sandbox, r2: R2Config) {
  const userId = project.user_id;
  const storyboard = project.storyboard as Storyboard;
  const jobIds = sceneSlots(project);
  const jobs = await sceneRows(project);
  const byId = new Map((jobs ?? []).map((j) => [j.id, j]));
  const size = RATIO_SIZE[String(project.aspect_ratio)] ?? RATIO_SIZE["9:16"]!;
  const resultPath = outputKey(worker);
  const manifest = {
    progressPath,
    heartbeat: true,
    uploadUrl: presignPut(r2, resultPath, 7200),
    duration: project.harness_meta?.["studioTimeline"]
      ? storyboard.scenes.at(-1)?.end
      : (project.transcript?.duration ??
        project.audio_seconds ??
        storyboard.scenes.at(-1)?.end ??
        null),
    transcriptSegments: renderTiming(project, storyboard.scenes[0]!).transcriptSegments,
    audioUrl:
      project.voiceover_mode === "off" || !project.audio_path
        ? null
        : presignGet(r2, projectFile(project, "voice-over"), 7200),
    bgmUrl:
      project.bgm_mode !== "off" && project.bgm_path
        ? presignGet(r2, projectFile(project, "bgm"), 7200)
        : null,
    bgmVolumeDb: project.bgm_volume_db ?? (project.audio_path ? -22 : -4),
    logoUrl:
      project.logo_path && project.harness_meta?.["logoOverlay"] !== false
        ? presignGet(r2, projectFile(project, "logo"), 7200)
        : null,
    width: size.width,
    height: size.height,
    brandColor: String(project.brand_color ?? "#ffffff"),
    scenes: storyboard.scenes.map((scene, i) => {
      const job = byId.get(jobIds[i] as string);
      if (
        job?.status !== "succeeded" ||
        !job.result_path?.startsWith(userId + "/") ||
        job.result_path.includes("..")
      )
        throw new Error("Invalid scene file");
      // An operator can explicitly allow a degraded preview for one scene of one test.
      // Never modify any scene slot, generate new media, or replace customer images.
      const preview = worker.preview_scene === i + 1 && job.kind === "image";
      const previous = preview && i > 0 ? byId.get(jobIds[i - 1] as string) : undefined;
      return {
        ...(preview ? { thumbnailUrl: presignGet(r2, thumbnailPath(job.result_path), 7200) } : {}),
        ...(previous?.kind === "image" &&
        previous.status === "succeeded" &&
        previous.result_path?.startsWith(userId + "/") &&
        !previous.result_path.includes("..")
          ? { replacementUrl: presignGet(r2, previous.result_path, 7200) }
          : {}),
        start: scene.start,
        end: scene.end,
        narration: project.harness_meta?.["subtitles"] === false ? "" : scene.narration,
        onScreenText: project.harness_meta?.["subtitles"] === false ? "" : scene.onScreenText,
        motion: renderTiming(project, scene).motion,
        assetKind: job?.kind === "video" ? "video" : "image",
        assetUrl: presignGet(r2, String(job?.result_path), 7200),
      };
    }),
  };

  await saveProgress(project, { stage: "sandbox", scene: 0, total: jobIds.length, percent: null });
  const renderPy = readFileSync(join(process.cwd(), "editor-worker", "render.py"), "utf8");
  await fork.files.write("/tmp/render.py", renderPy);
  await fork.files.write("/tmp/manifest.json", JSON.stringify(manifest));
}
