// TopAPI adapter: the only path for images, and one of the two video providers (Omni Flash).
// Server-only; the key never reaches the browser.
import {
  asRecord,
  asString,
  classifyFailure,
  requestJson,
  type DispatchOutcome,
  type FetchLike,
} from "./http.server";
import { imagePlan } from "../video-inputs";

export const TOPAPI_BASE = "https://topapi.tech";

export interface ImageRequest {
  /** The job's own UUID: the provider sees the same key however often this is called. */
  idempotencyKey: string;
  prompt: string;
  service: string;
  quality: string;
  aspectRatio: string;
}

export type PollOutcome =
  | { state: "pending"; pollAfterMs: number | null }
  | { state: "completed"; imageUrl: string }
  | { state: "failed"; code: string; message: string; retryable: boolean }
  /** The provider answered, but not in a shape we know. A person decides; nothing is guessed. */
  | { state: "unrecognized"; reason: string }
  /** The status check itself failed; checking again is always safe. */
  | { state: "unknown"; reason: string; pollAfterMs: number | null };

export type CatalogCheck = "supported" | "service_missing" | "quality_missing";

const GROK_QUALITIES = ["standard", "medium", "plus", "quality"];

/** Builds exactly the documented request body, or null for a combination we don't offer. */
export function buildImageBody(
  req: Omit<ImageRequest, "idempotencyKey">,
): Record<string, string> | null {
  if (!["1:1", "16:9", "9:16", "4:3"].includes(req.aspectRatio)) return null;
  if (req.service === "chatgpt" && req.quality === "medium") {
    return {
      prompt: req.prompt,
      service: "chatgpt",
      quality: "medium",
      aspectRatio: req.aspectRatio,
    };
  }
  if (req.service === "grok" && GROK_QUALITIES.includes(req.quality)) {
    return {
      prompt: req.prompt,
      service: "grok",
      imageQuality: req.quality,
      aspectRatio: req.aspectRatio,
    };
  }
  return null;
}

/**
 * The model list carries availability.<kind>.services.<service>: true | false. An explicit false
 * means the provider has that service switched off right now, whatever else the list describes.
 */
function switchedOff(catalog: unknown, kind: "image" | "video", service: string): boolean {
  const root = asRecord(catalog);
  const data = asRecord(root?.["data"]) ?? root;
  const services = asRecord(asRecord(asRecord(data?.["availability"])?.[kind])?.["services"]);
  return services?.[service] === false;
}

function names(value: unknown): string[] {
  if (typeof value === "string") return [value.toLowerCase()];
  if (Array.isArray(value)) return value.flatMap(names);
  const rec = asRecord(value);
  if (!rec) return [];
  return ["id", "name", "value", "key"].flatMap((k) =>
    typeof rec[k] === "string" ? [String(rec[k]).toLowerCase()] : [],
  );
}

/**
 * Looks through the model list for an image entry for this service and its quality. The list's
 * exact layout isn't assumed: any object naming the service counts, and its qualities are read
 * from fields whose name contains "qualit". When either can't be found the answer is "missing",
 * so the caller refuses the job instead of guessing.
 */
export function checkImageSupport(
  catalog: unknown,
  service: string,
  quality: string,
): CatalogCheck {
  if (switchedOff(catalog, "image", service)) return "service_missing";
  const matches: Record<string, unknown>[] = [];
  const visit = (node: unknown, depth: number) => {
    if (depth > 6) return;
    if (Array.isArray(node)) {
      for (const item of node) visit(item, depth + 1);
      return;
    }
    const rec = asRecord(node);
    if (!rec) return;
    const ids = ["service", "id", "name", "key", "slug"].flatMap((k) => names(rec[k]));
    const type = ["type", "category", "kind", "modality"].flatMap((k) => names(rec[k]));
    const isImage = type.length === 0 || type.some((t) => t.includes("image"));
    if (ids.includes(service) && isImage) matches.push(rec);
    for (const [key, child] of Object.entries(rec)) {
      // An object keyed by service name, e.g. { image: { grok: {...} } }
      const childRec = asRecord(child);
      if (key.toLowerCase() === service && childRec) matches.push(childRec);
      visit(child, depth + 1);
    }
  };
  visit(catalog, 0);
  if (matches.length === 0) return "service_missing";
  for (const rec of matches) {
    for (const [key, value] of Object.entries(rec)) {
      if (key.toLowerCase().includes("qualit") && names(value).includes(quality))
        return "supported";
    }
  }
  return "quality_missing";
}

// ───────────── Video (Omni Flash, 10 seconds, sound always on) ─────────────

