import { invalidatePublicCatalog } from "./catalog-cache.server";
import type { z } from "zod";
import type { modelPriceInput } from "../model-pricing";
import { pricingClient } from "./pricing.server";
// Operations logic. Every caller has already proven the admin role with the signed-in user's
// own client before reaching these helpers.
import type { SupabaseClient } from "@supabase/supabase-js";
import { supabaseAdmin } from "@/integrations/supabase/client.server";

// The Lovable-managed generated schema may lag the manually applied test-only RPCs.
// Keep the runtime client trusted while those definitions are regenerated upstream.
const db = supabaseAdmin as unknown as SupabaseClient;
import { flowSandboxEnv } from "./env.server";
import { loadHeldKeyStatus, unavailableKeyAction, topApiConnected } from "./provider-keys.server";
import { heartbeatSandboxes, runWorkerOnce } from "./store.server";
import { vaultStatuses } from "./vault-secrets.server";

function ok<T>(res: { data: T; error: { message: string } | null }): NonNullable<T> {
  if (res.error) throw new Error(res.error.message);
  return res.data as NonNullable<T>;
}

async function audit(
  actor: string,
  action: string,
  target: string,
  detail: Record<string, string | number | boolean | null> = {},
) {
  ok(
    await supabaseAdmin.from("admin_audit_log").insert({ actor_id: actor, action, target, detail }),
  );
}

function readStats(raw: unknown) {
  const rec = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const by = (
    rec["jobs_by_status"] && typeof rec["jobs_by_status"] === "object" ? rec["jobs_by_status"] : {}
  ) as Record<string, unknown>;
  return {
    jobs24h: Number(rec["jobs_24h"] ?? 0),
    ledgerDrift: Number(rec["ledger_drift"] ?? 0),
    creditsOutstanding: Number(rec["credits_outstanding"] ?? 0),
    byStatus: Object.entries(by).map(([status, count]) => ({ status, count: Number(count) })),
  };
}

