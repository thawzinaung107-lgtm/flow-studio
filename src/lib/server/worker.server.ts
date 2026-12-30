// The job worker. It never runs in a browser request path a user controls: it is driven by the
// internal tick endpoint (scheduler) or an admin action. All state lives in the database, so a
// crashed tick loses nothing and a job is sent to a provider at most once.
import { MODELS } from "../premium-models";
import { processPremium, type PremiumClient } from "./premium-worker.server";
import type { FlowClient, FlowPicture, FlowOptions } from "./flow2api.server";
import { JPI_MODEL, JPI_QUALITY, type JcsdoImageClient } from "./jcsdo.server";
import type { TopApi } from "./topapi.server";
import { checkImageSupport, checkVideoSupport } from "./topapi.server";
import { imagePlan } from "../video-inputs";

export interface JobRow {
  id: string;
  user_id: string;
  kind: string;
  /** Fixed at submit. The worker routes on this and never moves a job to another provider. */
  provider: string;
  provider_inputs: unknown;
  provider_service: string | null;
  provider_quality: string | null;
  provider_model: string | null;
  prompt: string;
  aspect_ratio: string | null;
  status: string;
  dispatch_state: string;
  provider_job_id: string | null;
  attempts: number;
  poll_count: number;
  created_at: string;
  dispatched_at: string | null;
}

export interface WorkerSettings {
  image_generation_enabled: boolean;
  video_generation_enabled: boolean;
  /** Separate opt-in for TopAPI video, on top of the shared video switch. */
  topapi_video_enabled: boolean;
  commercial_terms_verified: boolean;
}

export interface SandboxLease {
  sandboxId: string;
  alias: string;
  envKey: string;
}

export type SaveResult =
  | { ok: true; path: string; mime: string; bytes: number }
  | { ok: false; code: string; message: string; transient: boolean };

export interface WorkerStore {
  recoverStale(): Promise<number>;
  claim(workerId: string, limit: number, leaseSeconds: number): Promise<JobRow[]>;
  /**
   * The same atomic claim, limited to one person's own due TopAPI jobs. Used when that person's
   * open, signed-in app moves their work forward; it can never hand out anyone else's job.
   */
  claimOwn(
    userId: string,
    workerId: string,
    limit: number,
    leaseSeconds: number,
  ): Promise<JobRow[]>;
  getSettings(): Promise<WorkerSettings>;
  /** Compare-and-set queued → dispatching. True for exactly one caller, once, per job. */
  markDispatching(jobId: string, workerId: string, sandboxId: string | null): Promise<boolean>;
  markRunning(jobId: string, providerJobId: string, nextRunAt: Date): Promise<void>;
  /** Put the job back for a later look. Never used after a dispatch whose outcome is unknown. */
  reschedule(
    jobId: string,
    nextRunAt: Date,
    patch: { attempts?: number; poll_count?: number; note?: string },
  ): Promise<void>;
  holdForReview(jobId: string, code: string, message: string, uncertain: boolean): Promise<void>;
  finalize(
    jobId: string,
    outcome: "succeeded" | "failed",
    detail: { code?: string; message?: string; path?: string; mime?: string; bytes?: number },
  ): Promise<void>;
  acquireSandbox(jobId: string, model: string, leaseSeconds: number): Promise<SandboxLease | null>;
  /** dispatched=false removes the lease entirely (nothing was sent); true closes it. */
  releaseSandbox(jobId: string, dispatched: boolean): Promise<void>;
  reportSandbox(sandboxId: string, ok: boolean, error: string | null): Promise<void>;
}

export interface MediaSink {
  /** Already downloaded and validated provider bytes; the sink rechecks magic bytes before R2. */
  saveBytes?(job: JobRow, bytes: Uint8Array): Promise<SaveResult>;
  saveFromUrl(job: JobRow, url: string, extraHosts: string[]): Promise<SaveResult>;
  saveInline(job: JobRow, base64: string): Promise<SaveResult>;
}

/**
 * Turns a job's stored image ids into fresh private links, only for files its owner uploaded.
 * "missing": a file is gone for good. "unavailable": signing failed and may work on a later pass.
 */
export interface InputSigner {
  inlineFor?(job: JobRow, ids: string[]): Promise<FlowPicture[]>;
  linksFor(
    job: JobRow,
    ids: string[],
  ): Promise<{ ok: true; urls: string[] } | { ok: false; reason: "missing" | "unavailable" }>;
}

