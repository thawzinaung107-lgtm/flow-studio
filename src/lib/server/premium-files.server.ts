import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { MAX_INPUT_BYTES, UUID_RE } from "../video-inputs";
import { inputLinks, uploadInput } from "./inputs.server";
import { mediaDownloadLink, uploadMedia } from "./media-store.server";
import { downloadMedia, sniffMime } from "./media.server";

const MAX_MOTION_BYTES = 20 * 1024 * 1024;

function motionPath(user: string, id: string) {
  if (!UUID_RE.test(user) || !UUID_RE.test(id)) throw new Error("Invalid motion reference");
  return `${user}/premium-motion/${id}.mp4`;
}

// Other ISO containers (including HEIC and QuickTime) also start with ftyp.
// Check the MP4 brand and bounded top-level movie/data boxes before storing.
function isMp4(bytes: Uint8Array) {
  if (bytes.length < 16 || sniffMime(bytes) !== "video/mp4") return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (at: number) => String.fromCharCode(...bytes.subarray(at, at + 4));
  if (!/^(?:iso[m2-9]|mp4[12]|avc1|M4V |dash|MSNV)$/.test(tag(8))) return false;
  let movie = false;
  let data = false;
  for (let pos = 0; pos < bytes.length;) {
    const remaining = bytes.length - pos;
    if (remaining < 8) return false;
    const size = view.getUint32(pos);
    const header = size === 1 ? 16 : 8;
    if (remaining < header) return false;
    const length = size === 1 ? Number(view.getBigUint64(pos + 8)) : size || remaining;
    if (length < header || length > remaining || (pos === 0 && length < 16)) return false;
    const type = tag(pos + 4);
    if (type === "moov" && length >= header + 8) movie = true;
    if (type === "mdat" && length > header) data = true;
    pos += length;
  }
  return movie && data;
}

export async function uploadMotion(user: string, file: File): Promise<{ id: string }> {
  const id = crypto.randomUUID();
  const path = motionPath(user, id);
  if (file.size > MAX_MOTION_BYTES) throw new Error("Motion videos must be 20 MB or smaller");
  if (file.type && file.type !== "video/mp4") throw new Error("Choose an MP4 video");
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (!isMp4(bytes)) throw new Error("Choose a valid MP4 video");
  if (!(await uploadMedia(path, bytes, "video/mp4")))
    throw new Error("The video could not be stored");
  return { id };
}

export async function motionLink(user: string, id: string): Promise<string> {
  const url = await mediaDownloadLink(user, motionPath(user, id));
  if (!url || new URL(url).protocol !== "https:") throw new Error("Motion video unavailable");
  return url;
}

export async function copyForAnimation(
  user: string,
  jobId: string,
): Promise<{ id: string; url: string }> {
  if (!UUID_RE.test(user) || !UUID_RE.test(jobId)) throw new Error("Image unavailable");
  const { data, error } = await supabaseAdmin
    .from("jobs")
    .select("result_path, result_bytes")
    .eq("user_id", user)
    .eq("id", jobId)
    .eq("kind", "image")
    .eq("status", "succeeded")
    .maybeSingle();
  const path = data?.result_path;
  if (error || !path || !["jpg", "png", "webp"].some((ext) => path === `${user}/${jobId}.${ext}`)) {
    throw new Error("Image unavailable");
  }
  if ((data?.result_bytes ?? 0) > MAX_INPUT_BYTES) throw new Error("Choose an image up to 8 MB");
  const source = await mediaDownloadLink(user, path);
  if (!source) throw new Error("Image unavailable");
  const image = await downloadMedia(source, {
    kind: "image",
    allowedHosts: [new URL(source).hostname],
  });
  if (!image.ok) throw new Error("Image unavailable");
  const input = await uploadInput(
    user,
    new File([image.bytes.slice()], "animation-image", { type: image.mime }),
  );
  if (!input.ok) throw new Error("The image could not be added to your inputs");
  const [preview] = await inputLinks(user, [input.id]);
  if (!preview) throw new Error("Image preview unavailable");
  return preview;
}