export async function loadDashboard() {
  const db = supabaseAdmin;
  const [
    stats,
    settings,
    pending,
    reviewed,
    sandboxes,
    leases,
    models,
    plans,
    review,
    recent,
    log,
    methods,
    blockers,
    topapiConnected,
  ] = await Promise.all([
    db.rpc("admin_stats"),
    db.from("app_settings").select("*").single(),
    db.from("payment_orders").select("*").eq("status", "pending").order("created_at").limit(100),
    db
      .from("payment_orders")
      .select("*")
      .in("status", ["approved", "rejected"])
      .order("reviewed_at", { ascending: false })
      .limit(15),
    db.from("sandboxes").select("*").order("alias"),
    db
      .from("sandbox_leases")
      .select("sandbox_id")
      .is("released_at", null)
      .gt("expires_at", new Date().toISOString()),
    pricingClient(db)
      .from("model_prices")
      .select("model_key, kind, provider, label, credits, active, video_rates")
      .order("sort"),
    db
      .from("plans")
      .select("id, name, kind, credits, price_mmk, price_mmk_confirmed, period_days, active")
      .order("sort"),
    db
      .from("jobs")
      .select(
        "id, user_id, kind, model_label, status, dispatch_state, error_code, error_message, provider_job_id, credits, created_at",
      )
      .eq("status", "needs_review")
      .order("created_at")
      .limit(50),
    db
      .from("jobs")
      .select("id, user_id, kind, model_label, status, credits, error_code, created_at")
      .order("created_at", { ascending: false })
      .limit(25),
    db
      .from("admin_audit_log")
      .select("id, actor_id, action, target, created_at")
      .order("id", { ascending: false })
      .limit(25),
    db
      .from("payment_methods")
      .select("key, label, account_name, account_number, enabled")
      .order("sort"),
    db.rpc("payments_live_blockers"),
    topApiConnected(),
  ]);
  const live = new Map<string, number>();
  for (const l of ok(leases)) live.set(l.sandbox_id, (live.get(l.sandbox_id) ?? 0) + 1);
  const s = ok(settings);
  const settingsRecord = s as Record<string, unknown>;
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
    flowSandboxReady: ok(sandboxes).some(
      (sb) =>
        sb.status === "active" &&
        sb.health === "healthy" &&
        !!sb.last_ok_at &&
        Date.now() - new Date(sb.last_ok_at).getTime() < 5 * 60_000,
    ),
    payments: {
      mode: s.payments_mode === "live" ? ("live" as const) : ("test" as const),
      blockers: ok(blockers),
      chatPurchase: {
        enabled: settingsRecord["chat_purchase_enabled"] === true,
        telegram:
          typeof settingsRecord["telegram_purchase_url"] === "string"
            ? settingsRecord["telegram_purchase_url"]
            : "",
        messenger:
          typeof settingsRecord["messenger_purchase_url"] === "string"
            ? settingsRecord["messenger_purchase_url"]
            : "",
      },
    },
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
      models: Array.isArray(sb.models)
        ? sb.models.filter((m): m is string => typeof m === "string")
        : [],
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

export async function reviewOrder(
  adminId: string,
  orderId: string,
  approve: boolean,
  note: string,
) {
  const res = ok(
    await supabaseAdmin.rpc("review_payment_order", {
      _order: orderId,
      _admin: adminId,
      _approve: approve,
      _note: note,
    }),
  );
  const rec = (res ?? {}) as Record<string, unknown>;
  return rec["ok"] === true
    ? { ok: true as const }
    : { ok: false as const, code: typeof rec["code"] === "string" ? rec["code"] : "failed" };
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
  if (res.error)
    return {
      ok: false as const,
      message:
        res.error.code === "23505"
          ? "That alias or env key is already used"
          : "Could not save the sandbox",
    };
  await audit(adminId, input.id ? "sandbox.update" : "sandbox.create", input.alias, {
    max_concurrency: input.maxConcurrency,
  });
  return { ok: true as const };
}

export async function setSandboxStatus(
  adminId: string,
  id: string,
  status: "active" | "draining" | "offline",
) {
  // Going active clears old health so it must pass a fresh health check before it gets any job.
  const patch =
    status === "active"
      ? { status, health: "unknown", last_ok_at: null, consecutive_failures: 0 }
      : { status };
  ok(await supabaseAdmin.from("sandboxes").update(patch).eq("id", id));
  await audit(adminId, "sandbox.status", id, { status });
  if (status === "active") await heartbeatSandboxes(null, [id]);
}

export async function checkSandbox(id: string) {
  await heartbeatSandboxes(null, [id]);
}

export async function updateSettings(adminId: string, patch: Record<string, boolean | number>) {
  ok(
    await supabaseAdmin
      .from("app_settings")
      .update({ ...patch, updated_at: new Date().toISOString(), updated_by: adminId })
      .eq("id", true),
  );
  await audit(adminId, "settings.update", "app_settings", patch);
}

export async function updateModel(adminId: string, input: z.infer<typeof modelPriceInput>) {
  const { modelKey, active, credits, videoRates } = input;
  if (!videoRates && credits === undefined) throw new Error("Missing model price");
  const patch = credits !== undefined ? { credits, active } : { video_rates: videoRates!, active };
  ok(
    await pricingClient(supabaseAdmin)
      .from("model_prices")
      .update(patch)
      .eq("model_key", modelKey)
      .select("model_key")
      .single(),
  );
  invalidatePublicCatalog();
  await audit(
    adminId,
    "model.update",
    modelKey,
    videoRates ? { ...videoRates, active } : { credits: credits!, active },
  );
}

const LIVE_GUARD = "Live payments are on and need this. Switch payments back to test mode first.";

export async function updatePlan(
  adminId: string,
  id: string,
  credits: number,
  priceMmk: number,
  confirmed: boolean,
  active: boolean,
) {
  const price_mmk_confirmed = confirmed && priceMmk > 0;
  const res = await supabaseAdmin
    .from("plans")
    .update({ credits, price_mmk: priceMmk, price_mmk_confirmed, active })
    .eq("id", id);
  if (res.error)
    return {
      ok: false as const,
      message: res.error.code === "FS001" ? LIVE_GUARD : "The plan could not be saved",
    };
  await audit(adminId, "plan.update", id, {
    credits,
    price_mmk: priceMmk,
    price_mmk_confirmed,
    active,
  });
  return { ok: true as const };
}

function result(raw: unknown) {
  const rec = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const blockers = Array.isArray(rec["blockers"])
    ? rec["blockers"].filter((b): b is string => typeof b === "string")
    : [];
  return rec["ok"] === true
    ? { ok: true as const }
    : {
        ok: false as const,
        code: typeof rec["code"] === "string" ? rec["code"] : "failed",
        blockers,
      };
}

/** Recipient details are written by a database function that also keeps the live-mode guard. */
export async function savePaymentMethod(
  adminId: string,
  key: string,
  name: string,
  number: string,
  enabled: boolean,
) {
  return result(
    ok(
      await supabaseAdmin.rpc("save_payment_method", {
        _admin: adminId,
        _key: key,
        _name: name,
        _number: number,
        _enabled: enabled,
      }),
    ),
  );
}

export async function setPaymentsMode(adminId: string, mode: "test" | "live") {
  return result(ok(await supabaseAdmin.rpc("set_payments_mode", { _admin: adminId, _mode: mode })));
}

/** Held jobs are never resent. An admin either returns the credits or asks the provider again for status. */
export async function resolveJob(adminId: string, jobId: string, action: "refund" | "recheck") {
  if (action === "refund") {
    const { data: job } = await supabaseAdmin
      .from("jobs")
      .select("status")
      .eq("id", jobId)
      .maybeSingle();
    if (job?.status !== "needs_review")
      return { ok: false as const, message: "This job is no longer held" };
    ok(
      await supabaseAdmin.rpc("finalize_job", {
        _job: jobId,
        _outcome: "failed",
        _error_code: "refunded_by_operator",
        _error_message: "Closed by an operator. Credits returned.",
      }),
    );
  } else {
    const rows = ok(
      await supabaseAdmin
        .from("jobs")
        .update({
          status: "running",
          next_run_at: new Date().toISOString(),
          attempts: 0,
          dispatched_at: new Date().toISOString(),
        })
        .eq("id", jobId)
        .eq("status", "needs_review")
        .eq("provider", "topapi") // TopAPI images and video are polled by job id; Flow2API has nothing to ask
        .not("provider_job_id", "is", null)
        .select("id"),
    );
    if (rows.length === 0)
      return {
        ok: false as const,
        message: "Only TopAPI jobs with a provider job id can be checked again",
      };
  }
  await audit(adminId, `job.${action}`, jobId);
  return { ok: true as const };
}

export async function runWorker(adminId: string) {
  const report = await runWorkerOnce();
  await audit(adminId, "worker.run", "manual", { claimed: report.claimed });
  return report;
}

// ───────────── User management and redeem codes ─────────────
type RpcActionResult = {
  ok: boolean;
  code?: string;
  status?: string;
  role?: string;
  balance?: number;
  ledger_entry_id?: number;
  free_images?: number;
  free_videos?: number;
};

type UserListResult = {
  ok: boolean;
  code?: string;
  users: Array<{
    user_id: string;
    email: string;
    role: string;
    status: string;
    balance: number;
    free_images: number;
    free_videos: number;
    total_jobs: number;
    created_at: string;
    last_active: string | null;
  }>;
  total: number;
  page: number;
  page_size: number;
};

type UserDetailResult = {
  ok: boolean;
  code?: string;
  user: Record<string, string | number | null>;
  wallet: Record<string, string | number | null>;
  jobs: Array<Record<string, string | number | null>>;
  orders: Array<Record<string, string | number | null>>;
  ledger: Array<Record<string, string | number | null>>;
  redemptions: Array<Record<string, string | number | null>>;
};

type RedeemCodesResult = {
  ok: boolean;
  code?: string;
  codes?: Array<{
    code: string;
    credits: number;
    max_uses: number;
    expires_at: string | null;
    channel: string | null;
    note: string | null;
  }>;
};

function rpcResult<T>(raw: unknown): T {
  return (raw && typeof raw === "object" ? raw : {}) as T;
}

function safeRedeemCodeSearch(value: string): string {
  return value
    .trim()
    .replace(/[^\p{L}\p{N}@._+\- ]/gu, " ")
    .replace(/\s+/g, " ")
    .slice(0, 120);
}

export type UserListInput = {
  search?: string | undefined;
  filter?: "all" | "active" | "suspended" | "operators" | undefined;
  sort?: "created_at" | "balance" | "last_active" | undefined;
  page?: number | undefined;
  pageSize?: number | undefined;
};

export async function loadUsers(adminId: string, input: UserListInput = {}) {
  const res = await db.rpc("admin_list_users", {
    _actor: adminId,
    _search: input.search ?? "",
    _filter: input.filter ?? "all",
    _sort: input.sort ?? "created_at",
    _page: input.page ?? 1,
    _page_size: input.pageSize ?? 25,
  });
  if (res.error) throw new Error("Could not load users");
  const out = rpcResult<UserListResult>(res.data);
  if (out["ok"] !== true)
    throw new Error(out["code"] === "forbidden" ? "Forbidden: admin only" : "Could not load users");
  return out;
}

export async function loadUserDetail(adminId: string, userId: string) {
  const res = await db.rpc("admin_user_detail", { _actor: adminId, _user: userId });
  if (res.error) throw new Error("Could not load user details");
  const out = rpcResult<UserDetailResult>(res.data);
  if (out["ok"] !== true)
    throw new Error(out["code"] === "not_found" ? "User not found" : "Could not load user details");
  return out;
}

export async function adjustUserCredits(
  adminId: string,
  userId: string,
  delta: number,
  reason: string,
) {
  const res = await db.rpc("admin_adjust_credits", {
    _actor: adminId,
    _user: userId,
    _delta: delta,
    _reason: reason,
  });
  if (res.error) throw new Error("Could not adjust credits");
  return rpcResult<RpcActionResult>(res.data);
}

export async function setUserStatus(
  adminId: string,
  userId: string,
  action: "suspend" | "unsuspend",
  reason: string,
) {
  const res = await db.rpc("admin_set_user_status", {
    _actor: adminId,
    _user: userId,
    _action: action,
    _reason: reason,
  });
  if (res.error) throw new Error("Could not update user status");
  return rpcResult<RpcActionResult>(res.data);
}

export async function setUserRole(adminId: string, userId: string, role: "admin" | "user") {
  const res = await db.rpc("admin_set_user_role", { _actor: adminId, _user: userId, _role: role });
  if (res.error) throw new Error("Could not update user role");
  return rpcResult<RpcActionResult>(res.data);
}

export async function setUserLimits(
  adminId: string,
  userId: string,
  maxConcurrent: number | null,
  maxPerMinute: number | null,
) {
  const res = await db.rpc("admin_set_user_limits", {
    _actor: adminId,
    _user: userId,
    _max_concurrent: maxConcurrent,
    _max_per_minute: maxPerMinute,
  });
  if (res.error) throw new Error("Could not update user limits");
  return rpcResult<RpcActionResult>(res.data);
}

export async function setFreeOutputs(
  adminId: string,
  userId: string,
  freeImages: number,
  freeVideos: number,
  reason: string,
) {
  const res = await db.rpc("admin_set_free_outputs", {
    _actor: adminId,
    _user: userId,
    _free_images: freeImages,
    _free_videos: freeVideos,
    _reason: reason,
  });
  if (res.error) throw new Error("Could not update free outputs");
  return rpcResult<RpcActionResult>(res.data);
}

export async function loadRedeemCodes(_adminId: string, search = "", status = "all") {
  let query = db
    .from("redeem_codes")
    .select(
      "id, code, credits, max_uses, used_count, expires_at, status, channel, note, created_at, revoked_at",
    )
    .order("created_at", { ascending: false })
    .limit(500);
  const safeSearch = safeRedeemCodeSearch(search);
  if (safeSearch) query = query.or(`code.ilike.%${safeSearch}%,note.ilike.%${safeSearch}%`);
  if (status === "active" || status === "revoked") query = query.eq("status", status);
  const res = await query;
  if (res.error) throw new Error("Could not load redeem codes");
  return res.data as Array<{
    id: string;
    code: string;
    credits: number;
    max_uses: number;
    used_count: number;
    expires_at: string | null;
    status: string;
    channel: string | null;
    note: string | null;
    created_at: string;
    revoked_at: string | null;
  }>;
}

export async function createRedeemCodes(
  adminId: string,
  credits: number,
  quantity: number,
  maxUses: number,
  expiresAt: string | null,
  channel: string | null,
  note: string | null,
) {
  const args = {
    _actor: adminId,
    _credits: credits,
    _quantity: quantity,
    _max_uses: maxUses,
    ...(expiresAt === null ? {} : { _expires_at: expiresAt }),
    ...(channel === null ? {} : { _channel: channel }),
    ...(note === null ? {} : { _note: note }),
  };
  const res = await db.rpc("admin_create_redeem_codes", args);
  if (res.error) throw new Error("Could not create redeem codes");
  return rpcResult<RedeemCodesResult>(res.data);
}

export async function revokeRedeemCode(adminId: string, code: string) {
  const res = await db.rpc("admin_revoke_redeem_code", { _actor: adminId, _code: code });
  if (res.error) throw new Error("Could not revoke redeem code");
  return rpcResult<RpcActionResult>(res.data);
}

export async function updateChatPurchaseSettings(
  adminId: string,
  enabled: boolean,
  telegram: string,
  messenger: string,
) {
  const res = await db.rpc("admin_update_chat_purchase_settings", {
    _actor: adminId,
    _enabled: enabled,
    _telegram: telegram,
    _messenger: messenger,
  });
  if (res.error) throw new Error("Could not save chat purchase settings");
  return rpcResult<RpcActionResult>(res.data);
}

// ───────────── API keys ─────────────
// The caller has already proven the admin role; the database routines check it again on writes.

export async function loadApiKeys() {
  try {
    return { topapi: loadHeldKeyStatus(), vault: await vaultStatuses() };
  } catch {
    return { topapi: loadHeldKeyStatus() };
  }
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

export async function audioProviderMetadata() {
  const { vaultRpc } = await import("./vault-rpc.server");
  const row = await vaultRpc("get_audio_provider_secret", {});
  if (!row) return null;
  const clean = (value: unknown) => {
    const x = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
    return {
      enabled: x["enabled"] === true,
      configured: x["configured"] === true,
      defaultVoiceId: typeof x["default_voice_id"] === "string" ? x["default_voice_id"] : "",
      defaultModelId:
        typeof x["default_model_id"] === "string" ? x["default_model_id"] : "eleven_v3",
      defaultModel: typeof x["default_model"] === "string" ? x["default_model"] : "v6-mini",
    };
  };
  return {
    version: Number(row["version"] ?? 0),
    musicPrimary: row["music_primary"] === "topapi" ? "topapi" : "mysandbox_suno",
    musicFallbackEnabled: row["music_fallback_enabled"] !== false,
    vibi: clean(row["vibi"]),
    mysandboxSuno: clean(row["mysandbox_suno"]),
  };
}
export async function audioProviderAction(
  actor: string,
  input: {
    action: "save" | "settings" | "remove" | "test";
    provider: "vibi" | "mysandbox_suno";
    version: number;
    key?: string | undefined;
    enabled?: boolean | undefined;
    voice?: string | undefined;
    model?: string | undefined;
    musicPrimary?: "vibi" | "mysandbox_suno" | "topapi" | undefined;
    fallback?: boolean | undefined;
  },
) {
  const { vaultChange, vaultRpc } = await import("./vault-rpc.server");
  const { createVibiTts } = await import("./vibi-tts.server");
  const { createMySandboxSuno } = await import("./mysandbox-suno.server");
  if (input.action === "test") {
    const r = await vaultRpc("get_audio_provider_secret", {});
    const obj = r?.[input.provider] as Record<string, unknown> | undefined;
    const key = input.key ?? (typeof obj?.["secret"] === "string" ? obj["secret"] : "");
    if (!key) return { ok: false, code: "missing" };
    const ok =
      input.provider === "vibi"
        ? await createVibiTts({ apiKey: key }).test()
        : await createMySandboxSuno({ apiKey: key }).test();
    return { ok, code: ok ? undefined : "unavailable" };
  }
  if (input.action === "remove")
    return vaultChange("remove_audio_provider_secret", {
      _actor: actor,
      _provider: input.provider,
      _version: input.version,
    });
  const args = {
    _actor: actor,
    _provider: input.provider,
    _enabled: input.enabled ?? false,
    _voice: input.voice ?? "",
    _model: input.model ?? (input.provider === "vibi" ? "eleven_v3" : "v6-mini"),
    _version: input.version,
  };
  if (input.action === "save") {
    return vaultChange("save_audio_provider_secret", {
      ...args,
      _secret: (input.key ?? "").trim(),
    });
  }
  return vaultChange("update_audio_provider_settings", {
    ...args,
    _music_primary: input.musicPrimary ?? "mysandbox_suno",
    _fallback: input.fallback ?? true,
  });
}

export async function listAdminVibiCatalog(input: {
  apiKey?: string | undefined;
  search?: string | undefined;
  refresh?: boolean | undefined;
}) {
  try {
    const { catalog, voiceSettings } = await import("./voice-catalog.server");
    const settings = input.apiKey ? { apiKey: input.apiKey, version: null } : await voiceSettings();
    if (!settings.apiKey) return { ok: false as const, code: "missing" };
    const client = catalog(settings, input.search, input.refresh);
    const [models, voices] = await Promise.all([client.models(), client.voices()]);
    return { ok: true as const, models, voices };
  } catch {
    return { ok: false as const, code: "unavailable" };
  }
}
