import { voiceSettings as loadVoiceSettings } from "./voice-catalog.server";
import { normalizeBurmeseForTts } from "./burmese-tts-normalize.server";
import {
  audioPreferences,
  type AudioPreferences,
  type SpokenLanguage,
  type VoiceSettings,
} from "../editor-audio";
import { createVibiTts } from "./vibi-tts.server";
import { reserveHarnessAttempt } from "./harness-rate-guard.server";
// Audio-Driven Video Editor projects. Media uploads go browser -> R2 directly on
// short-lived presigned PUT links issued here; the server verifies each object
// landed (HEAD) before a project counts as uploaded. Analysis (GPT-6.3 Astra)
// is wired separately and reports not_configured until EDITOR_AI_API_KEY is set.
import {
  loadProject,
  changeProject,
  db,
  projectFile,
  projectReferences,
  type Project as Row,
} from "./editor-project.server";
import {
  AUDIO_MIME_EXT,
  IMAGE_MIME_EXT,
  MAX_AUDIO_BYTES,
  MAX_AUDIO_SECONDS,
  MAX_BRAND_IMAGE_BYTES,
  MAX_REFERENCES,
  type EditorRatioId,
  type EditorStyleId,
} from "../editor";
import { dockerSandboxCreds, editorAiKey, r2Env } from "./env.server";
import { presignPut, r2Head, r2Put } from "./r2.server";

const UPLOAD_LINK_SECONDS = 900;

export interface EditorUploadFile {
  name: string;
  mime: string;
  bytes: number;
}

export interface CreateEditorProjectInput {
  style: EditorStyleId;
  customStyle?: string | undefined;
  aspectRatio: EditorRatioId;
  brandColor?: string | undefined;
  audio: EditorUploadFile & { seconds?: number | undefined };
  logo?: EditorUploadFile | undefined;
  references?: EditorUploadFile[] | undefined;
}

export type CreateEditorProjectResult =
  | {
      ok: true;
      projectId: string;
      uploads: { kind: "audio" | "logo" | "reference"; index: number; url: string }[];
    }
  | { ok: false; code: string };

function checkFile(
  file: EditorUploadFile,
  allowed: Record<string, string>,
  maxBytes: number,
): string | null {
  if (!Object.hasOwn(allowed, file.mime)) return "unsupported_type";
  if (!Number.isFinite(file.bytes) || file.bytes <= 0 || file.bytes > maxBytes) return "too_large";
  return null;
}

export async function createEditorProject(
  userId: string,
  input: CreateEditorProjectInput,
): Promise<CreateEditorProjectResult> {
  const r2 = r2Env();
  if (!r2) return { ok: false, code: "storage_not_configured" };

  const audioError = checkFile(input.audio, AUDIO_MIME_EXT, MAX_AUDIO_BYTES);
  if (audioError) return { ok: false, code: audioError };
  if (input.audio.seconds !== undefined && input.audio.seconds > MAX_AUDIO_SECONDS) {
    return { ok: false, code: "audio_too_long" };
  }
  if (input.logo) {
    const logoError = checkFile(input.logo, IMAGE_MIME_EXT, MAX_BRAND_IMAGE_BYTES);
    if (logoError) return { ok: false, code: logoError };
  }
  const references = (input.references ?? []).slice(0, MAX_REFERENCES);
  for (const ref of references) {
    const refError = checkFile(ref, IMAGE_MIME_EXT, MAX_BRAND_IMAGE_BYTES);
    if (refError) return { ok: false, code: refError };
  }

  const projectId = crypto.randomUUID();
  const base = `${userId}/editor/${projectId}`;
  const audioPath = `${base}/voice-over.${AUDIO_MIME_EXT[input.audio.mime]}`;
  const logoPath = input.logo ? `${base}/logo.${IMAGE_MIME_EXT[input.logo.mime]}` : null;
  const referencePaths = references.map(
    (ref, i) => `${base}/reference-${i + 1}.${IMAGE_MIME_EXT[ref.mime]}`,
  );

  const title = input.audio.name.replace(/\.[^.]+$/, "").slice(0, 120) || "Untitled video";
  const { error } = await db.from("editor_projects").insert({
    id: projectId,
    user_id: userId,
    title,
    style: input.style,
    custom_style: input.customStyle?.slice(0, 500) || null,
    aspect_ratio: input.aspectRatio,
    brand_color: input.brandColor || null,
    audio_path: audioPath,
    audio_name: input.audio.name.slice(0, 200),
    audio_mime: input.audio.mime,
    audio_bytes: input.audio.bytes,
    audio_seconds: input.audio.seconds ?? null,
    logo_path: logoPath,
    reference_paths: referencePaths,
    status: "draft",
  });
  if (error) throw new Error("The project could not be saved");

  const uploads: { kind: "audio" | "logo" | "reference"; index: number; url: string }[] = [
    { kind: "audio", index: 0, url: presignPut(r2, audioPath, UPLOAD_LINK_SECONDS) },
  ];
  if (logoPath)
    uploads.push({ kind: "logo", index: 0, url: presignPut(r2, logoPath, UPLOAD_LINK_SECONDS) });
  referencePaths.forEach((path, index) =>
    uploads.push({ kind: "reference", index, url: presignPut(r2, path, UPLOAD_LINK_SECONDS) }),
  );
  return { ok: true, projectId, uploads };
}