export interface VideoRequest {
  /** The job's own UUID: the provider sees the same key however often this is called. */
  idempotencyKey: string;
  prompt: string;
  service: string;
  modelFamily: string;
  aspectRatio: string;
  /** Exactly what was stored with the job at submit. */
  inputs: unknown;
  /**
   * Fresh server-signed HTTPS links to the job's own private images, in stored order. One per
   * stored image id; empty for a text-only clip.
   */
  images?: string[];
}

export type VideoPollOutcome =
  | { state: "pending"; pollAfterMs: number | null }
  | { state: "completed"; videoUrl: string }
  | { state: "failed"; code: string; message: string; retryable: boolean }
  /** The provider answered, but not in a shape we know. A person decides; nothing is guessed. */
  | { state: "unrecognized"; reason: string }
  /** The status check itself failed; checking again is always safe. */
  | { state: "unknown"; reason: string; pollAfterMs: number | null };

export type VideoCatalogCheck = "supported" | "service_missing" | "family_missing";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function httpsLink(raw: string): boolean {
  try {
    const url = new URL(raw);
    return url.protocol === "https:" && !url.username && !url.password;
  } catch {
    return false;
  }
}

/**
 * Builds exactly the documented video body, or null for anything else. Sound is always on at the
 * provider, so generate_audio is never sent; square and other shapes are refused. Images are sent
 * only in a documented mode with its exact count (1 start frame, 2 in order for start and end,
 * 1 to 5 references) and are left out entirely for text.
 */
export function buildVideoBody(
  req: VideoRequest,
): Record<string, string | number | string[]> | null {
  if (req.service !== "veo" || req.modelFamily !== "omniFlash") return null;
  if (req.aspectRatio !== "16:9" && req.aspectRatio !== "9:16") return null;
  const inputs = asRecord(req.inputs);
  if (!inputs || inputs["duration"] !== 10) return null;
  const plan = imagePlan(inputs);
  const images = req.images ?? [];
  if (!plan || images.length !== plan.ids.length || !images.every(httpsLink)) return null;
  const voice = inputs["voice"];
  const description = inputs["voice_description"];
  if (voice !== undefined && voice !== "aria" && voice !== "helio") return null;
  if (
    description !== undefined &&
    (typeof description !== "string" ||
      description.length === 0 ||
      Array.from(description).length > 600)
  )
    return null;
  return {
    prompt: req.prompt,
    service: "veo",
    modelFamily: "omniFlash",
    duration: 10,
    aspectRatio: req.aspectRatio,
    videoImageMode: plan.mode,
    ...(plan.mode !== "text" ? { images } : {}),
    ...(voice !== undefined ? { voice } : {}),
    ...(description !== undefined ? { voice_description: description } : {}),
  };
}

const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

/**
 * The model list documents video under video.byService.<service>. How a family is written inside
 * that entry isn't documented, so any key or text naming it counts; when it can't be found the
 * answer is "missing" and the caller refuses the job instead of guessing.
 */
export function checkVideoSupport(
  catalog: unknown,
  service: string,
  family: string,
): VideoCatalogCheck {
  if (switchedOff(catalog, "video", service)) return "service_missing";
  const root = asRecord(catalog);
  const data = asRecord(root?.["data"]) ?? root;
  const entry = asRecord(asRecord(data?.["video"])?.["byService"])?.[service];
  if (entry === undefined || entry === null || entry === false) return "service_missing";
  const want = squash(family);
  const found = (node: unknown, depth: number): boolean => {
    if (depth > 6) return false;
    if (typeof node === "string") return squash(node) === want;
    if (Array.isArray(node)) return node.some((n) => found(n, depth + 1));
    const rec = asRecord(node);
    if (!rec) return false;
    return Object.entries(rec).some(
      ([key, value]) =>
        (squash(key) === want && value !== false && value !== null) || found(value, depth + 1),
    );
  };
  return found(entry, 0) ? "supported" : "family_missing";
}

/** How long the provider asked us to wait: poll_after_ms in the body, X-Poll-After-Ms, or Retry-After. */
export function pollDelayMs(headers: Headers, body: unknown, nowMs: number): number | null {
  const root = asRecord(body);
  const data = asRecord(root?.["data"]) ?? root;
  const candidates: number[] = [];
  const job = asRecord(data?.["job"]);
  for (const v of [job?.["poll_after_ms"], data?.["poll_after_ms"], root?.["poll_after_ms"]])
    if (typeof v === "number") candidates.push(v);
  const header = headers.get("x-poll-after-ms");
  if (header && /^\d+$/.test(header.trim())) candidates.push(Number(header.trim()));
  const retry = headers.get("retry-after")?.trim();
  if (retry) {
    if (/^\d+$/.test(retry)) candidates.push(Number(retry) * 1000);
    else if (!Number.isNaN(Date.parse(retry))) candidates.push(Date.parse(retry) - nowMs);
  }
  const valid = candidates.filter((n) => Number.isFinite(n) && n > 0);
  return valid.length > 0 ? Math.max(...valid) : null;
}