/** Muse methods are injected so lifecycle tests never call a live provider. */
export interface MuseClient {
  generateImage: typeof import("./muse2api.server").generateMuseImage;
  createVideo: typeof import("./muse2api.server").createMuseVideo;
  pollVideo: typeof import("./muse2api.server").pollMuseVideo;
}

export interface WorkerDeps {
  store: WorkerStore;
  inputs: InputSigner;
  /** null when TOPAPI_API_KEY is not set: TopAPI image and video jobs then wait, nothing is called. */
  topapi: TopApi | null;
  premium?: PremiumClient | null;
  muse2api?: MuseClient | null;
  jcsdo?: JcsdoImageClient | null;
  /** null when the sandbox's server env is missing. */
  flowFor(envKey: string): { client: FlowClient; host: string } | null;
  media: MediaSink;
  now(): Date;
  workerId: string;
}

export const LIMITS = {
  leaseSeconds: 600,
  sandboxLeaseSeconds: 900,
  maxCatalogAttempts: 5,
  maxCapacityWaitMs: 30 * 60_000,
  maxPollMs: 30 * 60_000,
  maxMediaAttempts: 4,
  /** Most jobs one signed-in person's open app moves forward in a single call. */
  ownerBatch: 2,
};

export type TickReport = { recovered: number; claimed: number; results: Record<string, number> };

const later = (now: Date, seconds: number) => new Date(now.getTime() + seconds * 1000);

export async function runTick(deps: WorkerDeps, limit = 5): Promise<TickReport> {
  const recovered = await deps.store.recoverStale();
  const jobs = await deps.store.claim(deps.workerId, limit, LIMITS.leaseSeconds);
  return { recovered, ...(await processClaimed(deps, jobs)) };
}

/**
 * One bounded pass over a single person's own due TopAPI jobs. Same steps, same claim-then-
 * compare-and-set rules as the background worker, so the two (or two open tabs) can never send
 * or settle the same job twice. Flow2API work and other people's jobs are never touched here.
 */
export async function runOwnerTick(
  deps: WorkerDeps,
  userId: string,
  limit = LIMITS.ownerBatch,
): Promise<TickReport> {
  const claimed = await deps.store.claimOwn(
    userId,
    deps.workerId,
    Math.min(Math.max(limit, 1), LIMITS.ownerBatch),
    LIMITS.leaseSeconds,
  );
  const own = claimed.filter((job) => job.user_id === userId && job.provider === "topapi");
  // The database already limits the claim; anything else is handed straight back, untouched.
  for (const job of claimed)
    if (!own.includes(job)) await deps.store.reschedule(job.id, deps.now(), {});
  return { recovered: 0, ...(await processClaimed(deps, own)) };
}

async function processClaimed(
  deps: WorkerDeps,
  jobs: JobRow[],
): Promise<{ claimed: number; results: Record<string, number> }> {
  const results: Record<string, number> = {};
  if (jobs.length === 0) return { claimed: 0, results };

  const settings = await deps.store.getSettings();
  let catalog: Promise<{ ok: true; catalog: unknown } | { ok: false; message: string }> | null =
    null;
  const getCatalog = () =>
    (catalog ??= deps.topapi
      ? deps.topapi.listModels()
      : Promise.resolve({ ok: false as const, message: "not configured" }));

  const settled = await Promise.allSettled(
    jobs.map((job) => processJob(deps, settings, job, getCatalog)),
  );
  for (const outcome of settled) {
    const key = outcome.status === "fulfilled" ? outcome.value : "worker_error";
    results[key] = (results[key] ?? 0) + 1;
    if (outcome.status === "rejected") console.error("[worker] job step failed", outcome.reason);
  }
  return { claimed: jobs.length, results };
}

