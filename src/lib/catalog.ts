// Shared, browser-safe catalog helpers. Prices shown anywhere in the UI come from the
// database; the server recalculates every quote, so nothing here is trusted for charging.

export const ASPECT_RATIOS = ["1:1", "16:9", "9:16", "4:3"] as const;
export type AspectRatio = (typeof ASPECT_RATIOS)[number];
export type JobKind = "image" | "video";

/** Video models the app may ever request. A sandbox must also list one in its own catalog. */
export const VIDEO_MODEL_ALLOWLIST = [
  "veo-3.1-lite",
  "veo-3.1-fast",
  "veo-3.1-quality",
  "omni-1.2-flash",
  "omni-1.2-flash-extend",
] as const;

export const MAX_PROMPT_CHARS = 4000;

export type Provider = "topapi" | "flow2api" | "muse2api";
export function customerText(text: string) {
  return text
    .replace(/m2a_[a-z0-9_-]*/gi, "[redacted]")
    .replace(/sbx\.sandboxes-cloud\.docker\.com/gi, "service")
    .replace(/\b(?:topapi|flow2api|jcsdo|muse2api|tpi|fpi|jpi)\b/gi, "service");
}

// Stored labels may contain historical routing prefixes or suffixes.
export function customerModelLabel(label: string, _provider?: Provider) {
  return customerText(
    label
      .replace(/^(?:topapi|flow2api|jcsdo|muse2api|tpi|fpi|jpi)\s*·\s*/i, "")
      .replace(/\s*·\s*(?:topapi|flow2api|jcsdo|muse2api|tpi|fpi|jpi)$/i, ""),
  );
}

export function customerLedgerNote(note: string) {
  const split = note.indexOf(" for ");
  if (split < 0) return customerText(note);
  return customerText(note.slice(0, split + 5)) + customerModelLabel(note.slice(split + 5));
}

/** TopAPI video (Omni Flash): the only choices the provider documents. Length and sound are fixed. */
export const TOPAPI_VIDEO_RATIOS = ["16:9", "9:16"] as const;
export type VideoRatio = (typeof TOPAPI_VIDEO_RATIOS)[number];
export const TOPAPI_VOICES = ["aria", "helio"] as const;
export type VideoVoice = (typeof TOPAPI_VOICES)[number];
export const TOPAPI_VIDEO_SECONDS = 10;
export const MAX_VOICE_DESCRIPTION = 600;

/** Whether each generation path can run right now. The two video providers never stand in for each other. */
export interface Readiness {
  image: boolean;
  editorImage?: boolean;
  editorVideo?: boolean;
  flowVideo: boolean;
  flowImages?: string[];
  topapiVideo: boolean;
}
export interface Switches {
  commercial: boolean;
  image: boolean;
  video: boolean;
  topapiVideo: boolean;
}
export interface Connections {
  /** The TopAPI key is set on the server (used for images and TopAPI video). */
  topapiKey: boolean;
  /** Editor-only connection; never implies another provider is ready. */
  museReady?: boolean;
  /** At least one active, recently healthy Flow2API sandbox. */
  flowSandbox: boolean;
  flowModels?: string[];
}

type Routed = { model_key?: string; kind: JobKind; provider: Provider };

/** Is the provider behind this exact model connected? A missing one is never replaced by another. */
export function providerConnected(model: Routed, conn: Connections): boolean {
  if (model.provider === "muse2api") return conn.museReady === true;
  return model.provider === "flow2api"
    ? conn.flowSandbox &&
        (model.model_key && conn.flowModels
          ? conn.flowModels.includes(model.model_key.replace(/^(image\.fpi|video)\./, ""))
          : model.kind === "video")
    : conn.topapiKey;
}

export function readiness(sw: Switches, conn: Connections): Readiness {
  return {
    image: sw.commercial && sw.image && conn.topapiKey,
    ...(conn.flowModels
      ? {
          flowImages:
            sw.commercial && sw.image && conn.flowSandbox
              ? conn.flowModels.map((id) => "image.fpi." + id)
              : [],
        }
      : {}),
    flowVideo: sw.commercial && sw.video && conn.flowSandbox,
    topapiVideo: sw.commercial && sw.video && sw.topapiVideo && conn.topapiKey,
  };
}

export function modelReady(model: Routed, ready: Readiness): boolean {
  if (model.provider === "muse2api")
    return (model.kind === "image" ? ready.editorImage : ready.editorVideo) === true;
  if (model.kind === "image")
    return model.provider === "topapi"
      ? ready.image
      : !!ready.flowImages?.includes(model.model_key ?? "");
  return model.provider === "topapi" ? ready.topapiVideo : ready.flowVideo;
}

export function isTopapiVideo(model: Routed | undefined): boolean {
  return model?.kind === "video" && model.provider === "topapi";
}

export type VideoRates = { low: number; high: number; lowExtra: number; highExtra: number };
export const DEFAULT_VIDEO_RATES: VideoRates = { low: 1, high: 3, lowExtra: 2, highExtra: 6 };

export interface ModelOption {
  video_rates?: VideoRates | null;
  model_key: string;
  kind: JobKind;
  provider: Provider;
  label: string;
  blurb: string;
  credits: number;
}