// ───────────── Job status (images and video share GET /public/v1/jobs/{id}) ─────────────

const PENDING_WORDS = [
  "queued",
  "pending",
  "submitted",
  "accepted",
  "waiting",
  "processing",
  "running",
  "in_progress",
  "generating",
  "started",
];
const SUCCESS_WORDS = ["completed", "succeeded", "success", "done", "finished"];
const FAILED_WORDS = ["failed", "error", "errored", "canceled", "cancelled"];

export type JobStatus =
  | { state: "pending" }
  | { state: "completed"; url: string }
  | { state: "failed"; code: string; message: string; retryable: boolean }
  | { state: "unrecognized"; reason: string };

/** The first usable link under any of these names: a string, or the first string in a list. */
function firstLink(scopes: (Record<string, unknown> | null)[], fields: string[]): string | null {
  for (const scope of scopes) {
    if (!scope) continue;
    for (const field of fields) {
      const value = scope[field];
      const link =
        asString(value) ??
        (Array.isArray(value)
          ? asString(value.find((v) => typeof v === "string" && v.length > 0))
          : null);
      if (link) return link;
    }
  }
  return null;
}

const LINK_FIELDS = {
  image: ["imageUrl", "image_url", "imageUrls", "image_urls"],
  video: ["videoUrl", "video_url", "videoUrls", "video_urls"],
};

/**
 * Reads one job answer. Seen on real jobs: an image ends "completed" with result.imageUrl and a
 * video ends "succeeded" with result.video_url (and a video_urls list). Both words, both
 * spellings, and the answer sitting under data or job are accepted. Finished without a link of
 * the right kind, or a status we don't know, is "unrecognized": held for a person, never treated
 * as still running, failed or refundable.
 */
export function readJobStatus(body: unknown, kind: "image" | "video"): JobStatus {
  const root = asRecord(body);
  const inner = asRecord(root?.["data"]);
  const holder =
    [root, inner, asRecord(root?.["job"]), asRecord(inner?.["job"])].find(
      (r) => typeof r?.["status"] === "string" && r["status"].length > 0,
    ) ?? null;
  if (!holder) return { state: "unrecognized", reason: "answer without a status" };
  const status = String(holder["status"])
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");
  const result = asRecord(holder["result"]) ?? asRecord(holder["output"]);
  if (PENDING_WORDS.includes(status)) return { state: "pending" };
  if (SUCCESS_WORDS.includes(status)) {
    const url = firstLink([result, holder], LINK_FIELDS[kind]);
    return url
      ? { state: "completed", url }
      : {
          state: "unrecognized",
          reason: `finished without ${kind === "image" ? "an image" : "a video"} link we recognise`,
        };
  }
  if (FAILED_WORDS.includes(status)) {
    const error = asRecord(result?.["error"]) ?? asRecord(holder["error"]);
    const fallback =
      kind === "image"
        ? "The provider could not make this image"
        : "The provider could not make this video";
    return {
      state: "failed",
      code:
        asString(result?.["code"]) ??
        asString(error?.["code"]) ??
        asString(holder["code"]) ??
        "provider_failed",
      message: (
        asString(result?.["error"]) ??
        asString(error?.["message"]) ??
        asString(holder["error"]) ??
        asString(result?.["message"]) ??
        fallback
      ).slice(0, 300),
      retryable:
        result?.["retryable"] === true ||
        error?.["retryable"] === true ||
        holder["retryable"] === true,
    };
  }
  return { state: "unrecognized", reason: `unknown status "${status.slice(0, 40)}"` };
}

/** The id a provider gave the work it accepted, wherever the answer carries it. */
function acceptedJobId(body: unknown): string | null {
  const root = asRecord(body);
  const data = asRecord(root?.["data"]) ?? root;
  const job = asRecord(data?.["job"]);
  return (
    asString(data?.["job_id"]) ??
    asString(data?.["jobId"]) ??
    asString(job?.["job_id"]) ??
    asString(job?.["id"])
  );
}

