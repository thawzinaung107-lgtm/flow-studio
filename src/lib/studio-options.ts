// What each model can really be asked for, plus prompt guidance and the presets kept on this device.
// Client-safe. Nothing here adds a setting a provider doesn't accept.
import {
  ASPECT_RATIOS,
  TOPAPI_VIDEO_RATIOS,
  TOPAPI_VIDEO_SECONDS,
  type JobKind,
  type Provider,
} from "./catalog";
import { IMAGE_MODES, type ImageMode } from "./video-inputs";

export interface Capability {
  /** native: the provider takes the shape as a setting. hint: it can only be asked for in the prompt. */
  shape: { type: "native"; ratios: readonly string[] } | { type: "hint" };
  length: { type: "fixed"; seconds: number } | { type: "provider" } | { type: "none" };
  durations?: number[];
  referenceLimit?: number;
  extend?: boolean;
  resolution: "provider" | "none" | "select" | "720p";
  audio: "always_on" | "provider" | "none";
  /** Speaker choice (not the same thing as sound on or off). */
  voice: boolean;
  imageModes: readonly ImageMode[];
}

const IMAGE_CAP: Capability = {
  shape: { type: "native", ratios: ASPECT_RATIOS },
  length: { type: "none" },
  resolution: "none",
  audio: "none",
  voice: false,
  imageModes: ["text"],
};
/** TopAPI Omni Flash: 16:9 or 9:16, always 10 seconds, sound always on, resolution chosen by the provider. */
const TOPAPI_VIDEO_CAP: Capability = {
  shape: { type: "native", ratios: TOPAPI_VIDEO_RATIOS },
  length: { type: "fixed", seconds: TOPAPI_VIDEO_SECONDS },
  resolution: "provider",
  audio: "always_on",
  voice: true,
  imageModes: IMAGE_MODES,
};
/** Unknown models retain conservative defaults. */
const FLOW_VIDEO_CAP: Capability = {
  shape: { type: "hint" },
  length: { type: "provider" },
  resolution: "provider",
  audio: "provider",
  voice: false,
  imageModes: ["text"],
};

export function capabilityOf(
  model: { kind: JobKind; provider: Provider; model_key?: string } | undefined,
  mode: ImageMode = "text",
): Capability {
  if (!model || model.kind === "image") return IMAGE_CAP;
  if (model.provider === "muse2api")
    return {
      shape: { type: "native", ratios: ["16:9", "9:16", "1:1"] },
      length: { type: "fixed", seconds: 5 },
      durations: [5],
      resolution: "provider",
      audio: "none",
      voice: false,
      imageModes: ["text"],
    };
  if (model.provider === "topapi") return TOPAPI_VIDEO_CAP;
  const native = { ...FLOW_VIDEO_CAP, shape: TOPAPI_VIDEO_CAP.shape, referenceLimit: 3 };
  if (model.model_key === "video.veo-3.1-lite") {
    return {
      ...native,
      resolution: "720p",
      imageModes: IMAGE_MODES,
      durations: mode === "reference" ? [8] : mode === "text" ? [4, 6, 8] : [4, 6],
    };
  }
  const extend = model.model_key === "video.omni-1.2-flash-extend";
  if (extend || model.model_key === "video.omni-1.2-flash") {
    return {
      ...native,
      extend,
      resolution: "select",
      imageModes: extend ? ["text"] : ["text", "reference"],
      durations: Array.from({ length: extend ? 8 : 13 }, (_, i) => i + 3),
    };
  }
  return FLOW_VIDEO_CAP;
}

// ───────────── Prompt guidance (text added to the prompt; never a provider setting) ─────────────

export const GUIDANCE_OPTIONS = {
  camera: [
    "slow push-in",
    "slow pull-back",
    "orbit around the subject",
    "tracking shot",
    "handheld",
    "crane up",
    "locked-off static shot",
  ],
  angle: ["eye level", "low angle", "high angle", "aerial view", "close-up", "wide shot"],
  style: [
    "cinematic film look",
    "documentary realism",
    "photorealistic",
    "anime",
    "film noir",
    "vintage 16mm",
  ],
  light: [
    "golden hour light",
    "soft overcast light",
    "neon night light",
    "hard midday sun",
    "candlelight",
    "moonlight",
  ],
  motion: ["slow motion", "real-time motion", "time-lapse"],
} as const;
export type GuidanceField = keyof typeof GUIDANCE_OPTIONS;
export const GUIDANCE_LABEL: Record<GuidanceField, string> = {
  camera: "Camera movement",
  angle: "Angle",
  style: "Style",
  light: "Light",
  motion: "Motion",
};
/** Camera movement and motion only make sense for video and are never added to an image prompt. */
export const VIDEO_ONLY_FIELDS: readonly GuidanceField[] = ["camera", "motion"];
export const MAX_AVOID_CHARS = 200;

export interface Guidance {
  camera: string;
  angle: string;
  style: string;
  light: string;
  motion: string;
  avoid: string;
}
export const EMPTY_GUIDANCE: Guidance = {
  camera: "",
  angle: "",
  style: "",
  light: "",
  motion: "",
  avoid: "",
};

export const COMPOSITIONS = ["auto", "landscape", "portrait"] as const;
export type Composition = (typeof COMPOSITIONS)[number];
const COMPOSITION_TEXT: Record<Composition, string> = {
  auto: "",
  landscape: "wide landscape framing",
  portrait: "tall vertical framing",
};

