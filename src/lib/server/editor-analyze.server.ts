import { editorFailureMessage } from "../render-progress";
import { audioPreferences, type AudioPreferences } from "../editor-audio";
import { readProgress } from "./render-progress.server";
// Editor analysis pipeline: Whisper transcription in a Docker Cloud Sandbox,
// then GPT-6.3 Astra (text) storyboard through the chosen gateway.
//
// Scaling: the worker snapshot is a template only. Every job forks its own
// isolated sandbox from it, runs, and deletes it, so users never share a
// machine or files. At most MAX_CONCURRENT_SANDBOXES jobs run at once
// (Docker's default account quota is 10; we keep headroom); extra jobs wait
// in the database as 'queued' and start as slots free up.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pat, Sandboxes } from "@docker/sandboxes";
import {
  changeProject,
  loadProject,
  ownedEditorImages,
  projectFile,
  projectReferences,
  type Project,
} from "./editor-project.server";
import { editorStyleLabel, MAX_AUDIO_SECONDS } from "../editor";
import {
  parseStoryboard,
  storyboardPrompt,
  type EditorAsset,
  type Storyboard,
  type TranscriptSegment,
} from "../editor-storyboard";
import {
  dockerSandboxCreds,
  editorAiBaseUrl,
  editorAiKey,
  editorAiModel,
  editorWorkerSnapshot,
  r2Env,
} from "./env.server";
import { presignGet } from "./r2.server";
import { r2Head } from "./r2.server";
import { thumbnailPath } from "../thumbnails";
import {
  acquireSandboxSlot,
  releaseSandboxSlot,
  sandboxSlotsBusy,
  MAX_CONCURRENT_SANDBOXES,
} from "./editor-sandbox.server";
import {
  feedScenes,
  sceneRows,
  sceneSlots,
  sceneProgress,
  sceneQuote,
  type SceneProgress,
} from "./editor-generate.server";

export { MAX_CONCURRENT_SANDBOXES } from "./editor-sandbox.server";
const AUDIO_LINK_SECONDS = 3600;
const TRANSCRIBE_TIMEOUT_MS = 25 * 60 * 1000;

async function transcribeInSandbox(audioUrl: string): Promise<{
  duration: number;
  segments: TranscriptSegment[];
}> {
  const creds = dockerSandboxCreds();
  if (!creds) throw new Error("Docker sandbox is not configured");
  const client = new Sandboxes({
    auth: pat({ username: creds.username, personalAccessToken: creds.pat }),
  });
  const snapshot = await client.snapshots.get(editorWorkerSnapshot());
  const fork = await snapshot.restore({ displayName: "flow-editor-job" });
  try {
    const sandbox = await fork.waitUntilRunning({ timeoutMs: 300_000 });
    const worker = readFileSync(join(process.cwd(), "editor-worker", "transcribe.py"), "utf8");
    await sandbox.files.write("/tmp/transcribe.py", worker);
    const result = await sandbox.processes.run(
      {
        args: ["python3", "/tmp/transcribe.py", audioUrl, "/tmp/transcript.json", "my"],
      },
      { timeoutMs: TRANSCRIBE_TIMEOUT_MS },
    );
    if (result.exitCode !== 0) {
      throw new Error(
        `Transcription failed: ${(result.stderr || result.stdout || "").slice(0, 300)}`,
      );
    }
    const raw = await sandbox.files.read("/tmp/transcript.json", { encoding: "utf8" });
    const parsed = JSON.parse(String(raw)) as {
      duration?: number;
      segments?: TranscriptSegment[];
    };
    const segments = (parsed.segments ?? []).filter(
      (s) => typeof s.text === "string" && s.text.trim().length > 0,
    );
    if (!segments.length) throw new Error("No speech was recognized in the voice-over");
    return { duration: parsed.duration ?? segments[segments.length - 1]!.end, segments };
  } finally {
    await fork.delete().catch(() => undefined);
  }
}