export type ConfirmEditorUploadsResult = { ok: true } | { ok: false; code: string };

/** Marks a project uploaded only when every expected object is really in R2. */
export async function confirmEditorUploads(
  userId: string,
  projectId: string,
): Promise<ConfirmEditorUploadsResult> {
  const r2 = r2Env();
  if (!r2) return { ok: false, code: "storage_not_configured" };
  const { data, error } = await db
    .from("editor_projects")
    .select("id, user_id, audio_path, audio_bytes, logo_path, reference_paths, status")
    .eq("id", projectId)
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw new Error("The project could not be loaded");
  if (!data) return { ok: false, code: "not_found" };
  const row = data as Row;
  if (row.status !== "draft") return { ok: true };

  const paths = [
    ...(row.audio_path && row.voiceover_mode !== "off" ? [projectFile(row, "voice-over")] : []),
    ...projectReferences(row),
  ];
  if (row.logo_path) paths.push(projectFile(row, "logo"));
  for (const path of paths) {
    const size = await r2Head(r2, path);
    if (
      size === null ||
      size <= 0 ||
      (row.audio_path && path === row.audio_path
        ? size !== Number(row.audio_bytes) || size > MAX_AUDIO_BYTES
        : size > MAX_BRAND_IMAGE_BYTES)
    )
      return { ok: false, code: "upload_incomplete" };
  }
  const { error: updateError } = await db
    .from("editor_projects")
    .update({ status: "uploaded", updated_at: new Date().toISOString() })
    .eq("id", projectId)
    .eq("user_id", userId)
    .eq("status", "draft");
  if (updateError) throw new Error("The project could not be updated");
  return { ok: true };
}

export interface EditorProjectSummary {
  id: string;
  title: string;
  style: string;
  aspectRatio: string;
  status: string;
  audioSeconds: number | null;
  createdAt: string;
}