async function processJob(
  deps: WorkerDeps,
  settings: WorkerSettings,
  job: JobRow,
  getCatalog: () => Promise<{ ok: true; catalog: unknown } | { ok: false; message: string }>,
): Promise<string> {
  const route = routeOf(job);
  if (job.status === "running") {
    if (route === "premium_video" || route === "premium_image") return processPremium(deps, job);
    if (route === "muse2api_video") return pollMuse(deps, job);
    if (route === "topapi_image") return pollImage(deps, job);
    if (route === "topapi_video") return pollTopapiVideo(deps, job);
    await deps.store.holdForReview(
      job.id,
      "unexpected_state",
      "This job is marked running but its provider has nothing to check.",
      false,
    );
    return "needs_review";
  }
  if (job.status !== "queued" || job.dispatch_state !== "none") return "skipped";
  if (!route) {
    // Nothing was sent, so the credits go back. It is never handed to a different provider.
    await deps.store.finalize(job.id, "failed", {
      code: "unknown_provider",
      message: "This job's provider is not supported",
    });
    return "failed_refunded";
  }

  const switchOn =
    route === "topapi_image" ||
    route === "flow_image" ||
    route === "jcsdo_image" ||
    route === "muse2api_image" ||
    route === "premium_image"
      ? settings.image_generation_enabled
      : route === "flow_video" || route === "premium_video" || route === "muse2api_video"
        ? settings.video_generation_enabled
        : settings.video_generation_enabled && settings.topapi_video_enabled;
  if (!settings.commercial_terms_verified || !switchOn) {
    // Switched off after the job was queued: wait, call nothing. The owner can still cancel.
    await deps.store.reschedule(job.id, later(deps.now(), 120), {
      note: "Waiting: generation is switched off",
    });
    return "held_disabled";
  }
  if (route === "premium_video" || route === "premium_image") return processPremium(deps, job);
  if (route === "muse2api_image" || route === "muse2api_video") return dispatchMuse(deps, job);
  if (route === "jcsdo_image") return dispatchJcsdo(deps, job);
  if (route === "topapi_image") return dispatchImage(deps, job, getCatalog);
  if (route === "topapi_video") return dispatchTopapiVideo(deps, job, getCatalog);
  return dispatchVideo(deps, job);
}

type Route =
  | "muse2api_image"
  | "muse2api_video"
  | "premium_image"
  | "premium_video"
  | "jcsdo_image"
  | "flow_image"
  | "topapi_image"
  | "topapi_video"
  | "flow_video";
export function routeOf(
  job: Pick<JobRow, "kind" | "provider"> & { provider_model?: string | null },
): Route | null {
  if (job.provider === "muse2api" && job.kind === "image") return "muse2api_image";
  if (job.provider === "muse2api" && job.kind === "video") return "muse2api_video";
  if (job.provider === "jcsdo" && job.kind === "video") return "premium_video";
  if (job.provider === "jcsdo" && job.kind === "image")
    return MODELS.some((m) => m.kind === "image" && m.id === job.provider_model)
      ? "premium_image"
      : "jcsdo_image";
  if (job.provider === "topapi" && job.kind === "image") return "topapi_image";
  if (job.provider === "topapi" && job.kind === "video") return "topapi_video";
  if (job.provider === "flow2api" && job.kind === "image") return "flow_image";
  if (job.provider === "flow2api" && job.kind === "video") return "flow_video";
  return null;
}

