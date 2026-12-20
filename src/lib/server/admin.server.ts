// Operations logic. Every caller has already proven the admin role with the signed-in user's
// own client before reaching these helpers.
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { flowSandboxEnv } from "./env.server";
import { loadHeldKeyStatus, unavailableKeyAction, topApiConnected } from "./provider-keys.server";
import { heartbeatSandboxes, runWorkerOnce } from "./store.server";

function ok<T>(res: { data: T; error: { message: string } | null }): NonNullable<T> {
  if (res.error) throw new Error(res.error.message);
  return res.data as NonNullable<T>;
}

async function audit(actor: string, action: string, target: string, detail: Record<string, string | number | boolean | null> = {}) {
  ok(await supabaseAdmin.from("admin_audit_log").insert({ actor_id: actor, action, target, detail }));
}

function readStats(raw: unknown) {
  const rec = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const by = (rec["jobs_by_status"] && typeof rec["jobs_by_status"] === "object" ? rec["jobs_by_status"] : {}) as Record<string, unknown>;
  return {
    jobs24h: Number(rec["jobs_24h"] ?? 0),
    ledgerDrift: Number(rec["ledger_drift"] ?? 0),
    creditsOutstanding: Number(rec["credits_outstanding"] ?? 0),
    byStatus: Object.entries(by).map(([status, count]) => ({ status, count: Number(count) })),
  };
}

export async function loadDashboard() {
  const db = supabaseAdmin;
  const [stats, settings, pending, reviewed, sandboxes, leases, models, plans, review, recent, log, methods, blockers, topapiConnected] = await Promise.all([
    db.rpc("admin_stats"),
    db.from("app_settings").select("*").single(),
    db.from("payment_orders").select("*").eq("status", "pending").order("created_at").limit(100),
    db.from("payment_orders").select("*").in("status", ["approved", "rejected"]).order("reviewed_at", { ascending: false }).limit(15),
    db.from("sandboxes").select("*").order("alias"),
    db.from("sandbox_leases").select("sandbox_id").is("released_at", null).gt("expires_at", new Date().toISOString()),
    db.from("model_prices").select("model_key, kind, provider, label, credits, active").order("sort"),
    db.from("plans").select("id, name, kind, credits, price_mmk, price_mmk_confirmed, period_days, active").order("sort"),
    db
      .from("jobs")
      .select("id, user_id, kind, model_label, status, dispatch_state, error_code, error_message, provider_job_id, credits, created_at")
      .eq("status", "needs_review")
      .order("created_at")
      .limit(50),
    db.from("jobs").select("id, user_id, kind, model_label, status, credits, error_code, created_at").order("created_at", { ascending: false }).limit(25),
    db.from("admin_audit_log").select("id, actor_id, action, target, created_at").order("id", { ascending: false }).limit(25),
    db.from("payment_methods").select("key, label, account_name, account_number, enabled").order("sort"),
    db.rpc("payments_live_blockers"),
    topApiConnected(),
  ]);
  const live = new Map<string, number>();
  for (const l of ok(leases)) live.set(l.sandbox_id, (live.get(l.sandbox_id) ?? 0) + 1);
  const s = ok(settings);
  return {
    stats: readStats(ok(stats)),
    settings: {
      image_generation_enabled: s.image_generation_enabled,
      video_generation_enabled: s.video_generation_enabled,
      topapi_video_enabled: s.topapi_video_enabled,
      commercial_terms_verified: s.commercial_terms_verified,
      max_active_jobs_per_user: s.max_active_jobs_per_user,
      max_jobs_per_minute: s.max_jobs_per_minute,
      max_batch_size: s.max_batch_size,
    },
    // One key serves TopAPI images and TopAPI video.
    imageProviderConnected: topapiConnected,
    flowSandboxReady: ok(sandboxes).some((sb) => sb.status === "active" && sb.health === "healthy" && !!sb.last_ok_at && Date.now() - new Date(sb.last_ok_at).getTime() < 5 * 60_000),
    payments: { mode: s.payments_mode === "live" ? ("live" as const) : ("test" as const), blockers: ok(blockers) },
    paymentMethods: ok(methods),
    pendingOrders: ok(pending),
    reviewedOrders: ok(reviewed),
    sandboxes: ok(sandboxes).map((sb) => ({
      id: sb.id,
      alias: sb.alias,
      env_key: sb.env_key,
      status: sb.status,
      max_concurrency: sb.max_concurrency,
      daily_job_budget: sb.daily_job_budget,
      health: sb.health,
      last_heartbeat_at: sb.last_heartbeat_at,
      last_error: sb.last_error,
      consecutive_failures: sb.consecutive_failures,
      models: Array.isArray(sb.models) ? sb.models.filter((m): m is string => typeof m === "string") : [],
      notes: sb.notes,
      live: live.get(sb.id) ?? 0,
      // Only whether the server env for this alias exists. The URL and key are never returned.
      configured: flowSandboxEnv(sb.env_key) !== null,
    })),
    models: ok(models),
    plans: ok(plans),
    reviewJobs: ok(review),
    recentJobs: ok(recent),
    audit: ok(log),
  };
}

export async function reviewOrder(adminId: string, orderId: string, approve: boolean, note: string) {
  const res = ok(await supabaseAdmin.rpc("review_payment_order", { _order: orderId, _admin: adminId, _approve: approve, _note: note }));
  const rec = (res ?? {}) as Record<string, unknown>;
  return rec["ok"] === true ? { ok: true as const } : { ok: false as const, code: typeof rec["code"] === "string" ? rec["code"] : "failed" };
}