export async function listEditorProjects(userId: string): Promise<EditorProjectSummary[]> {
  // A deploy restart can kill an in-flight analysis; free stale jobs for retry.
  const staleBefore = new Date(Date.now() - 45 * 60 * 1000).toISOString();
  await db
    .from("editor_projects")
    .update({
      status: "failed",
      updated_at: new Date().toISOString(),
      error_message: "Analysis was interrupted. Please tap Analyze again.",
    })
    .eq("user_id", userId)
    .in("status", ["queued", "analyzing"])
    .lt("updated_at", staleBefore);
  // Allow the full worker startup, render and upload time before offering retry.
  await db
    .from("editor_projects")
    .update({
      status: "failed",
      updated_at: new Date().toISOString(),
      error_message: "Render was interrupted. Render again using your existing scenes.",
    })
    .eq("user_id", userId)
    .eq("status", "rendering")
    .lt("updated_at", new Date(Date.now() - 80 * 60_000).toISOString());
  const { data, error } = await db
    .from("editor_projects")
    .select("id, title, style, aspect_ratio, status, audio_seconds, created_at")
    .eq("user_id", userId)
    .neq("status", "draft")
    .order("created_at", { ascending: false })
    .limit(20);
  if (error) throw new Error("Your projects could not be loaded");
  return ((data ?? []) as Row[]).map((row) => ({
    id: String(row.id),
    title: String(row.title ?? "Untitled video"),
    style: String(row.style ?? ""),
    aspectRatio: String(row.aspect_ratio ?? ""),
    status: String(row.status ?? "draft"),
    audioSeconds: typeof row.audio_seconds === "number" ? row.audio_seconds : null,
    createdAt: String(row.created_at ?? ""),
  }));
}

export function editorAnalysisConfigured(): boolean {
  return !!(editorAiKey() && dockerSandboxCreds() && r2Env());
}

export interface HarnessCreateInput
  extends Omit<CreateEditorProjectInput, "audio">, AudioPreferences {
  bgmVolumeDb?: number | undefined;
  voiceoverMode: "ai" | "upload" | "off";
  bgmMode: "ai" | "upload" | "off";
  topicPrompt?: string | undefined;
  bgmPrompt?: string | undefined;
  audio?: CreateEditorProjectInput["audio"] | undefined;
}

export async function createHarnessProject(userId: string, input: HarnessCreateInput) {
  const audio = {
    bgm_mode: input.bgmMode,
    bgm_volume_db: input.bgmVolumeDb ?? (input.voiceoverMode === "off" ? -4 : -22),
    bgm_prompt: input.bgmPrompt ?? null,
    harness_meta: audioPreferences.parse(input),
  };
  if (input.voiceoverMode === "upload") {
    if (!input.audio) return { ok: false as const, code: "invalid_input" };
    const made = await createEditorProject(userId, { ...input, audio: input.audio });
    if (!made.ok) return made;
    await db
      .from("editor_projects")
      .update({
        voiceover_mode: "upload",
        ...audio,
        topic_prompt: input.topicPrompt?.slice(0, 2000) ?? null,
      })
      .eq("id", made.projectId)
      .eq("user_id", userId);
    return made;
  }
  const r2 = r2Env();
  if (!r2) return { ok: false as const, code: "storage_not_configured" };
  if (input.logo) {
    const e = checkFile(input.logo, IMAGE_MIME_EXT, MAX_BRAND_IMAGE_BYTES);
    if (e) return { ok: false as const, code: e };
  }
  const refs = (input.references ?? []).slice(0, MAX_REFERENCES);
  for (const r of refs) {
    const e = checkFile(r, IMAGE_MIME_EXT, MAX_BRAND_IMAGE_BYTES);
    if (e) return { ok: false as const, code: e };
  }
  const id = crypto.randomUUID(),
    base = `${userId}/editor/${id}`,
    logoPath = input.logo ? `${base}/logo.${IMAGE_MIME_EXT[input.logo.mime]}` : null;
  const referencePaths = refs.map((r, i) => `${base}/reference-${i + 1}.${IMAGE_MIME_EXT[r.mime]}`);
  const { error } = await db.from("editor_projects").insert({
    id,
    user_id: userId,
    title: (input.topicPrompt || "Untitled video").slice(0, 80),
    style: input.style,
    custom_style: input.customStyle?.slice(0, 500) || null,
    aspect_ratio: input.aspectRatio,
    brand_color: input.brandColor || null,
    audio_path: null,
    audio_bytes: 0,
    audio_seconds: null,
    logo_path: logoPath,
    reference_paths: referencePaths,
    status: "uploaded",
    voiceover_mode: input.voiceoverMode,
    ...audio,
    topic_prompt: input.topicPrompt?.slice(0, 2000) ?? null,
  });
  if (error) throw new Error("The project could not be saved");
  const uploads: Array<{ kind: "logo" | "reference"; index: number; url: string }> = [];
  if (logoPath)
    uploads.push({ kind: "logo", index: 0, url: presignPut(r2, logoPath, UPLOAD_LINK_SECONDS) });
  referencePaths.forEach((p, index) =>
    uploads.push({ kind: "reference", index, url: presignPut(r2, p, UPLOAD_LINK_SECONDS) }),
  );
  return { ok: true as const, projectId: id, uploads };
}