async function dispatchMuse(deps: WorkerDeps, job: JobRow): Promise<string> {
  const { muse2api, store } = deps;
  if (!muse2api) {
    await store.reschedule(job.id, later(deps.now(), 120), {
      note: "Waiting for generation service",
    });
    return "held_unconfigured";
  }
  // Only the stored, documented text-only request is supported. No caller can inject a URL.
  const expectedModel = job.kind === "image" ? "muse-image" : "muse-video";
  const ratios = job.kind === "image" ? ["1:1", "16:9", "9:16", "4:3"] : ["1:1", "16:9", "9:16"];
  if (
    job.provider_model !== expectedModel ||
    !job.aspect_ratio ||
    !ratios.includes(job.aspect_ratio) ||
    !job.provider_inputs ||
    typeof job.provider_inputs !== "object" ||
    Array.isArray(job.provider_inputs) ||
    Object.keys(job.provider_inputs).length !== 0
  ) {
    await store.finalize(job.id, "failed", {
      code: "unsupported_request",
      message: "Unsupported generation request.",
    });
    return "failed_refunded";
  }
  if (!(await store.markDispatching(job.id, deps.workerId, null))) return "skipped";
  let result:
    | Awaited<ReturnType<MuseClient["generateImage"]>>
    | Awaited<ReturnType<MuseClient["createVideo"]>>;
  try {
    const request = { prompt: job.prompt, aspectRatio: job.aspect_ratio };
    result =
      job.kind === "image"
        ? await muse2api.generateImage(request)
        : await muse2api.createVideo(request);
  } catch {
    return reviewMuse(deps, job, true);
  }
  if (result.kind === "rejected") {
    await store.finalize(job.id, "failed", {
      code: "muse_failed",
      message: "The generation service could not produce this result.",
    });
    return "failed_refunded";
  }
  if (result.kind === "uncertain") return reviewMuse(deps, job, true);
  if ("taskId" in result.value) {
    if (job.kind !== "video" || !result.value.taskId.trim()) return reviewMuse(deps, job, true);
    await store.markRunning(job.id, result.value.taskId, later(deps.now(), 10));
    return "dispatched";
  }
  if (job.kind !== "image" || !result.value.imageUrl) return reviewMuse(deps, job, true);
  if ("bytes" in result.value && result.value.bytes instanceof Uint8Array) {
    if (!deps.media.saveBytes) return reviewMuse(deps, job, false);
    try {
      const saved = await deps.media.saveBytes(job, result.value.bytes);
      if (!saved.ok) return reviewMuse(deps, job, false);
      await store.finalize(job.id, "succeeded", {
        path: saved.path,
        mime: saved.mime,
        bytes: saved.bytes,
      });
      return "succeeded";
    } catch {
      return reviewMuse(deps, job, false);
    }
  }
  return saveMuseResult(deps, job, { url: result.value.imageUrl }, false);
}

async function pollMuse(deps: WorkerDeps, job: JobRow): Promise<string> {
  if (!job.provider_job_id) return reviewMuse(deps, job, false);
  if (!deps.muse2api) {
    await deps.store.reschedule(job.id, later(deps.now(), 120), {});
    return "held_unconfigured";
  }
  let result: Awaited<ReturnType<MuseClient["pollVideo"]>>;
  try {
    result = await deps.muse2api.pollVideo(job.provider_job_id);
  } catch {
    return reviewMuse(deps, job, false);
  }
  if (result.state === "failed") {
    await deps.store.finalize(job.id, "failed", {
      code: "muse_failed",
      message: "The generation service could not produce this clip.",
    });
    return "failed_refunded";
  }
  if (result.state === "unknown" || result.state === "unrecognized")
    return reviewMuse(deps, job, false);
  if (result.state === "completed") {
    if (!result.videoUrl) return reviewMuse(deps, job, false);
    return saveMuseResult(deps, job, { url: result.videoUrl }, true);
  }
  const elapsed = deps.now().getTime() - Date.parse(job.dispatched_at ?? job.created_at);
  if (!Number.isFinite(elapsed) || elapsed > LIMITS.maxPollMs || job.poll_count >= 120)
    return reviewMuse(deps, job, false);
  await deps.store.reschedule(job.id, later(deps.now(), Math.min(10 + job.poll_count * 5, 60)), {
    poll_count: job.poll_count + 1,
  });
  return "polling";
}

/** Never includes provider diagnostics: they may contain private input links or credentials. */
async function reviewMuse(deps: WorkerDeps, job: JobRow, uncertain: boolean): Promise<string> {
  await deps.store.holdForReview(
    job.id,
    uncertain ? "dispatch_uncertain" : "muse_unconfirmed",
    "Check the generation result before any further action. Not resent.",
    uncertain,
  );
  return "needs_review";
}

async function saveMuseResult(
  deps: WorkerDeps,
  job: JobRow,
  result: { url: string } | { base64: string },
  polling: boolean,
): Promise<string> {
  let saved: SaveResult;
  try {
    saved =
      "url" in result
        ? await deps.media.saveFromUrl(job, result.url, [])
        : await deps.media.saveInline(job, result.base64);
  } catch {
    return reviewMuse(deps, job, false);
  }
  if (saved.ok) {
    await deps.store.finalize(job.id, "succeeded", {
      path: saved.path,
      mime: saved.mime,
      bytes: saved.bytes,
    });
    return "succeeded";
  }
  // Only a persisted video id makes another media read safe; never re-generate a sync image.
  if (polling && saved.transient && job.attempts + 1 < LIMITS.maxMediaAttempts) {
    await deps.store.reschedule(job.id, later(deps.now(), 15), { attempts: job.attempts + 1 });
    return "retry_media";
  }
  return reviewMuse(deps, job, false);
}

