import {
  createMuseImageTask,
  pollMuseImageTask,
  createMuseVideo,
  pollMuseVideo,
  downloadMuseMedia,
  resolveMuse2ApiConfig,
} from "./muse2api.server";
import { motionLink } from "./premium-files.server";
import {
  premiumReady,
  premiumSubmit,
  premiumPoll,
  premiumMediaHosts,
} from "./premium-provider.server";
// Database-backed pieces the worker needs. Uses the service client: only ever imported by
// server handlers after they have verified who is calling.
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { flowMediaHosts, flowSandboxEnv, flowTimeoutMs, topApiMediaHosts } from "./env.server";
import { createJcsdo, jcsdoConfig, JPI_MODEL, JPI_HOST } from "./jcsdo.server";
import { createFlowClient } from "./flow2api.server";
import { inlineInputs, dispatchLinks, purgeAbandonedInputs } from "./inputs.server";
import {
  decodeBase64,
  downloadMedia,
  extensionFor,
  validateBytes,
  type MediaBytes,
  type MediaKind,
} from "./media.server";
import { uploadMedia } from "./media-store.server";
import { savePoster } from "./thumbnail.server";
import { currentTopApiKey } from "./provider-keys.server";
import { createTopApi } from "./topapi.server";
import {
  heartbeat,
  nextProgressWait,
  runOwnerTick,
  runTick,
  type JobRow,
  type InputSigner,
  type MediaSink,
  type SaveResult,
  type TickReport,
  type WorkerDeps,
  type WorkerStore,
} from "./worker.server";

function must<T>(
  res: { data: T; error: { message: string } | null },
  what: string,
): NonNullable<T> {
  if (res.error) throw new Error(`${what}: ${res.error.message}`);
  return res.data as NonNullable<T>;
}

const store: WorkerStore = {
  async recoverStale() {
    return must(await supabaseAdmin.rpc("recover_stale_jobs"), "recover_stale_jobs") ?? 0;
  },
  async claim(workerId, limit, leaseSeconds) {
    const rows = must(
      await supabaseAdmin.rpc("claim_jobs", {
        _worker: workerId,
        _limit: limit,
        _lease_seconds: leaseSeconds,
      }),
      "claim_jobs",
    );
    return (rows ?? []) as JobRow[];
  },
  async claimOwn(userId, workerId, limit, leaseSeconds) {
    const rows = must(
      await supabaseAdmin.rpc("claim_own_jobs", {
        _user: userId,
        _worker: workerId,
        _limit: limit,
        _lease_seconds: leaseSeconds,
      }),
      "claim_own_jobs",
    );
    return (rows ?? []) as JobRow[];
  },
  async getSettings() {
    const row = must(
      await supabaseAdmin
        .from("app_settings")
        .select(
          "image_generation_enabled, video_generation_enabled, topapi_video_enabled, commercial_terms_verified",
        )
        .single(),
      "settings",
    );
    return row;
  },
  async markDispatching(jobId, workerId, sandboxId) {
    const now = new Date().toISOString();
    const rows = must(
      await supabaseAdmin
        .from("jobs")
        .update({
          status: "dispatching",
          dispatch_state: "sending",
          dispatched_at: now,
          sandbox_id: sandboxId,
          error_message: null,
          updated_at: now,
        })
        .eq("id", jobId)
        .eq("status", "queued")
        .eq("dispatch_state", "none")
        .eq("locked_by", workerId)
        .select("id"),
      "markDispatching",
    );
    return rows.length === 1;
  },
  async markRunning(jobId, providerJobId, nextRunAt) {
    must(
      await supabaseAdmin
        .from("jobs")
        .update({
          status: "running",
          dispatch_state: "confirmed",
          provider_job_id: providerJobId,
          next_run_at: nextRunAt.toISOString(),
          locked_by: null,
          lease_expires_at: null,
          updated_at: new Date().toISOString(),
        })
        .eq("id", jobId)
        .eq("status", "dispatching"),
      "markRunning",
    );
  },
  async reschedule(jobId, nextRunAt, patch) {
    must(
      await supabaseAdmin
        .from("jobs")
        .update({
          next_run_at: nextRunAt.toISOString(),
          locked_by: null,
          lease_expires_at: null,
          updated_at: new Date().toISOString(),
          ...(patch.attempts !== undefined ? { attempts: patch.attempts } : {}),
          ...(patch.poll_count !== undefined ? { poll_count: patch.poll_count } : {}),
          ...(patch.note !== undefined ? { error_message: patch.note } : {}),
        })
        .eq("id", jobId)
        .in("status", ["queued", "running"]),
      "reschedule",
    );
  },
  async holdForReview(jobId, code, message, uncertain) {
    must(
      await supabaseAdmin
        .from("jobs")
        .update({
          status: "needs_review",
          error_code: code,
          error_message: message.slice(0, 500),
          locked_by: null,
          lease_expires_at: null,
          updated_at: new Date().toISOString(),
          ...(uncertain ? { dispatch_state: "uncertain" } : {}),
        })
        .eq("id", jobId)
        .in("status", ["dispatching", "running"]),
      "holdForReview",
    );
  },
  async finalize(jobId, outcome, detail) {
    must(
      await supabaseAdmin.rpc("finalize_job", {
        _job: jobId,
        _outcome: outcome,
        ...(detail.code !== undefined ? { _error_code: detail.code } : {}),
        ...(detail.message !== undefined ? { _error_message: detail.message } : {}),
        ...(detail.path !== undefined ? { _result_path: detail.path } : {}),
        ...(detail.mime !== undefined ? { _result_mime: detail.mime } : {}),
        ...(detail.bytes !== undefined ? { _result_bytes: detail.bytes } : {}),
      }),
      "finalize_job",
    );
  },
  async acquireSandbox(jobId, model, leaseSeconds) {
    const rows = must(
      await supabaseAdmin.rpc("acquire_sandbox", {
        _job: jobId,
        _model: model,
        _lease_seconds: leaseSeconds,
      }),
      "acquire_sandbox",
    );
    const row = rows?.[0];
    return row ? { sandboxId: row.sandbox_id, alias: row.alias, envKey: row.env_key } : null;
  },
  async releaseSandbox(jobId, dispatched) {
    const q = dispatched
      ? supabaseAdmin
          .from("sandbox_leases")
          .update({ released_at: new Date().toISOString() })
          .eq("job_id", jobId)
          .is("released_at", null)
      : supabaseAdmin.from("sandbox_leases").delete().eq("job_id", jobId);
    must(await q, "releaseSandbox");
  },
  async reportSandbox(sandboxId, ok, error) {
    await recordSandboxHealth(sandboxId, { ok, error, models: null });
  },
};