async function storyboardWithAstra(input: {
  styleLabel: string;
  customStyle: string | null;
  aspectRatio: string;
  duration: number;
  segments: TranscriptSegment[];
  scriptDraft?: string | null;
}): Promise<Storyboard> {
  const key = editorAiKey();
  if (!key) throw new Error("Storyboard AI is not configured");
  const response = await fetch(`${editorAiBaseUrl()}/chat/completions`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json",
      // The gateway sits behind Cloudflare and blocks default library agents.
      "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120 Safari/537.36",
    },
    body: JSON.stringify({
      model: editorAiModel(),
      messages: [
        {
          role: "user",
          content: storyboardPrompt({
            styleLabel: input.styleLabel,
            customStyle: input.customStyle,
            aspectRatio: input.aspectRatio,
            durationSeconds: input.duration,
            segments: input.segments,
            scriptDraft: input.scriptDraft ?? null,
          }),
        },
      ],
    }),
    signal: AbortSignal.timeout(300_000),
  });
  if (!response.ok) {
    throw new Error(`Storyboard AI returned ${response.status}`);
  }
  const data = (await response.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const content = data.choices?.[0]?.message?.content ?? "";
  const board = parseStoryboard(content, input.duration, input.segments);
  if (!board) throw new Error("Storyboard AI returned an unusable storyboard");
  return board;
}

async function runAnalysis(row: Project): Promise<void> {
  if (row.voiceover_mode === "off" || !row.audio_path) {
    const duration = Math.max(10, Math.min(300, Number(row.audio_seconds ?? 60)));
    const count = Math.max(1, Math.min(60, Math.ceil(duration / 5)));
    const each = duration / count;
    const scenes = Array.from({ length: count }, (_, i) => ({
      start: Math.round(i * each * 100) / 100,
      end: i === count - 1 ? duration : Math.round((i + 1) * each * 100) / 100,
      narration: "",
      visualPrompt: `${row.topic_prompt ?? row.title ?? "Create a coherent visual scene"}; shot ${i + 1} of ${count}`,
      onScreenText: "",
      motion: "",
      assetIds: [],
    }));
    const storyboard: Storyboard = { title: row.title, summary: row.topic_prompt ?? "", scenes };
    await changeProject(row, {
      status: "storyboard",
      storyboard,
      transcript: null,
      audio_seconds: duration,
      error_message: null,
      harness_stage: "storyboard",
    });
    return;
  }
  const r2 = r2Env();
  if (!r2) throw new Error("Storage is not configured");
  const audioUrl = presignGet(r2, projectFile(row, "voice-over"), AUDIO_LINK_SECONDS);
  const transcript = await transcribeInSandbox(audioUrl);
  if (!(transcript.duration > 0 && transcript.duration <= MAX_AUDIO_SECONDS))
    throw new Error("Invalid duration");
  const storyboard = await storyboardWithAstra({
    styleLabel: editorStyleLabel(row.style),
    customStyle: row.custom_style,
    aspectRatio: row.aspect_ratio,
    duration: transcript.duration,
    segments: transcript.segments,
    scriptDraft: row.script_draft ?? null,
  });
  await changeProject(row, {
    status: "storyboard",
    transcript,
    storyboard,
    audio_seconds: transcript.duration,
    error_message: null,
  });
}

export type StartAnalysisResult =
  { ok: true; status: "queued" | "analyzing" } | { ok: false; code: string };