export interface SandboxInput {
  id?: string | undefined;
  alias: string;
  envKey: string;
  maxConcurrency: number;
  dailyJobBudget: number | null;
  notes: string;
}
export async function saveSandbox(adminId: string, input: SandboxInput) {
  const row = {
    alias: input.alias,
    env_key: input.envKey,
    max_concurrency: input.maxConcurrency,
    daily_job_budget: input.dailyJobBudget,
    notes: input.notes,
  };
  const res = input.id
    ? await supabaseAdmin.from("sandboxes").update(row).eq("id", input.id)
    : await supabaseAdmin.from("sandboxes").insert(row); // new sandboxes start offline
  if (res.error) return { ok: false as const, message: res.error.code === "23505" ? "That alias or env key is already used" : "Could not save the sandbox" };
  await audit(adminId, input.id ? "sandbox.update" : "sandbox.create", input.alias, { max_concurrency: input.maxConcurrency });
  return { ok: true as const };
}

export async function setSandboxStatus(adminId: string, id: string, status: "active" | "draining" | "offline") {
  // Going active clears old health so it must pass a fresh health check before it gets any job.
  const patch = status === "active" ? { status, health: "unknown", last_ok_at: null, consecutive_failures: 0 } : { status };
  ok(await supabaseAdmin.from("sandboxes").update(patch).eq("id", id));
  await audit(adminId, "sandbox.status", id, { status });
  if (status === "active") await heartbeatSandboxes(null, [id]);
}

export async function checkSandbox(id: string) {
  await heartbeatSandboxes(null, [id]);
}

export async function updateSettings(adminId: string, patch: Record<string, boolean | number>) {
  ok(await supabaseAdmin.from("app_settings").update({ ...patch, updated_at: new Date().toISOString(), updated_by: adminId }).eq("id", true));
  await audit(adminId, "settings.update", "app_settings", patch);
}

export async function updateModel(adminId: string, modelKey: string, credits: number, active: boolean) {
  ok(await supabaseAdmin.from("model_prices").update({ credits, active }).eq("model_key", modelKey));
  await audit(adminId, "model.update", modelKey, { credits, active });
}

const LIVE_GUARD = "Live payments are on and need this. Switch payments back to test mode first.";

export async function updatePlan(adminId: string, id: string, credits: number, priceMmk: number, confirmed: boolean, active: boolean) {
  const price_mmk_confirmed = confirmed && priceMmk > 0;
  const res = await supabaseAdmin.from("plans").update({ credits, price_mmk: priceMmk, price_mmk_confirmed, active }).eq("id", id);
  if (res.error) return { ok: false as const, message: res.error.code === "FS001" ? LIVE_GUARD : "The plan could not be saved" };
  await audit(adminId, "plan.update", id, { credits, price_mmk: priceMmk, price_mmk_confirmed, active });
  return { ok: true as const };
}

function result(raw: unknown) {
  const rec = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const blockers = Array.isArray(rec["blockers"]) ? rec["blockers"].filter((b): b is string => typeof b === "string") : [];
  return rec["ok"] === true
    ? { ok: true as const }
    : { ok: false as const, code: typeof rec["code"] === "string" ? rec["code"] : "failed", blockers };
}

/** Recipient details are written by a database function that also keeps the live-mode guard. */
export async function savePaymentMethod(adminId: string, key: string, name: string, number: string, enabled: boolean) {
  return result(ok(await supabaseAdmin.rpc("save_payment_method", { _admin: adminId, _key: key, _name: name, _number: number, _enabled: enabled })));
}

export async function setPaymentsMode(adminId: string, mode: "test" | "live") {
  return result(ok(await supabaseAdmin.rpc("set_payments_mode", { _admin: adminId, _mode: mode })));
}

/** Held jobs are never resent. An admin either returns the credits or asks the provider again for status. */
export async function resolveJob(adminId: string, jobId: string, action: "refund" | "recheck") {
  if (action === "refund") {
    const { data: job } = await supabaseAdmin.from("jobs").select("status").eq("id", jobId).maybeSingle();
    if (job?.status !== "needs_review") return { ok: false as const, message: "This job is no longer held" };
    ok(await supabaseAdmin.rpc("finalize_job", { _job: jobId, _outcome: "failed", _error_code: "refunded_by_operator", _error_message: "Closed by an operator. Credits returned." }));
  } else {
    const rows = ok(
      await supabaseAdmin
        .from("jobs")
        .update({ status: "running", next_run_at: new Date().toISOString(), attempts: 0, dispatched_at: new Date().toISOString() })
        .eq("id", jobId)
        .eq("status", "needs_review")
        .eq("provider", "topapi") // TopAPI images and video are polled by job id; Flow2API has nothing to ask
        .not("provider_job_id", "is", null)
        .select("id"),
    );
    if (rows.length === 0) return { ok: false as const, message: "Only TopAPI jobs with a provider job id can be checked again" };
  }
  await audit(adminId, `job.${action}`, jobId);
  return { ok: true as const };
}

export async function runWorker(adminId: string) {
  const report = await runWorkerOnce();
  await audit(adminId, "worker.run", "manual", { claimed: report.claimed });
  return report;
}

// ───────────── API keys ─────────────
// The caller has already proven the admin role; the database routines check it again on writes.

export async function loadApiKeys() {
  return { topapi: loadHeldKeyStatus() };
}
export async function saveTopApiKey(_adminId: string, _key: string, _allowPending: boolean) {
  return unavailableKeyAction();
}
export async function testTopApiKey(_adminId: string) {
  return unavailableKeyAction();
}
export async function removeTopApiKey(_adminId: string, _allowPending: boolean) {
  return unavailableKeyAction();
}