async function dispatchJcsdo(deps: WorkerDeps, job: JobRow): Promise<string> {
  const { store, jcsdo } = deps;
  if (
    !jcsdo ||
    job.provider_model !== JPI_MODEL ||
    job.provider_quality !== JPI_QUALITY ||
    !job.aspect_ratio
  ) {
    await store.finalize(job.id, "failed", {
      code: "jpi_disabled",
      message: "Image recovery is unavailable.",
    });
    return "failed_refunded";
  }
  if (!(await store.markDispatching(job.id, deps.workerId, null))) return "skipped";
  try {
    const response = await jcsdo.generate(job.prompt, job.aspect_ratio);
    if (response.kind === "rejected") {
      await store.finalize(job.id, "failed", { code: response.code, message: response.message });
      return "failed_refunded";
    }
    if (response.kind === "accepted") {
      const media = await deps.media.saveFromUrl(job, response.value, []);
      if (media.ok) {
        await store.finalize(job.id, "succeeded", {
          path: media.path,
          mime: media.mime,
          bytes: media.bytes,
        });
        return "succeeded";
      }
    }
  } catch {
    // A lost response or failed media save may still have spent provider credits.
  }
  await store.holdForReview(
    job.id,
    "jpi_unconfirmed",
    "Check the provider result before any retry.",
    true,
  );
  return "needs_review";
}

/** Seconds to wait before the next status check: the provider's hint when given, within sane bounds. */
function pollSeconds(hintMs: number | null, fallback: number): number {
  if (hintMs === null) return fallback;
  return Math.min(Math.max(Math.ceil(hintMs / 1000), 2), 120);
}

async function dispatchImage(
  deps: WorkerDeps,
  job: JobRow,
  getCatalog: () => Promise<{ ok: true; catalog: unknown } | { ok: false; message: string }>,
): Promise<string> {
  const { store, topapi } = deps;
  if (!topapi) {
    await store.reschedule(job.id, later(deps.now(), 300), {
      note: "Waiting: image provider is not connected",
    });
    return "held_unconfigured";
  }
  const service = job.provider_service ?? "";
  const quality = job.provider_quality ?? "";

  // Reading the model list is harmless to repeat, so this step may retry.
  const catalog = await getCatalog();
  if (!catalog.ok) {
    if (job.attempts + 1 >= LIMITS.maxCatalogAttempts) {
      await store.finalize(job.id, "failed", {
        code: "catalog_unavailable",
        message: "The image provider's model list could not be read",
      });
      return "failed_refunded";
    }
    await store.reschedule(job.id, later(deps.now(), 20 * (job.attempts + 1)), {
      attempts: job.attempts + 1,
    });
    return "retry_catalog";
  }
  const support = checkImageSupport(catalog.catalog, service, quality);
  if (support !== "supported") {
    await store.finalize(job.id, "failed", {
      code: support === "service_missing" ? "service_unavailable" : "quality_unavailable",
      message: "The image provider does not currently list this model option",
    });
    return "failed_refunded";
  }

  if (!(await store.markDispatching(job.id, deps.workerId, null))) return "skipped";
  // One request, keyed by the job's own id, built only from what was stored at submit.
  const sent = await topapi.generate({
    idempotencyKey: job.id,
    prompt: job.prompt,
    service,
    quality,
    aspectRatio: job.aspect_ratio ?? "1:1",
  });
  if (sent.kind === "accepted") {
    await store.markRunning(
      job.id,
      sent.value.jobId,
      later(deps.now(), pollSeconds(sent.value.pollAfterMs, 5)),
    );
    return "dispatched";
  }
  if (sent.kind === "rejected") {
    await store.finalize(job.id, "failed", { code: sent.code, message: sent.message });
    return "failed_refunded";
  }
  await store.holdForReview(
    job.id,
    "dispatch_uncertain",
    `Image request outcome unknown: ${sent.reason}. Not resent.`,
    true,
  );
  return "needs_review";
}