export interface TopApi {
  listModels(): Promise<{ ok: true; catalog: unknown } | { ok: false; message: string }>;
  generate(
    req: ImageRequest,
  ): Promise<DispatchOutcome<{ jobId: string; pollAfterMs: number | null }>>;
  getJob(jobId: string): Promise<PollOutcome>;
  generateVideo(
    req: VideoRequest,
  ): Promise<DispatchOutcome<{ jobId: string; pollAfterMs: number | null }>>;
  getVideoJob(jobId: string): Promise<VideoPollOutcome>;
  checkMusicSupport(catalog: unknown): boolean;
  generateMusic(req: {
    idempotencyKey: string;
    prompt: string;
    title?: string;
    instrumental?: boolean;
  }): Promise<DispatchOutcome<{ jobId: string; pollAfterMs: number | null }>>;
  getMusicJob(
    jobId: string,
  ): Promise<
    | { state: "pending"; pollAfterMs: number | null }
    | { state: "completed"; audioUrl: string }
    | { state: "failed"; code: string; message: string; retryable: boolean }
    | { state: "unrecognized"; reason: string }
    | { state: "unknown"; reason: string; pollAfterMs: number | null }
  >;
}

export function createTopApi(opts: {
  apiKey: string;
  fetchImpl?: FetchLike;
  timeoutMs?: number;
}): TopApi {
  const fetchImpl: FetchLike = opts.fetchImpl ?? ((input, init) => fetch(input, init));
  const timeoutMs = opts.timeoutMs ?? 30_000;
  const headers = { Authorization: `Bearer ${opts.apiKey}`, Accept: "application/json" };

  return {
    checkMusicSupport(catalog) {
      const root = asRecord(catalog);
      const data = asRecord(root?.["data"]) ?? root;
      return asRecord(data?.["availability"])?.["music"] === true;
    },
    async generateMusic(req) {
      if (!UUID.test(req.idempotencyKey) || !req.prompt.trim())
        return {
          kind: "rejected",
          code: "unsupported_request",
          message: "Unsupported music request",
        };
      const instrumental = req.instrumental ?? true;
      const body = {
        prompt: req.prompt.slice(0, 3000),
        ...(req.title ? { title: req.title.slice(0, 80) } : {}),
        instrumental,
        makeInstrumental: instrumental,
      };
      const out = await requestJson(
        fetchImpl,
        `${TOPAPI_BASE}/public/v1/music/generate`,
        {
          method: "POST",
          headers: {
            ...headers,
            "Content-Type": "application/json",
            "Idempotency-Key": req.idempotencyKey,
          },
          body: JSON.stringify(body),
        },
        timeoutMs,
      );
      if (out.type === "response" && out.status === 409)
        return {
          kind: "uncertain",
          reason: "provider says a request with this key is already in progress",
        };
      const failure = classifyFailure(out);
      if (failure) return failure;
      if (out.type !== "response") return { kind: "uncertain", reason: "no answer" };
      const jobId = acceptedJobId(out.body);
      if (!jobId)
        return { kind: "uncertain", reason: "provider accepted the request without a job id" };
      return {
        kind: "accepted",
        value: { jobId, pollAfterMs: pollDelayMs(out.headers, out.body, Date.now()) },
      };
    },
    async getMusicJob(jobId) {
      const out = await requestJson(
        fetchImpl,
        `${TOPAPI_BASE}/public/v1/jobs/${encodeURIComponent(jobId)}`,
        { method: "GET", headers },
        timeoutMs,
      );
      if (out.type !== "response") return { state: "unknown", reason: out.type, pollAfterMs: null };
      const wait = pollDelayMs(out.headers, out.body, Date.now());
      if (out.status < 200 || out.status >= 300)
        return { state: "unknown", reason: `HTTP ${out.status}`, pollAfterMs: wait };
      const root = asRecord(out.body);
      const data = asRecord(root?.["data"]) ?? root;
      const status = String(
        data?.["status"] ?? asRecord(data?.["job"])?.["status"] ?? "",
      ).toLowerCase();
      if (PENDING_WORDS.includes(status)) return { state: "pending", pollAfterMs: wait };
      if (FAILED_WORDS.includes(status))
        return {
          state: "failed",
          code: "provider_failed",
          message: "Music generation failed",
          retryable: false,
        };
      const tracks = Array.isArray(data?.["tracks"]) ? data["tracks"] : [];
      const urls = data?.["audio_urls"];
      const candidates = [
        ...(Array.isArray(urls) ? urls : []),
        data?.["audio_url"],
        data?.["audioUrl"],
        asRecord(tracks[0])?.["audio_url"],
        asRecord(tracks[0])?.["url"],
      ];
      const audioUrl = candidates.find((x): x is string => typeof x === "string" && httpsLink(x));
      return audioUrl
        ? { state: "completed", audioUrl }
        : { state: "unrecognized", reason: "missing audio URL" };
    },
    async listModels() {
      const out = await requestJson(
        fetchImpl,
        `${TOPAPI_BASE}/public/v1/models`,
        { method: "GET", headers },
        timeoutMs,
      );
      if (out.type !== "response") return { ok: false, message: "model list unreachable" };
      if (out.status < 200 || out.status >= 300)
        return { ok: false, message: `model list HTTP ${out.status}` };
      return { ok: true, catalog: out.body };
    },

    async generate(req) {
      const body = buildImageBody(req);
      if (!body || !UUID.test(req.idempotencyKey))
        return {
          kind: "rejected",
          code: "unsupported_request",
          message: "Unsupported service or quality",
        };
      const out = await requestJson(
        fetchImpl,
        `${TOPAPI_BASE}/public/v1/image/generate`,
        {
          method: "POST",
          headers: {
            ...headers,
            "Content-Type": "application/json",
            "Idempotency-Key": req.idempotencyKey,
          },
          body: JSON.stringify(body),
        },
        timeoutMs,
      );
      // 409: a request with this key is already in progress. Work may exist, so nothing is refunded or resent.
      if (out.type === "response" && out.status === 409) {
        return {
          kind: "uncertain",
          reason: "provider says a request with this key is already in progress",
        };
      }
      const failure = classifyFailure(out);
      if (failure) return failure;
      if (out.type !== "response") return { kind: "uncertain", reason: "no answer" };
      const jobId = acceptedJobId(out.body);
      // Accepted without an id we can track: work may be running, so it is not safe to resend.
      if (!jobId)
        return { kind: "uncertain", reason: "provider accepted the request without a job id" };
      return {
        kind: "accepted",
        value: { jobId, pollAfterMs: pollDelayMs(out.headers, out.body, Date.now()) },
      };
    },

    async getJob(jobId) {
      const out = await requestJson(
        fetchImpl,
        `${TOPAPI_BASE}/public/v1/jobs/${encodeURIComponent(jobId)}`,
        { method: "GET", headers },
        timeoutMs,
      );
      if (out.type !== "response") return { state: "unknown", reason: out.type, pollAfterMs: null };
      const wait = pollDelayMs(out.headers, out.body, Date.now());
      if (out.status < 200 || out.status >= 300)
        return { state: "unknown", reason: `HTTP ${out.status}`, pollAfterMs: wait };
      const read = readJobStatus(out.body, "image");
      if (read.state === "pending") return { state: "pending", pollAfterMs: wait };
      if (read.state === "completed") return { state: "completed", imageUrl: read.url };
      return read;
    },

    async generateVideo(req) {
      const body = buildVideoBody(req);
      if (!body || !UUID.test(req.idempotencyKey)) {
        return {
          kind: "rejected",
          code: "unsupported_request",
          message: "Unsupported video settings",
        };
      }
      const out = await requestJson(
        fetchImpl,
        `${TOPAPI_BASE}/public/v1/video/generate`,
        {
          method: "POST",
          headers: {
            ...headers,
            "Content-Type": "application/json",
            "Idempotency-Key": req.idempotencyKey,
          },
          body: JSON.stringify(body),
        },
        timeoutMs,
      );
      // 409: a request with this key is already in progress. Work may exist, so nothing is refunded or resent.
      if (out.type === "response" && out.status === 409) {
        return {
          kind: "uncertain",
          reason: "provider says a request with this key is already in progress",
        };
      }
      const failure = classifyFailure(out);
      if (failure) return failure;
      if (out.type !== "response") return { kind: "uncertain", reason: "no answer" };
      const jobId = acceptedJobId(out.body);
      if (!jobId)
        return { kind: "uncertain", reason: "provider accepted the request without a job id" };
      return {
        kind: "accepted",
        value: { jobId, pollAfterMs: pollDelayMs(out.headers, out.body, Date.now()) },
      };
    },

    async getVideoJob(jobId) {
      const out = await requestJson(
        fetchImpl,
        `${TOPAPI_BASE}/public/v1/jobs/${encodeURIComponent(jobId)}`,
        { method: "GET", headers },
        timeoutMs,
      );
      if (out.type !== "response") return { state: "unknown", reason: out.type, pollAfterMs: null };
      const wait = pollDelayMs(out.headers, out.body, Date.now());
      if (out.status < 200 || out.status >= 300)
        return { state: "unknown", reason: `HTTP ${out.status}`, pollAfterMs: wait };
      const read = readJobStatus(out.body, "video");
      if (read.state === "pending") return { state: "pending", pollAfterMs: wait };
      if (read.state === "completed") return { state: "completed", videoUrl: read.url };
      return read;
    },
  };
}