export async function uploadProjectBgm(userId: string, projectId: string, file: EditorUploadFile) {
  const r2 = r2Env();
  if (!r2) return { ok: false as const, code: "unavailable" };
  const allowed = {
    "audio/mpeg": "mp3",
    "audio/wav": "wav",
    "audio/mp4": "m4a",
    "audio/aac": "aac",
    "audio/ogg": "ogg",
  };
  const err = checkFile(file, allowed, MAX_AUDIO_BYTES);
  if (err) return { ok: false as const, code: err };
  const project = await db
    .from("editor_projects")
    .select("id,user_id,status")
    .eq("id", projectId)
    .eq("user_id", userId)
    .maybeSingle();
  if (project.error || !project.data) return { ok: false as const, code: "not_found" };
  const path = `${userId}/editor/${projectId}/bgm.${allowed[file.mime as keyof typeof allowed]}`;
  return {
    ok: true as const,
    url: presignPut(r2, path, UPLOAD_LINK_SECONDS),
    path,
    bytes: file.bytes,
  };
}

export async function confirmProjectBgmUpload(
  userId: string,
  projectId: string,
  bytes: number,
  mime = "audio/mpeg",
) {
  const r2 = r2Env();
  const project = await loadProject(userId, projectId);
  const ext = mime === "audio/aac" ? "aac" : AUDIO_MIME_EXT[mime];
  if (!project || !r2 || !ext || !["mp3", "wav", "m4a", "aac", "ogg"].includes(ext))
    return { ok: false as const, code: "invalid_input" };
  const path = `${userId}/editor/${projectId}/bgm.${ext}`;
  if (bytes <= 0 || bytes > MAX_AUDIO_BYTES || (await r2Head(r2, path)) !== bytes)
    return { ok: false as const, code: "upload_incomplete" };
  return { ok: !!(await changeProject(project, { bgm_path: path, bgm_mode: "upload" })) };
}
export async function studioUpload(
  userId: string,
  input: {
    projectId: string;
    kind: "logo" | "voice-over";
    file: EditorUploadFile;
    confirm: boolean;
    revision: string;
  },
) {
  const r2 = r2Env();
  const project = await loadProject(userId, input.projectId);
  const logo = input.kind === "logo";
  const types = logo ? IMAGE_MIME_EXT : AUDIO_MIME_EXT;
  if (
    !r2 ||
    !project ||
    project.updated_at !== input.revision ||
    !["uploaded", "storyboard", "failed", "done"].includes(project.status) ||
    checkFile(input.file, types, logo ? MAX_BRAND_IMAGE_BYTES : MAX_AUDIO_BYTES)
  )
    return { ok: false as const };
  const path = `${userId}/editor/${project.id}/${input.kind}.${types[input.file.mime]}`;
  if (!input.confirm) return { ok: true as const, url: presignPut(r2, path, UPLOAD_LINK_SECONDS) };
  if ((await r2Head(r2, path)) !== input.file.bytes) return { ok: false as const };
  return {
    ok: !!(await changeProject(
      project,
      logo
        ? { logo_path: path, harness_meta: { ...project.harness_meta, logoOverlay: true } }
        : {
            audio_path: path,
            audio_bytes: input.file.bytes,
            audio_seconds: null,
            transcript: null,
            voiceover_mode: "upload",
          },
    )),
  };
}
export { editorVoices as listEditorVoices } from "./voice-catalog.server";