async function pollImage(deps: WorkerDeps, job: JobRow): Promise<string> {
  const { store, topapi } = deps;
  if (!topapi || !job.provider_job_id) {
    await store.reschedule(job.id, later(deps.now(), 300), {});
    return "held_unconfigured";
  }
  const now = deps.now();
  const state = await topapi.getJob(job.provider_job_id);

  if (state.state === "failed") {
    await store.finalize(job.id, "failed", {
      code: state.code,
      message: state.retryable ? `${state.message} (you can submit it again)` : state.message,
    });
    return "failed_refunded";
  }
  if (state.state === "unrecognized") {
    // Finished or answered in a way we can't read: no refund, no resend, no endless waiting.
    await store.holdForReview(
      job.id,
      "unrecognized_response",
      `TopAPI answered in a way we don't recognise: ${state.reason}.`,
      false,
    );
    return "needs_review";
  }

  if (state.state === "completed") {
    const saved = await deps.media.saveFromUrl(job, state.imageUrl, []);
    if (saved.ok) {
      await store.finalize(job.id, "succeeded", {
        path: saved.path,
        mime: saved.mime,
        bytes: saved.bytes,
      });
      return "succeeded";
    }
    if (saved.transient && job.attempts + 1 < LIMITS.maxMediaAttempts) {
      await store.reschedule(job.id, later(now, 15), { attempts: job.attempts + 1 });
      return "retry_media";
    }
    // The provider did the work but the file can't be stored safely: a person decides.
    await store.holdForReview(job.id, saved.code, saved.message, false);
    return "needs_review";
  }

  const startedAt = new Date(job.dispatched_at ?? job.created_at).getTime();
  if (now.getTime() - startedAt > LIMITS.maxPollMs) {
    await store.holdForReview(
      job.id,
      "poll_timeout",
      "The provider did not finish in time. Held for review.",
      false,
    );
    return "needs_review";
  }
  await store.reschedule(
    job.id,
    later(now, pollSeconds(state.pollAfterMs, Math.min(5 + job.poll_count * 3, 30))),
    { poll_count: job.poll_count + 1 },
  );
  return "polling";
}

async function dispatchTopapiVideo(
  deps: WorkerDeps,
  job: JobRow,
  getCatalog: () => Promise<{ ok: true; catalog: unknown } | { ok: false; message: string }>,
): Promise<string> {
  const { store, topapi } = deps;
  if (!topapi) {
    await store.reschedule(job.id, later(deps.now(), 300), {
      note: "Waiting: TopAPI is not connected",
    });
    return "held_unconfigured";
  }
  const service = job.provider_service ?? "";
  const family = job.provider_model ?? "";

  // Reading the model list is harmless to repeat, so this step may retry.
  const catalog = await getCatalog();
  if (!catalog.ok) {
    if (job.attempts + 1 >= LIMITS.maxCatalogAttempts) {
      await store.finalize(job.id, "failed", {
        code: "catalog_unavailable",
        message: "TopAPI's model list could not be read",
      });
      return "failed_refunded";
    }
    await store.reschedule(job.id, later(deps.now(), 20 * (job.attempts + 1)), {
      attempts: job.attempts + 1,
    });
    return "retry_catalog";
  }
  const support = checkVideoSupport(catalog.catalog, service, family);
  if (support !== "supported") {
    await store.finalize(job.id, "failed", {
      code: support === "service_missing" ? "service_unavailable" : "model_unavailable",
      message: "TopAPI does not currently list this video model",
    });
    return "failed_refunded";
  }

  // Image inputs: the job stores private ids only. Links are made here, right before the one
  // request, and only while nothing has been sent, so a failure at this step is safe to retry.
  const plan = imagePlan(job.provider_inputs);
  if (!plan) {
    await store.finalize(job.id, "failed", {
      code: "unsupported_request",
      message: "This clip's image settings are not supported",
    });
    return "failed_refunded";
  }
  let images: string[] = [];
  if (plan.ids.length > 0) {
    const links = await deps.inputs.linksFor(job, plan.ids);
    if (!links.ok) {
      if (links.reason === "missing") {
        await store.finalize(job.id, "failed", {
          code: "inputs_missing",
          message: "An image this clip needs is no longer available",
        });
        return "failed_refunded";
      }
      if (job.attempts + 1 >= LIMITS.maxCatalogAttempts) {
        await store.finalize(job.id, "failed", {
          code: "inputs_unavailable",
          message: "This clip's images could not be prepared",
        });
        return "failed_refunded";
      }
      await store.reschedule(job.id, later(deps.now(), 20 * (job.attempts + 1)), {
        attempts: job.attempts + 1,
      });
      return "retry_inputs";
    }
    images = links.urls;
  }

  if (!(await store.markDispatching(job.id, deps.workerId, null))) return "skipped";
  // One request, keyed by the job's own id, built only from what was stored at submit.
  const sent = await topapi.generateVideo({
    idempotencyKey: job.id,
    prompt: job.prompt,
    service,
    modelFamily: family,
    aspectRatio: job.aspect_ratio ?? "",
    inputs: job.provider_inputs,
    ...(images.length > 0 ? { images } : {}),
  });
  if (sent.kind === "accepted") {
    await store.markRunning(
      job.id,
      sent.value.jobId,
      later(deps.now(), pollSeconds(sent.value.pollAfterMs, 10)),
    );
    return "dispatched";
  }
  // A provider message could quote a private link back; links never go into a stored message.
  const clean = (text: string) =>
    images.length > 0 ? text.replace(/https?:\/\/\S+/gi, "[private link removed]") : text;
  if (sent.kind === "rejected") {
    await store.finalize(job.id, "failed", { code: sent.code, message: clean(sent.message) });
    return "failed_refunded";
  }
  await store.holdForReview(
    job.id,
    "dispatch_uncertain",
    `TopAPI video request outcome unknown: ${clean(sent.reason)}. Not resent.`,
    true,
  );
  return "needs_review";
}