export async function recordSandboxHealth(
  id: string,
  result: { ok: boolean; error: string | null; models: string[] | null },
): Promise<void> {
  const now = new Date().toISOString();
  if (result.ok) {
    must(
      await supabaseAdmin
        .from("sandboxes")
        .update({
          health: "healthy",
          last_heartbeat_at: now,
          last_ok_at: now,
          consecutive_failures: 0,
          last_error: null,
          ...(result.models ? { models: result.models } : {}),
        })
        .eq("id", id),
      "sandbox ok",
    );
    return;
  }
  const { data: current } = await supabaseAdmin
    .from("sandboxes")
    .select("consecutive_failures")
    .eq("id", id)
    .maybeSingle();
  must(
    await supabaseAdmin
      .from("sandboxes")
      .update({
        health: "unhealthy",
        last_heartbeat_at: now,
        consecutive_failures: (current?.consecutive_failures ?? 0) + 1,
        last_error: (result.error ?? "Unknown error").slice(0, 300),
      })
      .eq("id", id),
    "sandbox fail",
  );
}

async function upload(job: JobRow, media: MediaBytes): Promise<SaveResult> {
  if (!media.ok) return media;
  const path = `${job.user_id}/${job.id}.${extensionFor(media.mime)}`;
  const saved = await uploadMedia(path, media.bytes, media.mime);
  if (!saved)
    return {
      ok: false,
      code: "media_store_failed",
      message: "The result could not be saved to private storage",
      transient: true,
    };
  if (!(await savePoster(path, media.bytes, uploadMedia))) {
    console.warn("Media saved without a thumbnail");
  }
  return { ok: true, path, mime: media.mime, bytes: media.bytes.byteLength };
}

const media: MediaSink = {
  async saveBytes(job, bytes) {
    return upload(job, validateBytes(bytes, job.kind as MediaKind));
  },
  async saveFromUrl(job, url, extraHosts) {
    const kind = job.kind as MediaKind;
    if (job.provider === "muse2api") {
      const config = await resolveMuse2ApiConfig();
      if (!config)
        return {
          ok: false,
          code: "muse_unconfigured",
          message: "Generation media unavailable",
          transient: true,
        };
      return upload(job, await downloadMuseMedia(url, { baseUrl: config.baseUrl, kind }));
    }
    // The allowlist follows the provider that made the job, never the kind alone.
    const allowedHosts =
      job.provider === "jcsdo"
        ? job.provider_model !== JPI_MODEL
          ? premiumMediaHosts()
          : [JPI_HOST]
        : [...(job.provider === "topapi" ? topApiMediaHosts() : flowMediaHosts()), ...extraHosts];
    return upload(job, await downloadMedia(url, { allowedHosts, kind }));
  },
  async saveInline(job, base64) {
    const bytes = decodeBase64(base64);
    if (!bytes)
      return {
        ok: false,
        code: "media_bad_type",
        message: "The result could not be decoded",
        transient: false,
      };
    return upload(job, validateBytes(bytes, job.kind as MediaKind));
  },
};

