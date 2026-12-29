// Image inputs for TopAPI image-to-video. Client-safe: shared by the composer, the server and tests.
import { sniffImageType, type ProofMime } from "./payments";

/** The four documented values of videoImageMode. Nothing else is ever offered or sent. */
export const IMAGE_MODES = ["text", "startFrame", "startAndEnd", "reference"] as const;
export type ImageMode = (typeof IMAGE_MODES)[number];

export const IMAGE_MODE_LIMITS: Record<ImageMode, { min: number; max: number }> = {
  text: { min: 0, max: 0 },
  startFrame: { min: 1, max: 1 },
  startAndEnd: { min: 2, max: 2 },
  reference: { min: 1, max: 5 },
};

export const IMAGE_MODE_LABEL: Record<ImageMode, string> = {
  text: "Text only",
  startFrame: "Start frame",
  startAndEnd: "Start + end frame",
  reference: "Reference images",
};
export const IMAGE_MODE_HINT: Record<ImageMode, string> = {
  text: "No images are sent.",
  startFrame: "Exactly 1 image: the clip opens on it.",
  startAndEnd: "Exactly 2 images, in order: first frame, then last frame.",
  reference: "1 to 5 images to guide the look.",
};

export const MAX_INPUT_BYTES = 8 * 1024 * 1024;
export const INPUT_ACCEPT = "image/jpeg,image/png,image/webp";
export const INPUT_EXT: Record<ProofMime, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};
export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function isImageMode(value: unknown): value is ImageMode {
  return typeof value === "string" && (IMAGE_MODES as readonly string[]).includes(value);
}

/** Exact counts: 0 for text, 1 for a start frame, 2 for start and end, 1 to 5 references. */
export function imageCountOk(mode: ImageMode, count: number): boolean {
  const { min, max } = IMAGE_MODE_LIMITS[mode];
  return Number.isInteger(count) && count >= min && count <= max;
}

export type InputCheck =
  { ok: true; mime: ProofMime } | { ok: false; code: "bad_type" | "too_large" };

/** The type is decided from the file's first bytes, never from its name or declared type. */
export function checkInputImage(bytes: Uint8Array): InputCheck {
  if (bytes.length > MAX_INPUT_BYTES) return { ok: false, code: "too_large" };
  const mime = bytes.length > 0 ? sniffImageType(bytes) : null;
  return mime ? { ok: true, mime } : { ok: false, code: "bad_type" };
}

/** What a stored job says about its images: a mode and private ids, or null when the shape is wrong. */
export function imagePlan(inputs: unknown): { mode: ImageMode; ids: string[] } | null {
  if (!inputs || typeof inputs !== "object") return null;
  const rec = inputs as Record<string, unknown>;
  const mode = rec["video_image_mode"];
  if (!isImageMode(mode)) return null;
  const raw = rec["images"];
  if (mode === "text") return raw === undefined ? { mode, ids: [] } : null;
  if (
    !Array.isArray(raw) ||
    !raw.every((v): v is string => typeof v === "string" && UUID_RE.test(v))
  )
    return null;
  if (!imageCountOk(mode, raw.length) || new Set(raw).size !== raw.length) return null;
  return { mode, ids: raw };
}

const INPUT_MESSAGES: Record<string, string> = {
  bad_type: "That file isn't a JPEG, PNG or WebP image.",
  too_large: "Each image has to be 8 MB or smaller.",
  too_many_inputs:
    "You've uploaded the most images allowed for one day. Remove some or try again tomorrow.",
  in_use: "That image is used by a job in progress, so it's kept for now.",
  not_found: "That image is no longer available.",
};
export function inputMessage(code: string): string {
  return INPUT_MESSAGES[code] ?? "The image couldn't be added. Nothing was changed.";
}