async function pollTopapiVideo(deps: WorkerDeps, job: JobRow): Promise<string> {
  const { store, topapi } = deps;
  if (!topapi || !job.provider_job_id) {
    await store.reschedule(job.id, later(deps.now(), 300), {});
    return "held_unconfigured";
  }
  const now = deps.now();
  const state = await topapi.getVideoJob(job.provider_job_id);

  if (state.state === "failed") {
    await store.finalize(job.id, "failed", {
      code: state.code,
      message: state.retryable ? `${state.message} (you can submit it again)` : state.message,
    });
    return "failed_refunded";
  }
  if (state.state === "unrecognized") {
    await store.holdForReview(
      job.id,
      "unrecognized_response",
      `TopAPI answered in a way we don't recognise: ${state.reason}.`,
      false,
    );
    return "needs_review";
  }
  if (state.state === "completed") {
    const saved = await deps.media.saveFromUrl(job, state.videoUrl, []);
    if (saved.ok) {
      await store.finalize(job.id, "succeeded", {
        path: saved.path,
        mime: saved.mime,
        bytes: saved.bytes,
      });
      return "succeeded";
    }
    if (saved.transient && job.attempts + 1 < LIMITS.maxMediaAttempts) {
      await store.reschedule(job.id, later(now, 15), { attempts: job.attempts + 1 });
      return "retry_media";
    }
    await store.holdForReview(job.id, saved.code, saved.message, false);
    return "needs_review";
  }

  const startedAt = new Date(job.dispatched_at ?? job.created_at).getTime();
  if (now.getTime() - startedAt > LIMITS.maxPollMs) {
    await store.holdForReview(
      job.id,
      "poll_timeout",
      "The provider did not finish in time. Held for review.",
      false,
    );
    return "needs_review";
  }
  await store.reschedule(
    job.id,
    later(now, pollSeconds(state.pollAfterMs, Math.min(10 + job.poll_count * 5, 60))),
    { poll_count: job.poll_count + 1 },
  );
  return "polling";
}