/** Links are made for the job's own owner only, so a job can never reach another person's image. */
const inputs: InputSigner = {
  inlineFor: (job, ids) => inlineInputs(job.user_id, ids),
  linksFor: (job, ids) => dispatchLinks(job.user_id, ids),
};

export function flowFor(envKey: string): ReturnType<WorkerDeps["flowFor"]> {
  const cfg = flowSandboxEnv(envKey);
  if (!cfg) return null;
  return {
    client: createFlowClient({
      baseUrl: cfg.baseUrl,
      apiKey: cfg.apiKey,
      timeoutMs: flowTimeoutMs(),
    }),
    host: cfg.host,
  };
}

export async function heartbeatSandboxes(
  onlyStaleSeconds: number | null,
  ids?: string[],
): Promise<number> {
  let q = supabaseAdmin.from("sandboxes").select("id, env_key, status, last_heartbeat_at");
  if (ids) q = q.in("id", ids);
  else q = q.neq("status", "offline");
  const rows = must(await q, "sandboxes");
  const cutoff = onlyStaleSeconds === null ? null : Date.now() - onlyStaleSeconds * 1000;
  const due = rows.filter(
    (r) =>
      cutoff === null || !r.last_heartbeat_at || new Date(r.last_heartbeat_at).getTime() < cutoff,
  );
  return heartbeat(due, flowFor, recordSandboxHealth);
}

/** One worker pass: refresh sandbox health, then move claimed jobs forward. */
export async function runWorkerOnce(): Promise<TickReport & { heartbeats: number }> {
  const heartbeats = await heartbeatSandboxes(60);
  // Dashboard keys are on hold for Vault; keep the original environment credential path.
  const key = await currentTopApiKey();
  const recovery = jcsdoConfig();
  const museConfig = await resolveMuse2ApiConfig().catch(() => null);
  const deps: WorkerDeps = {
    premium: premiumReady()
      ? { motionLink, submit: premiumSubmit, poll: (id, model) => premiumPoll(id, fetch, model) }
      : null,
    jcsdo: recovery ? createJcsdo(recovery) : null,
    muse2api: museConfig
      ? {
          createImageTask: (request) => createMuseImageTask(request, { config: museConfig }),
          pollImageTask: (id) => pollMuseImageTask(id, { config: museConfig }),
          createVideo: (request) => createMuseVideo(request, { config: museConfig }),
          pollVideo: (id) => pollMuseVideo(id, { config: museConfig }),
        }
      : null,
    store,
    inputs,
    topapi: key ? createTopApi({ apiKey: key }) : null,
    flowFor,
    media,
    now: () => new Date(),
    workerId: `w-${crypto.randomUUID()}`,
  };
  const report = await runTick(deps, 5);
  // Housekeeping: clear image inputs no job needs any more. Never blocks or fails a pass.
  await purgeAbandonedInputs().catch(() => console.error("[worker] input clean-up failed"));
  return { ...report, heartbeats };
}

export interface OwnProgress {
  /** The caller's own TopAPI jobs still in progress after this pass. */
  waiting: number;
  /** Jobs this pass took a step on. */
  advanced: number;
  /** When the next step is due, so the open app doesn't ask sooner than it needs to. */
  nextInMs: number | null;
}

/**
 * Moves the signed-in caller's own due TopAPI jobs one step, for when no background schedule is
 * set up. The owner comes from the verified session, never from the request. It takes no job
 * ids or addresses, never touches Flow2API or anyone else's work, and when nothing is due it
 * reads one small list and calls no provider.
 */
export async function advanceOwnJobs(userId: string): Promise<OwnProgress> {
  const active = () =>
    supabaseAdmin
      .from("jobs")
      .select("next_run_at")
      .eq("user_id", userId)
      .eq("provider", "topapi")
      .in("status", ["queued", "dispatching", "running"])
      .order("next_run_at")
      .limit(20);
  const before = must(await active(), "own jobs");
  if (before.length === 0) return { waiting: 0, advanced: 0, nextInMs: null };
  let advanced = 0;
  if (before.some((j) => Date.parse(j.next_run_at) <= Date.now())) {
    const key = await currentTopApiKey();
    const deps: WorkerDeps = {
      store,
      inputs,
      topapi: key ? createTopApi({ apiKey: key }) : null,
      // This path never claims Flow2API work, so it is given no way to reach a sandbox.
      flowFor: () => null,
      media,
      now: () => new Date(),
      workerId: `u-${crypto.randomUUID()}`,
    };
    advanced = (await runOwnerTick(deps, userId)).claimed;
  }
  const after = advanced > 0 ? must(await active(), "own jobs") : before;
  return {
    waiting: after.length,
    advanced,
    nextInMs: nextProgressWait(
      after.map((j) => j.next_run_at),
      Date.now(),
    ),
  };
}
