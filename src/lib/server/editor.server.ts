// Audio-Driven Video Editor projects. Media uploads go browser -> R2 directly on
// short-lived presigned PUT links issued here; the server verifies each object
// landed (HEAD) before a project counts as uploaded. Analysis (GPT-6.3 Astra)
// is wired separately and reports not_configured until EDITOR_AI_API_KEY is set.
import { db, projectFile, projectReferences, type Project as Row } from "./editor-project.server";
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
import { presignPut, r2Head } from "./r2.server";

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

  const paths = [projectFile(row, "voice-over"), ...projectReferences(row)];
  if (row.logo_path) paths.push(projectFile(row, "logo"));
  for (const path of paths) {
    const size = await r2Head(r2, path);
    if (
      size === null ||
      size <= 0 ||
      (path === row.audio_path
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