/** Queues analysis for one uploaded project; returns immediately. */
export async function startEditorAnalysis(
  userId: string,
  projectId: string,
): Promise<StartAnalysisResult> {
  const project = await loadProject(userId, projectId);
  if (!project) return { ok: false, code: "not_found" };
  if (project.voiceover_mode !== "off" && project.audio_path && !dockerSandboxCreds())
    return { ok: false, code: "not_configured" };
  if (project.voiceover_mode !== "off" && project.audio_path && !editorAiKey())
    return { ok: false, code: "not_configured" };
  const status = project.status;
  if (status === "queued" || status === "analyzing") return { ok: true, status };
  if (project.storyboard || !["uploaded", "failed"].includes(status))
    return { ok: false, code: "not_uploaded" };
  const willWait = sandboxSlotsBusy();
  const claim = await changeProject(project, {
    status: willWait ? "queued" : "analyzing",
    error_message: null,
  });
  if (!claim) return { ok: false, code: "project_changed" };
  void (async () => {
    await acquireSandboxSlot();
    let current = claim;
    try {
      if (willWait) {
        const started = await changeProject(current, { status: "analyzing" });
        if (!started) return;
        current = started;
      }
      await runAnalysis(current);
    } catch (err) {
      const reason = err instanceof Error ? err.message : "";
      const error_message =
        reason === "Invalid duration"
          ? "Please use a voice-over up to 20 minutes long."
          : reason === "No speech was recognized in the voice-over"
            ? reason
            : "Analysis failed. Check the voice-over and try again.";
      console.error("[editor] analysis failed", projectId, error_message);
      await changeProject(current, { status: "failed", error_message }).catch(() => undefined);
    } finally {
      releaseSandboxSlot();
    }
  })();
  return { ok: true, status: willWait ? "queued" : "analyzing" };
}

export interface EditorProjectDetail extends Omit<AudioPreferences, "voiceId"> {
  voiceId: string | null;
  voiceoverMode: Project["voiceover_mode"];
  bgmMode: Project["bgm_mode"];
  bgmVolumeDb: number;
  bgmPrompt: string | null;
  topicPrompt: string | null;
  audioPath: string | null;
  bgmPath: string | null;
  logoUrl: string | null;
  subtitles: boolean;
  logoOverlay: boolean;
  instrumental: boolean;
  brandColor: string | null;
  aspectRatio: string;
  style: string;
  audioSeconds: number | null;
  assets: EditorAsset[];
  scriptDraft: string | null;
  id: string;
  title: string;
  revision: string;
  hasLogo: boolean;
  referenceUrls: string[];
  status: string;
  createdAt: string;
  updatedAt: string;
  errorMessage: string | null;
  transcript: { duration: number; segments: TranscriptSegment[] } | null;
  storyboard: Storyboard | null;
  sceneMode: Project["scene_mode"];
  sceneModelKey?: string | null;
  scenes: SceneProgress | null;
  sceneItems: Array<{
    index: number;
    jobId: string | null;
    status: string | null;
    kind: "image" | "video" | null;
    createdAt: string | null;
    updatedAt: string | null;
    clipUrl?: string | null;
    previewUrl: string | null;
    previewType: "image" | "video" | null;
  }>;
  quote: Awaited<ReturnType<typeof sceneQuote>> | null;
  renderProgress?: ReturnType<typeof readProgress>;
  downloadUrl: string | null;
}

