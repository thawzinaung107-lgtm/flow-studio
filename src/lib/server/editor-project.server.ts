import { supabaseAdmin } from "@/integrations/supabase/client.server";
import type { EditorAsset, Storyboard, TranscriptSegment } from "../editor-storyboard";

// This table postdates the generated Supabase types. Keep the boundary here.
export interface SceneRun {
  render?: { revision: string; value: import("../render-progress").RenderProgress };
  slots: (string | null)[];
  runId: string;
  modelKey: string;
  perScene: number;
  free: number;
}

export interface Project {
  id: string;
  user_id: string;
  status: string;
  title: string;
  style: string;
  custom_style: string | null;
  aspect_ratio: string;
  brand_color: string | null;
  audio_path: string | null;
  audio_seconds: number | null;
  audio_bytes: number;
  voiceover_mode: "ai" | "upload" | "off";
  bgm_mode: "ai" | "upload" | "off";
  topic_prompt: string | null;
  bgm_prompt: string | null;
  bgm_path: string | null;
  bgm_volume_db: number;
  harness_stage: "setup" | "storyboard" | "produce" | "export" | "done" | "failed";
  harness_meta: Record<string, unknown>;
  logo_path: string | null;
  reference_paths: string[];
  storyboard: Storyboard | null;
  assets: EditorAsset[];
  script_draft: string | null;
  transcript: { duration: number; segments: TranscriptSegment[] } | null;
  scene_jobs: (string | null)[] | SceneRun | null;
  scene_mode: "image" | "video" | null;
  result_path: string | null;
  error_message: string | null;
  created_at: string;
  updated_at: string;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const db = supabaseAdmin as unknown as { from: (table: "editor_projects") => any };

export async function ownedEditorImages(userId: string, assets: EditorAsset[]) {
  const ids = [
    ...new Set(assets.flatMap((asset) => (asset.imageInputId ? [asset.imageInputId] : []))),
  ];
  if (!ids.length) return [];
  const { data, error } = await supabaseAdmin
    .from("video_inputs")
    .select("id")
    .eq("user_id", userId)
    .in("id", ids);
  if (error) throw new Error("Could not verify reference images");
  const owned = new Set(data.map((row) => row.id));
  return ids.filter((id) => owned.has(id));
}

export async function loadProject(userId: string, projectId: string): Promise<Project | null> {
  const { data, error } = await db
    .from("editor_projects")
    .select("*")
    .eq("id", projectId)
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw new Error("The project could not be loaded");
  return data ?? null;
}

// Each action owns one revision. A second click or stale worker cannot replace it.
export async function changeProject(
  project: Project,
  patch: Partial<Project>,
): Promise<Project | null> {
  const updated = new Date(Math.max(Date.now(), Date.parse(project.updated_at) + 1)).toISOString();
  const { data, error } = await db
    .from("editor_projects")
    .update({ ...patch, updated_at: updated })
    .eq("id", project.id)
    .eq("user_id", project.user_id)
    .eq("status", project.status)
    .eq("updated_at", project.updated_at)
    .select("*")
    .maybeSingle();
  if (error) throw new Error("The project could not be updated");
  return data ?? null;
}

export function projectFile(project: Project, name: "voice-over" | "logo" | "bgm") {
  const path =
    name === "logo" ? project.logo_path : name === "bgm" ? project.bgm_path : project.audio_path;
  const prefix = `${project.user_id}/editor/${project.id}/`;
  // Uploaded assets use legacy names; generated audio has a unique attempt UUID.
  const uuid = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
  const filename =
    name === "logo"
      ? /^logo\.(jpg|png|webp)$/
      : new RegExp(`^${name}(?:-${uuid})?\\.(mp3|wav|m4a|aac|ogg|flac)$`);
  if (!path?.startsWith(prefix) || !filename.test(path.slice(prefix.length)))
    throw new Error("Invalid project file");
  return path;
}

export function projectReferences(project: Project) {
  const prefix = `${project.user_id}/editor/${project.id}/`;
  if (!Array.isArray(project.reference_paths)) return [];
  return project.reference_paths
    .filter(
      (path) =>
        typeof path === "string" &&
        path.startsWith(prefix) &&
        /^reference-[1-8]\.(jpg|png|webp)$/.test(path.slice(prefix.length)),
    )
    .slice(0, 8);
}