export function sanitizeGuidance(raw: unknown): Guidance {
  const rec = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const pick = (field: GuidanceField) => {
    const v = rec[field];
    return typeof v === "string" && (GUIDANCE_OPTIONS[field] as readonly string[]).includes(v)
      ? v
      : "";
  };
  const avoid = typeof rec["avoid"] === "string" ? cleanAvoid(rec["avoid"]) : "";
  return {
    camera: pick("camera"),
    angle: pick("angle"),
    style: pick("style"),
    light: pick("light"),
    motion: pick("motion"),
    avoid,
  };
}
export function cleanAvoid(text: string): string {
  return Array.from(text.replace(/\s+/g, " ")).slice(0, MAX_AVOID_CHARS).join("");
}
export function guidanceCount(g: Guidance, kind: JobKind): number {
  const fields = (Object.keys(GUIDANCE_OPTIONS) as GuidanceField[]).filter(
    (f) => kind === "video" || !VIDEO_ONLY_FIELDS.includes(f),
  );
  return fields.filter((f) => g[f] !== "").length + (g.avoid.trim() ? 1 : 0);
}

/**
 * The one sentence of direction added after a prompt. `guidance` is null in Standard mode; the
 * framing hint only applies to a model whose shape can't be set natively.
 */
export function directionSuffix(
  guidance: Guidance | null,
  composition: Composition,
  kind: JobKind,
  cap: Capability,
): string {
  const parts: string[] = [];
  if (guidance) {
    for (const field of Object.keys(GUIDANCE_OPTIONS) as GuidanceField[]) {
      if (kind === "image" && VIDEO_ONLY_FIELDS.includes(field)) continue;
      if (guidance[field]) parts.push(guidance[field]);
    }
  }
  if (cap.shape.type === "hint" && COMPOSITION_TEXT[composition])
    parts.push(COMPOSITION_TEXT[composition]);
  const avoid = guidance ? guidance.avoid.trim() : "";
  const direction = parts.length > 0 ? `Direction: ${parts.join(", ")}.` : "";
  const avoiding = avoid ? `Avoid: ${avoid.replace(/[.\s]+$/, "")}.` : "";
  return [direction, avoiding].filter(Boolean).join(" ");
}

/** Adds the direction after the original text, which is never rewritten, and never twice. */
export function composePrompt(original: string, suffix: string): string {
  const base = original.trim();
  if (!base || !suffix || base.endsWith(suffix)) return base;
  return `${base} ${suffix}`;
}

const ENHANCE_TAIL: Record<JobKind, string> = {
  image: "Balanced composition, fine detail, natural light.",
  video: "Natural motion, consistent subject, coherent lighting.",
};
/** A local suggestion built from the direction plus a short quality line. No outside service is asked. */
export function enhancePrompt(original: string, suffix: string, kind: JobKind): string {
  const composed = composePrompt(original, suffix);
  if (!composed) return "";
  const tail = ENHANCE_TAIL[kind];
  return composed.includes(tail) ? composed : `${composed} ${tail}`;
}

// ───────────── Presets kept on this device, one set per account ─────────────

export const MAX_OUTPUTS = 4;
export function clampOutputs(n: unknown): number {
  return typeof n === "number" && Number.isInteger(n) ? Math.min(Math.max(n, 1), MAX_OUTPUTS) : 1;
}

export interface VoicePreset {
  /** Shown as @name. Just a saved label for a voice choice; nothing is cloned. */
  name: string;
  voice: string;
  description: string;
}
export interface SettingsPreset {
  name: string;
  kind: JobKind;
  modelKey: string | null;
  ratio: string;
  videoRatio: string;
  composition: Composition;
  outputs: number;
  mode: "standard" | "advanced";
  guidance: Guidance;
  voice: string;
  voiceDescription: string;
  imageMode: ImageMode;
  seconds?: number;
  size?: "360p" | "720p";
}
export const MAX_PRESETS = 20;

/** @cast names: lower-case letters, digits and underscores. */
export function castName(raw: string): string {
  return raw
    .trim()
    .replace(/^@+/, "")
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 24);
}

export function presetKey(what: "voices" | "settings", userId: string | null): string {
  return `flow-studio.${what}.v1.${userId ?? "guest"}`;
}
export function readPresets<T extends { name: string }>(key: string): T[] {
  try {
    const raw = JSON.parse(window.localStorage.getItem(key) ?? "[]") as unknown;
    if (!Array.isArray(raw)) return [];
    return raw
      .filter(
        (v): v is T =>
          !!v && typeof v === "object" && typeof (v as { name?: unknown }).name === "string",
      )
      .slice(0, MAX_PRESETS);
  } catch {
    return [];
  }
}
export function writePresets<T>(key: string, list: T[]): void {
  try {
    window.localStorage.setItem(key, JSON.stringify(list.slice(0, MAX_PRESETS)));
  } catch {
    // Storage unavailable: the presets last for this visit only.
  }
}
/** Saving under an existing name replaces it. */
export function upsertPreset<T extends { name: string }>(list: T[], item: T): T[] {
  return [item, ...list.filter((p) => p.name !== item.name)].slice(0, MAX_PRESETS);
}