export async function getEditorProject(
  userId: string,
  projectId: string,
): Promise<EditorProjectDetail | null> {
  const row = await loadProject(userId, projectId);
  if (!row) return null;
  if (row.status === "generating") void feedScenes(userId, projectId);
  const scenes = await sceneProgress(row);
  const slots = sceneSlots(row);
  const rows = await sceneRows(row);
  const byId = new Map(rows.map((job) => [job.id, job]));
  const r2 = r2Env();
  const sceneItems = await Promise.all(
    (row.storyboard?.scenes ?? []).map(async (_, index) => {
      const jobId = slots[index] ?? null;
      const job = jobId ? byId.get(jobId) : undefined;
      const kind: "image" | "video" | null =
        job?.kind === "video" ? "video" : job?.kind === "image" ? "image" : null;
      const safeResult =
        typeof job?.result_path === "string" &&
        job.result_path.startsWith(`${userId}/`) &&
        !job.result_path.includes("..")
          ? job.result_path
          : null;
      let previewUrl: string | null = null;
      let previewType: "image" | "video" | null = null;
      if (r2 && job?.status === "succeeded" && safeResult) {
        try {
          if (kind === "video") {
            const thumbnail = thumbnailPath(safeResult);
            const hasThumbnail = !!(await r2Head(r2, thumbnail));
            previewUrl = hasThumbnail
              ? presignGet(r2, thumbnail, 600)
              : presignGet(r2, safeResult, 600);
            previewType = hasThumbnail ? "image" : "video";
          } else if (kind === "image") {
            previewUrl = presignGet(r2, safeResult, 600);
            previewType = "image";
          }
        } catch {
          previewUrl = null;
          previewType = null;
        }
      }
      return {
        index,
        jobId,
        status: job?.status ?? null,
        kind,
        createdAt: job?.created_at ?? null,
        updatedAt: job?.updated_at ?? null,
        clipUrl:
          r2 && safeResult && kind === "video" && job?.status === "succeeded"
            ? presignGet(r2, safeResult, 600)
            : null,
        previewUrl,
        previewType,
      };
    }),
  );
  const canGenerate =
    ["storyboard", "failed", "done"].includes(row.status) && !scenes?.active && !scenes?.review;
  const prefix = `editor/${userId}/${projectId}/`;
  const resultPath =
    row.result_path?.startsWith(prefix) &&
    /^final(?:-[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})?\.mp4$/.test(
      row.result_path.slice(prefix.length),
    )
      ? row.result_path
      : null;
  const preferences = audioPreferences.safeParse(row.harness_meta).data;
  return {
    id: row.id,
    ...preferences,
    voiceId: preferences?.voiceId ?? null,
    voiceoverMode: row.voiceover_mode ?? (row.audio_path ? "upload" : "off"),
    bgmMode: row.bgm_mode ?? "off",
    bgmVolumeDb: row.bgm_volume_db ?? (row.voiceover_mode === "off" ? -4 : -22),
    bgmPrompt: row.bgm_prompt,
    topicPrompt: row.topic_prompt,
    audioPath: r2 && row.audio_path ? presignGet(r2, projectFile(row, "voice-over"), 3600) : null,
    bgmPath: r2 && row.bgm_path ? presignGet(r2, projectFile(row, "bgm"), 3600) : null,
    logoUrl: r2 && row.logo_path ? presignGet(r2, projectFile(row, "logo"), 3600) : null,
    subtitles: row.harness_meta?.["subtitles"] !== false,
    logoOverlay: !!row.logo_path && row.harness_meta?.["logoOverlay"] !== false,
    instrumental: row.harness_meta?.["instrumental"] !== false,
    brandColor: row.brand_color,
    aspectRatio: row.aspect_ratio,
    style: row.custom_style || editorStyleLabel(row.style),
    audioSeconds: row.audio_seconds,
    revision: row.updated_at,
    hasLogo: !!row.logo_path,
    referenceUrls: r2 ? projectReferences(row).map((path) => presignGet(r2, path, 3600)) : [],
    title: row.title,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    renderProgress: readProgress(row),
    errorMessage: row.error_message ? editorFailureMessage(row.error_message) : null,
    transcript: row.transcript,
    assets: row.assets ?? [],
    scriptDraft: row.script_draft ?? null,
    storyboard: row.storyboard,
    sceneMode: row.scene_mode,
    sceneModelKey:
      row.scene_jobs && !Array.isArray(row.scene_jobs) ? row.scene_jobs.modelKey : null,
    scenes,
    sceneItems,
    quote:
      canGenerate && row.storyboard?.scenes.length
        ? await sceneQuote(row, scenes).catch(() => null)
        : null,
    downloadUrl:
      resultPath && r2
        ? presignGet(r2, resultPath, 3600, { downloadName: "flow-editor-video.mp4" })
        : null,
  };
}