export function isPerSecondVideoModel(
  model: Pick<ModelOption, "model_key"> | null | undefined,
): boolean {
  return (
    model?.model_key === "video.omni-1.2-flash" ||
    model?.model_key === "video.omni-1.2-flash-extend"
  );
}

export function unitCost(
  model: Pick<ModelOption, "model_key" | "credits" | "video_rates"> | null | undefined,
  options?: { seconds?: number; resolution?: string },
): number {
  if (!model) return 0;
  if (!isPerSecondVideoModel(model)) return model.credits;
  const seconds = options?.seconds ?? 8;
  const resolution = options?.resolution ?? "720p";
  const rates = model.video_rates ?? DEFAULT_VIDEO_RATES;
  const rate = resolution === "360p" ? rates.low : rates.high;
  const extraRate = resolution === "360p" ? rates.lowExtra : rates.highExtra;
  return Math.min(seconds, 10) * rate + Math.max(seconds - 10, 0) * extraRate;
}

export function modelRateLabel(
  model: Pick<ModelOption, "model_key" | "credits" | "video_rates">,
): string {
  if (!isPerSecondVideoModel(model)) return creditLabel(model.credits);
  const { low, high } = model.video_rates ?? DEFAULT_VIDEO_RATES;
  return low === high ? `${low} cr/s` : `${Math.min(low, high)}–${Math.max(low, high)} cr/s`;
}

export function modelPricingLabel(
  model: Pick<ModelOption, "model_key" | "credits" | "video_rates">,
) {
  if (!isPerSecondVideoModel(model)) return modelRateLabel(model);
  const { low, high, lowExtra, highExtra } = model.video_rates ?? DEFAULT_VIDEO_RATES;
  const base = `360p: ${low} · 720p: ${high} cr/s`;
  return model.model_key.endsWith("-extend")
    ? base
    : `${base} · After 10s: ${lowExtra} / ${highExtra} cr/s`;
}

export interface QuoteLine {
  prompt: string;
  credits: number;
}
export interface Quote {
  lines: QuoteLine[];
  total: number;
}

/** One prompt per non-empty line. Counts characters, not bytes, so Burmese text is fine. */
export function splitBatchPrompts(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

export function promptLength(text: string): number {
  return Array.from(text.trim()).length;
}

/** Whole-credit estimate for display. The server charges from its own price table. */
export function quote(model: ModelOption | undefined, prompts: string[]): Quote {
  if (!model) return { lines: [], total: 0 };
  const lines = prompts.map((prompt) => ({ prompt, credits: unitCost(model) }));
  return { lines, total: lines.reduce((sum, line) => sum + line.credits, 0) };
}

// The pack can go live independently of the starter allowance.
export const STARTER_PACK = "scene-1000";
export const STARTER = { video: 2, image: 3 } as const;
export type Allowance = Record<JobKind, number>;

/** No wallet means no submissions yet. Existing pre-rollout wallets have no allowance fields. */
export function walletAllowance(wallet: unknown): Allowance | null {
  if (!wallet || typeof wallet !== "object") return null;
  const { free_images, free_videos } = wallet as Record<string, unknown>;
  if (typeof free_images !== "number" || typeof free_videos !== "number")
    return { image: 0, video: 0 };
  return { image: free_images, video: free_videos };
}

export function outputCost(
  model: ModelOption | undefined,
  jobs: number,
  remaining?: Allowance | null,
  options?: { seconds?: number; resolution?: string },
) {
  const free = model ? Math.min(jobs, remaining?.[model.kind] ?? 0) : 0;
  const paid = jobs - free;
  const unit = unitCost(model, options);
  return { free, paid, unit, total: paid * unit };
}

export function creditLabel(n: number) {
  return n.toLocaleString() + (n === 1 ? " credit" : " credits");
}

const SUBMIT_MESSAGES: Record<string, string> = {
  generation_disabled: "Temporarily unavailable.",
  provider_unconfigured: "This model is temporarily unavailable.",
  quote_changed: "Your free allowance or price changed. Review the updated cost before submitting.",
  insufficient_credits: "You don't have enough credits for this.",
  concurrency_limit:
    "You already have the maximum number of jobs in progress. Wait for one to finish.",
  rate_limit: "You're submitting too quickly. Try again in a minute.",
  suspended:
    "Your account is suspended. You can still view your Library and Credits history, but new jobs are blocked.",
  batch_size: "That's more jobs than one submission can hold. Use fewer prompts or outputs.",
  unknown_model: "That model is no longer available.",
  bad_prompt: "Each prompt needs between 1 and 4000 characters.",
  bad_aspect_ratio: "Pick one of the listed shapes for this model.",
  bad_voice: "Pick a listed voice and keep its description under 600 characters.",
  bad_source: "Choose a compatible completed clip with the same shape.",
  bad_controls: "Check the duration, resolution and input mode for this model.",
  bad_images: "The attached images don't fit this mode or are no longer available. Add them again.",
  bad_request: "That request wasn't valid.",
};
export function submitErrorMessage(code: string): string {
  return SUBMIT_MESSAGES[code] ?? "The job couldn't be submitted. Please try again.";
}

export const JOB_STATUS_LABEL: Record<string, string> = {
  queued: "Loading",
  dispatching: "Loading",
  running: "Loading",
  needs_review: "Loading",
  succeeded: "Done",
  failed: "Refunded",
  canceled: "Canceled",
  cancelled: "Canceled",
};