async function dispatchVideo(deps: WorkerDeps, job: JobRow): Promise<string> {
  const { store } = deps;
  const model = job.provider_model ?? "";
  const now = deps.now();

  const lease = await store.acquireSandbox(job.id, model, LIMITS.sandboxLeaseSeconds);
  if (!lease) {
    if (now.getTime() - new Date(job.created_at).getTime() > LIMITS.maxCapacityWaitMs) {
      await store.finalize(job.id, "failed", {
        code: "no_capacity",
        message: "No generation capacity became available in time",
      });
      return "failed_refunded";
    }
    await store.reschedule(job.id, later(now, 30), { note: "Waiting for generation capacity" });
    return "waiting_capacity";
  }

  const flow = deps.flowFor(lease.envKey);
  if (!flow) {
    // Fail closed: registered but its server env is missing. Nothing was sent.
    await store.releaseSandbox(job.id, false);
    await store.reportSandbox(
      lease.sandboxId,
      false,
      "Server configuration for this sandbox is missing",
    );
    await store.reschedule(job.id, later(now, 30), { note: "Waiting for generation capacity" });
    return "waiting_capacity";
  }

  let options: FlowOptions | undefined;
  if (job.aspect_ratio) {
    options = { job: job.id, ratio: job.aspect_ratio };
    if (job.kind === "video") {
      try {
        const plan = imagePlan(job.provider_inputs);
        const input = job.provider_inputs as Record<string, unknown>;
        if (
          !plan ||
          typeof input["duration"] !== "number" ||
          typeof input["resolution"] !== "string"
        )
          throw new Error();
        options.mode = plan.mode;
        options.seconds = input["duration"];
        options.size = input["resolution"];
        if (typeof input["source_job"] === "string") options.source = input["source_job"];
        if (plan.ids.length) {
          if (!deps.inputs.inlineFor) throw new Error();
          options.pictures = await deps.inputs.inlineFor(job, plan.ids);
          if (options.pictures.length !== plan.ids.length) throw new Error();
        }
      } catch {
        await store.releaseSandbox(job.id, false);
        await store.finalize(job.id, "failed", {
          code: "bad_images",
          message: "Check your inputs and attach the images again.",
        });
        return "failed_refunded";
      }
    }
  }
  if (!(await store.markDispatching(job.id, deps.workerId, lease.sandboxId))) {
    await store.releaseSandbox(job.id, false);
    return "skipped";
  }

  const result = options
    ? await flow.client.generate(model, job.prompt, options)
    : await flow.client.generate(model, job.prompt);
  if (result.kind === "rejected") {
    await store.finalize(job.id, "failed", { code: result.code, message: result.message });
    return "failed_refunded";
  }
  if (result.kind === "uncertain") {
    await store.reportSandbox(lease.sandboxId, false, result.reason);
    await store.holdForReview(
      job.id,
      "dispatch_uncertain",
      `Generation request outcome unknown: ${result.reason}. Not resent.`,
      true,
    );
    await store.releaseSandbox(job.id, true);
    return "needs_review";
  }
  if (result.kind === "unrecognized") {
    await store.holdForReview(
      job.id,
      "unrecognized_response",
      "The sandbox answered but no media was found in the answer.",
      false,
    );
    await store.releaseSandbox(job.id, true);
    return "needs_review";
  }

  const saved =
    result.value.type === "inline"
      ? await deps.media.saveInline(job, result.value.base64)
      : await deps.media.saveFromUrl(job, result.value.url, [flow.host]);
  if (saved.ok) {
    await store.finalize(job.id, "succeeded", {
      path: saved.path,
      mime: saved.mime,
      bytes: saved.bytes,
    });
    return "succeeded";
  }
  await store.holdForReview(job.id, saved.code, saved.message, false);
  await store.releaseSandbox(job.id, true);
  return "needs_review";
}

/** How long an open app waits between progress calls, whatever the provider or the browser says. */
export const OWN_PROGRESS_WAIT = { minMs: 4_000, maxMs: 30_000 };

export function nextProgressWait(dueAt: string[], nowMs: number): number | null {
  const times = dueAt.map((t) => Date.parse(t)).filter((t) => Number.isFinite(t));
  if (times.length === 0) return null;
  return Math.min(
    Math.max(Math.min(...times) - nowMs, OWN_PROGRESS_WAIT.minMs),
    OWN_PROGRESS_WAIT.maxMs,
  );
}

/** Sandbox heartbeat: one harmless GET /v1/models per registered, non-offline sandbox. */
export interface HeartbeatTarget {
  id: string;
  env_key: string;
}
export async function heartbeat(
  targets: HeartbeatTarget[],
  flowFor: WorkerDeps["flowFor"],
  record: (
    id: string,
    result: { ok: boolean; error: string | null; models: string[] | null },
  ) => Promise<void>,
): Promise<number> {
  await Promise.all(
    targets.map(async (sandbox) => {
      const flow = flowFor(sandbox.env_key);
      if (!flow)
        return record(sandbox.id, {
          ok: false,
          error: "Server configuration for this sandbox is missing",
          models: null,
        });
      const res = await flow.client.listModels();
      return res.ok
        ? record(sandbox.id, { ok: true, error: null, models: res.models })
        : record(sandbox.id, {
            ok: false,
            error: `Health check failed: ${res.message}`,
            models: null,
          });
    }),
  );
  return targets.length;
}