/** A first script plan must cover the recording; subsequent edits keep the original beats. */
function validTiming(project: Project, storyboard: Storyboard, studio = false) {
  // A Studio outline owns its timeline. Recorded projects retain the original
  // duration guard unless the caller explicitly requests an edited timeline.
  if (studio) {
    return (
      (storyboard.scenes.at(-1)?.end ?? Infinity) <= MAX_AUDIO_SECONDS &&
      storyboard.scenes.every(
        (scene, i) =>
          scene.start === (storyboard.scenes[i - 1]?.end ?? 0) &&
          scene.end > scene.start &&
          !!scene.visualPrompt.trim(),
      )
    );
  }
  const saved = project.storyboard;
  if (!saved) {
    const duration = project.audio_seconds;
    return (
      !!duration &&
      duration > 0 &&
      duration <= MAX_AUDIO_SECONDS &&
      !project.scene_mode &&
      !project.scene_jobs &&
      !project.transcript &&
      storyboard.scenes.at(-1)?.end === Math.round(duration * 100) / 100 &&
      storyboard.scenes.every(
        (scene, i) =>
          scene.start === (storyboard.scenes[i - 1]?.end ?? 0) &&
          scene.end > scene.start &&
          !!scene.visualPrompt.trim(),
      )
    );
  }
  return (
    saved.scenes.length === storyboard.scenes.length &&
    saved.scenes.every(
      (scene, i) =>
        scene.start === storyboard.scenes[i]?.start && scene.end === storyboard.scenes[i]?.end,
    )
  );
}

// Save tags and their asset definitions in one revision when both have changed.
export async function saveEditorAssets(
  userId: string,
  input: {
    projectId: string;
    revision: string;
    assets: EditorAsset[];
    scriptDraft?: string | null | undefined;
    storyboard?: Storyboard | undefined;
  },
) {
  const project = await loadProject(userId, input.projectId);
  if (
    !project ||
    input.revision !== project.updated_at ||
    !["uploaded", "storyboard", "failed", "done"].includes(project.status) ||
    (input.storyboard && !validTiming(project, input.storyboard))
  )
    return { ok: false, code: "project_changed" } as const;
  const progress = await sceneProgress(project);
  if (progress?.active || progress?.review) return { ok: false, code: "busy" } as const;
  const owned = new Set(await ownedEditorImages(userId, input.assets));
  if (input.assets.some((asset) => asset.imageInputId && !owned.has(asset.imageInputId)))
    return { ok: false, code: "bad_images" } as const;
  const updated = await changeProject(project, {
    assets: input.assets,
    ...(input.scriptDraft !== undefined ? { script_draft: input.scriptDraft } : {}),
    ...(input.storyboard
      ? { storyboard: input.storyboard, status: "storyboard", error_message: null }
      : {}),
  });
  return updated
    ? ({ ok: true, revision: updated.updated_at } as const)
    : ({ ok: false, code: "project_changed" } as const);
}

export async function saveEditorStoryboard(
  userId: string,
  projectId: string,
  storyboard: Storyboard,
  revision: string,
  studio = false,
) {
  const project = await loadProject(userId, projectId);
  if (
    !project ||
    !validTiming(project, storyboard, studio) ||
    revision !== project.updated_at ||
    !["uploaded", "storyboard", "failed", "done"].includes(project.status)
  )
    return { ok: false } as const;
  const progress = await sceneProgress(project);
  if (progress?.active || progress?.review) return { ok: false } as const;
  const updated = await changeProject(project, {
    storyboard,
    ...(studio && project.storyboard?.scenes.length !== storyboard.scenes.length
      ? { scene_jobs: null, scene_mode: null, result_path: null }
      : {}),
    ...(studio && !project.audio_path ? { audio_seconds: storyboard.scenes.at(-1)!.end } : {}),
    ...(studio ? { harness_meta: { ...project.harness_meta, studioTimeline: true } } : {}),
    status: "storyboard",
    error_message: null,
  });
  return updated ? ({ ok: true, revision: updated.updated_at } as const) : ({ ok: false } as const);
}
