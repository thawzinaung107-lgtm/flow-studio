// The studio draft lives in this browser only, so guests can write and reuse prompts freely.
import {
  ASPECT_RATIOS,
  TOPAPI_VIDEO_RATIOS,
  TOPAPI_VOICES,
  type AspectRatio,
  type JobKind,
  type VideoRatio,
  type VideoVoice,
} from "./catalog";
import {
  clampOutputs,
  COMPOSITIONS,
  EMPTY_GUIDANCE,
  sanitizeGuidance,
  type Composition,
  type Guidance,
} from "./studio-options";
import { isImageMode, UUID_RE, type ImageMode } from "./video-inputs";

export interface Draft {
  text: string;
  kind: JobKind;
  modelKey: string | null;
  ratio: AspectRatio;
  batch: boolean;
  /** How many results to make from each prompt (1 to 4). */
  outputs: number;
  mode: "standard" | "advanced";
  /** Prompt guidance (Advanced). Added to the prompt as text at submit; the text above is never rewritten. */
  guidance: Guidance;
  /** Framing request for models that can't take a shape setting. Prompt direction only. */
  composition: Composition;
  seconds: number;
  size: "360p" | "720p";
  videoRatio: VideoRatio;
  voice: VideoVoice | "";
  voiceDescription: string;
  keepVoice: boolean;
  imageMode: ImageMode;
  /** Private ids of uploaded images; never files or links. Only valid for `inputOwner`. */
  imageIds: string[];
  inputOwner: string | null;
}

const KEY = "flow-studio.draft.v1";
const SIGN_IN_KEY = "scene-flow.sign-in-draft.v1";
export const EMPTY_DRAFT: Draft = {
  text: "",
  kind: "image",
  modelKey: null,
  ratio: "16:9",
  batch: false,
  outputs: 1,
  mode: "standard",
  guidance: EMPTY_GUIDANCE,
  seconds: 8,
  size: "720p",
  composition: "auto",
  videoRatio: "16:9",
  voice: "",
  voiceDescription: "",
  keepVoice: true,
  imageMode: "text",
  imageIds: [],
  inputOwner: null,
};

const oneOf = <T extends string>(list: readonly T[], v: unknown, fallback: T): T =>
  typeof v === "string" && (list as readonly string[]).includes(v) ? (v as T) : fallback;

/** Anything stored by an older version, or edited by hand, is brought back to values the app offers. */
export function sanitizeDraft(raw: unknown): Draft {
  const r = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const ids = Array.isArray(r["imageIds"])
    ? r["imageIds"].filter((v): v is string => typeof v === "string" && UUID_RE.test(v)).slice(0, 5)
    : [];
  return {
    text: typeof r["text"] === "string" ? r["text"] : "",
    kind: r["kind"] === "video" ? "video" : "image",
    modelKey: typeof r["modelKey"] === "string" ? r["modelKey"] : null,
    ratio: oneOf(ASPECT_RATIOS, r["ratio"], "16:9"),
    batch: r["batch"] === true,
    outputs: clampOutputs(r["outputs"]),
    mode: r["mode"] === "advanced" ? "advanced" : "standard",
    guidance: sanitizeGuidance(r["guidance"]),
    composition: oneOf(COMPOSITIONS, r["composition"], "auto"),
    seconds:
      typeof r["seconds"] === "number" &&
      Number.isInteger(r["seconds"]) &&
      r["seconds"] >= 3 &&
      r["seconds"] <= 15
        ? r["seconds"]
        : 8,
    size: r["size"] === "360p" ? "360p" : "720p",
    videoRatio: oneOf(TOPAPI_VIDEO_RATIOS, r["videoRatio"], "16:9"),
    voice: oneOf(["", ...TOPAPI_VOICES] as const, r["voice"], ""),
    voiceDescription: typeof r["voiceDescription"] === "string" ? r["voiceDescription"] : "",
    keepVoice: r["keepVoice"] !== false,
    imageMode: isImageMode(r["imageMode"]) ? r["imageMode"] : "text",
    imageIds: ids,
    inputOwner: typeof r["inputOwner"] === "string" && ids.length > 0 ? r["inputOwner"] : null,
  };
}

export function readDraft(): Draft {
  try {
    const raw = window.localStorage.getItem(KEY);
    if (!raw) return EMPTY_DRAFT;
    return sanitizeDraft(JSON.parse(raw));
  } catch {
    return EMPTY_DRAFT;
  }
}

export function writeDraft(draft: Draft): void {
  // A newer edit or a prompt sent from another page supersedes a pending sign-in.
  try {
    window.sessionStorage.removeItem(SIGN_IN_KEY);
  } catch {
    /* Storage may be disabled. */
  }
  try {
    window.localStorage.setItem(KEY, JSON.stringify(draft));
  } catch {
    // Storage can be unavailable (private mode); the draft then lasts for this visit only.
  }
}

// Snapshot the actual selected model (including an implicit default) before navigation.
// Keep a tab-local copy in case another tab edits the shared draft during sign-in.
export function saveGuestDraft(draft: Draft, modelKey: string | null): void {
  const snapshot = { ...draft, modelKey, inputOwner: null, imageIds: [] };
  writeDraft(snapshot);
  try {
    window.sessionStorage.setItem(SIGN_IN_KEY, JSON.stringify(snapshot));
  } catch {
    // The regular browser draft is still available.
  }
}

export function restoreStudioDraft(): Draft {
  try {
    const pending = window.sessionStorage.getItem(SIGN_IN_KEY);
    if (pending) {
      window.sessionStorage.removeItem(SIGN_IN_KEY);
      const restored = sanitizeDraft(JSON.parse(pending));
      return { ...restored, inputOwner: null, imageIds: [] };
    }
  } catch {
    // Fall back to the normal draft for malformed or blocked session storage.
  }
  return readDraft();
}

/** Used by saved prompts and examples on other pages to hand a prompt to the studio. */
export function stashPrompt(text: string, kind: JobKind): void {
  writeDraft({ ...readDraft(), text, kind, modelKey: null, batch: false });
}
