// Private image inputs for image-to-video. Files live in the private `video-inputs` bucket;
// jobs only ever store their ids. Links are signed here, on the server, and are never logged.
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { checkInputImage, INPUT_EXT, MAX_INPUT_BYTES } from "../video-inputs";

const BUCKET = "video-inputs";
/** Enough for the owner's browser to show a thumbnail. */
const PREVIEW_SECONDS = 120;
/** Issued right before the one provider request; long enough for the provider to fetch the files. */
export const DISPATCH_LINK_SECONDS = 900;

function field<T>(obj: unknown, key: string): T | undefined {
  return obj && typeof obj === "object"
    ? ((obj as Record<string, unknown>)[key] as T | undefined)
    : undefined;
}

export type UploadResult = { ok: true; id: string } | { ok: false; code: string };

export async function uploadInput(userId: string, file: File): Promise<UploadResult> {
  if (file.size > MAX_INPUT_BYTES) return { ok: false, code: "too_large" };
  const bytes = new Uint8Array(await file.arrayBuffer());
  const checked = checkInputImage(bytes);
  if (!checked.ok) return checked;

  const path = `${userId}/${crypto.randomUUID()}.${INPUT_EXT[checked.mime]}`;
  const up = await supabaseAdmin.storage
    .from(BUCKET)
    .upload(path, bytes, { contentType: checked.mime, upsert: false });
  if (up.error) throw new Error("The image could not be stored");
  const res = await supabaseAdmin.rpc("register_video_input", {
    _user: userId,
    _path: path,
    _mime: checked.mime,
    _bytes: bytes.length,
  });
  const id = field<string>(res.data, "id");
  if (res.error || field<boolean>(res.data, "ok") !== true || !id) {
    await supabaseAdmin.storage.from(BUCKET).remove([path]);
    if (res.error) throw new Error("The image could not be saved");
    return { ok: false, code: field<string>(res.data, "code") ?? "bad_request" };
  }
  return { ok: true, id };
}

async function sign(paths: string[], seconds: number): Promise<Map<string, string> | null> {
  if (paths.length === 0) return new Map();
  const { data, error } = await supabaseAdmin.storage.from(BUCKET).createSignedUrls(paths, seconds);
  if (error || !data) return null;
  const out = new Map<string, string>();
  for (const row of data)
    if (row.path && row.signedUrl && !row.error) out.set(row.path, row.signedUrl);
  return out;
}

/** Thumbnails for the caller's own images. Ids that are gone or belong to someone else are left out. */
export async function inputLinks(
  userId: string,
  ids: string[],
): Promise<{ id: string; url: string }[]> {
  if (ids.length === 0) return [];
  const { data, error } = await supabaseAdmin
    .from("video_inputs")
    .select("id, path")
    .eq("user_id", userId)
    .in("id", ids);
  if (error) throw new Error("Could not load your images");
  const links = await sign(
    data.map((r) => r.path),
    PREVIEW_SECONDS,
  );
  if (!links) throw new Error("Could not load your images");
  return data.flatMap((r) => {
    const url = links.get(r.path);
    return url ? [{ id: r.id, url }] : [];
  });
}

export async function removeInput(
  userId: string,
  id: string,
): Promise<{ ok: true } | { ok: false; code: string }> {
  const res = await supabaseAdmin.rpc("delete_video_input", { _user: userId, _id: id });
  if (res.error) throw new Error("The image could not be removed");
  const path = field<string>(res.data, "path");
  if (field<boolean>(res.data, "ok") !== true || !path)
    return { ok: false, code: field<string>(res.data, "code") ?? "not_found" };
  await supabaseAdmin.storage.from(BUCKET).remove([path]);
  return { ok: true };
}

export type DispatchLinks =
  { ok: true; urls: string[] } | { ok: false; reason: "missing" | "unavailable" };

/**
 * Fresh links for one job's images, in the stored order, only for files owned by the job's owner.
 * "missing" means a file is gone for good; "unavailable" means signing failed and may work later.
 */
export async function dispatchLinks(ownerId: string, ids: string[]): Promise<DispatchLinks> {
  const { data, error } = await supabaseAdmin
    .from("video_inputs")
    .select("id, path")
    .eq("user_id", ownerId)
    .in("id", ids);
  if (error) return { ok: false, reason: "unavailable" };
  const pathById = new Map(data.map((r) => [r.id, r.path]));
  const paths = ids.map((id) => pathById.get(id));
  if (paths.some((p) => p === undefined)) return { ok: false, reason: "missing" };
  const links = await sign(paths as string[], DISPATCH_LINK_SECONDS);
  if (!links) return { ok: false, reason: "unavailable" };
  const urls = (paths as string[]).map((p) => links.get(p));
  if (urls.some((u) => u === undefined)) return { ok: false, reason: "unavailable" };
  return { ok: true, urls: urls as string[] };
}

/** Inline only the caller's own files in the exact requested order. */
export async function inlineInputs(user: string, ids: string[]) {
  if (ids.length > 3 || new Set(ids).size !== ids.length) throw new Error("Invalid inputs");
  const { data, error } = await supabaseAdmin
    .from("video_inputs")
    .select("id,path")
    .eq("user_id", user)
    .in("id", ids);
  if (error || data.length !== ids.length) throw new Error("Missing input");
  const result = [];
  for (const id of ids) {
    const path = data.find((r) => r.id === id)?.path;
    if (!path?.startsWith(user + "/")) throw new Error("Invalid input");
    const blob = await supabaseAdmin.storage.from(BUCKET).download(path);
    if (blob.error || !blob.data || blob.data.size > MAX_INPUT_BYTES)
      throw new Error("Missing input");
    const bytes = Buffer.from(await blob.data.arrayBuffer());
    const check = checkInputImage(bytes);
    if (!check.ok) throw new Error("Invalid input");
    result.push({ mimeType: check.mime, data: bytes.toString("base64") });
  }
  return result;
}

/** Removes images no waiting, running or held job names any more (older than a day). */
export async function purgeAbandonedInputs(limit = 50): Promise<number> {
  const res = await supabaseAdmin.rpc("purge_video_inputs", { _limit: limit });
  if (res.error || !res.data || res.data.length === 0) return 0;
  await supabaseAdmin.storage.from(BUCKET).remove(res.data);
  return res.data.length;
}