function voiceoverStoryboard(storyboard: Row["storyboard"], seconds: number | null) {
  if (!storyboard?.scenes?.length || seconds == null || !Number.isFinite(seconds) || seconds <= 0)
    return;
  const total = storyboard.scenes.at(-1)!.end;
  if (!Number.isFinite(total) || total <= 0 || (seconds <= total + 0.15 && total <= seconds + 0.15))
    return;

  const scenes: typeof storyboard.scenes = [];
  let start = 0;
  for (const [i, scene] of storyboard.scenes.entries()) {
    const end =
      i === storyboard.scenes.length - 1
        ? seconds
        : Math.round((scene.end / total) * seconds * 100) / 100;
    // Skip the entire edit if centisecond rounding would collapse a scene.
    if (!Number.isFinite(end) || end <= start || end > seconds) return;
    scenes.push({ ...scene, start, end });
    start = end;
  }
  return { ...storyboard, scenes };
}

export async function generateProjectVoiceover(
  userId: string,
  projectId: string,
  script: string,
  voiceId?: string,
  languageCode?: SpokenLanguage,
  voiceSettings?: VoiceSettings,
  languagePrefs?: Pick<AudioPreferences, "conceptLanguage" | "followConcept">,
) {
  const text = languageCode === "my" ? normalizeBurmeseForTts(script) : script.slice(0, 20000);
  if (!text.trim()) return { ok: false as const, code: "invalid_input" };
  const project = await loadProject(userId, projectId);
  if (!project) return { ok: false as const, code: "not_found" };
  const guard = await reserveHarnessAttempt(userId, "vo");
  if (!guard.ok) return guard;
  const settings = await loadVoiceSettings();
  const selected = voiceId?.trim() || settings.defaultVoiceId;
  const unavailable = { ok: false as const, code: "unavailable" };
  if (!settings.enabled || !settings.apiKey || !selected) return unavailable;
  const api = createVibiTts({ apiKey: settings.apiKey });
  const history = await api.createTask({
    voiceId: selected,
    text,
    ...(voiceSettings && { voiceSettings }),
    modelId: settings.modelId,
    ...(languageCode ? { languageCode } : {}),
  });
  if (!history) return unavailable;
  let result = await api.getTask(history);
  for (let n = 0; n < 60 && result.state === "pending"; n++) {
    await new Promise((r) => setTimeout(r, 2000));
    result = await api.getTask(history);
  }
  if (result.state !== "completed")
    return {
      ok: false as const,
      code: result.state === "failed" ? "generation_failed" : "pending_review",
    };
  const bytes = await api.downloadAudio(result.audioUrl);
  const r2 = r2Env();
  if (!bytes || !r2) return unavailable;
  const path = `${userId}/editor/${projectId}/voice-over-${crypto.randomUUID()}.mp3`;
  if (!(await r2Put(r2, path, bytes, "audio/mpeg"))) return unavailable;
  const storyboard = voiceoverStoryboard(project.storyboard, result.seconds);
  const updated = await changeProject(project, {
    audio_path: path,
    audio_bytes: bytes.length,
    audio_seconds: result.seconds,
    ...(storyboard && { storyboard }),
    script_draft: script.slice(0, 20000),
    voiceover_mode: "ai",
    harness_meta: {
      ...project.harness_meta,
      voiceId: selected,
      ...languagePrefs,
      languageCode: languageCode ?? "",
      voiceSettings,
    },
  });
  return updated ? { ok: true as const } : { ok: false as const, code: "conflict" };
}

/** Authenticated callers must pass the session user, never a client-supplied id. */
export async function generateGuardedHarnessPlan(
  userId: string,
  input: Parameters<typeof import("./editor-llm.server").generateHarnessPlan>[0],
) {
  const guard = await reserveHarnessAttempt(userId, "plan");
  if (!guard.ok) return guard;
  const { generateHarnessPlan } = await import("./editor-llm.server");
  return generateHarnessPlan(input);
}
