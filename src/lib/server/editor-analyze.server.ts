// Editor analysis pipeline: Whisper transcription in a Docker Cloud Sandbox,
// then GPT-6.3 Astra (text) storyboard through the chosen gateway.
//
// Scaling: the worker snapshot is a template only. Every job forks its own
// isolated sandbox from it, runs, and deletes it, so users never share a
// machine or files. At most MAX_CONCURRENT_SANDBOXES jobs run at once
// (Docker's default account quota is 10; we keep headroom); extra jobs wait
// in the database as 'queued' and start as slots free up.
import { pat, Sandboxes } from "@docker/sandboxes";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { editorStyleLabel } from "../editor";
import {
  parseStoryboard,
  storyboardPrompt,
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
import { feedScenes, sceneProgress, sceneQuote, type SceneProgress } from "./editor-generate.server";

type Row = Record<string, unknown>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = supabaseAdmin as unknown as { from: (table: string) => any };

export const MAX_CONCURRENT_SANDBOXES = 8;
const AUDIO_LINK_SECONDS = 3600;
const TRANSCRIBE_TIMEOUT_MS = 25 * 60 * 1000;

let running = 0;
const waiting: Array<() => void> = [];

function acquireSlot(): Promise<void> {
  if (running < MAX_CONCURRENT_SANDBOXES) {
    running += 1;
    return Promise.resolve();
  }
  return new Promise((resolve) => waiting.push(resolve));
}

function releaseSlot(): void {
  const next = waiting.shift();
  if (next) next();
  else running = Math.max(0, running - 1);
}

async function setStatus(projectId: string, patch: Row): Promise<void> {
  await db
    .from("editor_projects")
    .update({ ...patch, updated_at: new Date().toISOString() })
    .eq("id", projectId);
}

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
    const result = await sandbox.processes.run(
      {
        args: [
          "python3",
          "/opt/editor/transcribe.py",
          audioUrl,
          "/tmp/transcript.json",
          "my",
        ],
      },
      { timeoutMs: TRANSCRIBE_TIMEOUT_MS },
    );
    if (result.exitCode !== 0) {
      throw new Error(`Transcription failed: ${(result.stderr || result.stdout || "").slice(0, 300)}`);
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
    return { duration: parsed.duration ?? segments[segments.length - 1].end, segments };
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
}): Promise<Storyboard> {
  const key = editorAiKey();
  if (!key) throw new Error("Storyboard AI is not configured");
  const response = await fetch(`${editorAiBaseUrl()}/chat/completions`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json",
      // The gateway sits behind Cloudflare and blocks default library agents.
      "User-Agent":
        "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120 Safari/537.36",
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
  const board = parseStoryboard(content, input.duration);
  if (!board) throw new Error("Storyboard AI returned an unusable storyboard");
  return board;
}

async function runAnalysis(projectId: string): Promise<void> {
  const { data, error } = await db
    .from("editor_projects")
    .select("audio_path, style, custom_style, aspect_ratio")
    .eq("id", projectId)
    .maybeSingle();
  if (error || !data) throw new Error("The project could not be loaded");
  const row = data as Row;
  const r2 = r2Env();
  if (!r2) throw new Error("Storage is not configured");

  await setStatus(projectId, { status: "analyzing", error_message: null });
  const audioUrl = presignGet(r2, String(row.audio_path), AUDIO_LINK_SECONDS);
  const transcript = await transcribeInSandbox(audioUrl);
  const storyboard = await storyboardWithAstra({
    styleLabel: editorStyleLabel(String(row.style ?? "")),
    customStyle: typeof row.custom_style === "string" ? row.custom_style : null,
    aspectRatio: String(row.aspect_ratio ?? "9:16"),
    duration: transcript.duration,
    segments: transcript.segments,
  });
  await setStatus(projectId, {
    status: "storyboard",
    transcript: { duration: transcript.duration, segments: transcript.segments },
    storyboard,
    error_message: null,
  });
}

export type StartAnalysisResult =
  | { ok: true; status: "queued" | "analyzing" }
  | { ok: false; code: string };

/** Queues analysis for one uploaded project; returns immediately. */
export async function startEditorAnalysis(
  userId: string,
  projectId: string,
): Promise<StartAnalysisResult> {
  if (!dockerSandboxCreds() || !editorAiKey()) return { ok: false, code: "not_configured" };
  const { data, error } = await db
    .from("editor_projects")
    .select("status")
    .eq("id", projectId)
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw new Error("The project could not be loaded");
  if (!data) return { ok: false, code: "not_found" };
  const status = String((data as Row).status ?? "");
  if (status === "queued" || status === "analyzing") return { ok: true, status };
  if (status !== "uploaded" && status !== "storyboard" && status !== "failed") {
    return { ok: false, code: "not_uploaded" };
  }
  const willWait = running >= MAX_CONCURRENT_SANDBOXES;
  await setStatus(projectId, {
    status: willWait ? "queued" : "analyzing",
    error_message: null,
  });
  void (async () => {
    await acquireSlot();
    try {
      await runAnalysis(projectId);
    } catch (err) {
      console.error("[editor] analysis failed", projectId, err);
      await setStatus(projectId, {
        status: "failed",
        error_message: err instanceof Error ? err.message.slice(0, 500) : "Analysis failed",
      }).catch(() => undefined);
    } finally {
      releaseSlot();
    }
  })();
  return { ok: true, status: willWait ? "queued" : "analyzing" };
}

export interface EditorProjectDetail {
  id: string;
  title: string;
  status: string;
  errorMessage: string | null;
  transcript: { duration: number; segments: TranscriptSegment[] } | null;
  storyboard: Storyboard | null;
  sceneMode: string | null;
  scenes: SceneProgress | null;
  quote: Awaited<ReturnType<typeof sceneQuote>> | null;
  downloadUrl: string | null;
}

export async function getEditorProject(
  userId: string,
  projectId: string,
): Promise<EditorProjectDetail | null> {
  const { data, error } = await db
    .from("editor_projects")
    .select("id, title, status, error_message, transcript, storyboard, scene_mode, scene_jobs, result_path")
    .eq("id", projectId)
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw new Error("The project could not be loaded");
  if (!data) return null;
  if ((data as Row).status === "generating") void feedScenes(userId, projectId);
  const row = data as Row;
  return {
    id: String(row.id),
    title: String(row.title ?? "Untitled video"),
    status: String(row.status ?? "draft"),
    errorMessage: typeof row.error_message === "string" ? row.error_message : null,
    transcript: (row.transcript as EditorProjectDetail["transcript"]) ?? null,
    storyboard: (row.storyboard as Storyboard | null) ?? null,
    sceneMode: typeof row.scene_mode === "string" ? row.scene_mode : null,
    scenes: await sceneProgress(row),
    quote: (row.storyboard as Storyboard | null)?.scenes?.length
      ? await sceneQuote((row.storyboard as Storyboard).scenes.length)
      : null,
    downloadUrl:
      row.status === "done" && typeof row.result_path === "string" && r2Env()
        ? presignGet(r2Env()!, row.result_path, 3600, { downloadName: "flow-editor-video.mp4" })
        : null,
  };
}

/** Saves the user's storyboard edits; scene times stay as reviewed. */
export async function saveEditorStoryboard(
  userId: string,
  projectId: string,
  storyboard: Storyboard,
): Promise<{ ok: boolean }> {
  const { error } = await db
    .from("editor_projects")
    .update({ storyboard, updated_at: new Date().toISOString() })
    .eq("id", projectId)
    .eq("user_id", userId);
  if (error) throw new Error("The storyboard could not be saved");
  return { ok: true };
}
