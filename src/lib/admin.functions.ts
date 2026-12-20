import { createServerFn } from "@tanstack/react-start";
import { setResponseHeader } from "@tanstack/react-start/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import type { Database } from "@/integrations/supabase/types";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import {
  checkSandbox,
  loadApiKeys,
  loadDashboard,
  removeTopApiKey,
  resolveJob,
  reviewOrder,
  runWorker,
  savePaymentMethod,
  saveSandbox,
  saveTopApiKey,
  setPaymentsMode,
  setSandboxStatus,
  testTopApiKey,
  updateModel,
  updatePlan,
  updateSettings,
} from "./server/admin.server";
import { PAYMENT_METHOD_KEYS } from "./payments";
import { proofLink } from "./server/payments.server";

type Ctx = { supabase: SupabaseClient<Database>; userId: string };

/** The role is checked with the caller's own session, never with the service client. */
async function requireAdmin(context: Ctx): Promise<string> {
  const { data } = await context.supabase.rpc("has_role", { _user_id: context.userId, _role: "admin" });
  if (data !== true) throw new Error("Forbidden: admin only");
  return context.userId;
}

export const getDashboard = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await requireAdmin(context);
    return loadDashboard();
  });

export const reviewOrderFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ orderId: z.string().uuid(), approve: z.boolean(), note: z.string().trim().max(300) }).parse(d))
  .handler(async ({ data, context }) => reviewOrder(await requireAdmin(context), data.orderId, data.approve, data.note));

const sandboxSchema = z.object({
  id: z.string().uuid().optional(),
  alias: z.string().regex(/^[a-z0-9][a-z0-9-]{1,30}$/),
  envKey: z.string().regex(/^[A-Z0-9_]{1,32}$/),
  maxConcurrency: z.number().int().min(1).max(50),
  dailyJobBudget: z.number().int().min(1).max(100000).nullable(),
  notes: z.string().trim().max(300),
});
export const saveSandboxFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => sandboxSchema.parse(d))
  .handler(async ({ data, context }) => saveSandbox(await requireAdmin(context), data));

export const setSandboxStatusFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ id: z.string().uuid(), status: z.enum(["active", "draining", "offline"]) }).parse(d))
  .handler(async ({ data, context }) => {
    await setSandboxStatus(await requireAdmin(context), data.id, data.status);
    return { ok: true };
  });

export const checkSandboxFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ id: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    await requireAdmin(context);
    await checkSandbox(data.id);
    return { ok: true };
  });

const settingsSchema = z
  .object({
    image_generation_enabled: z.boolean(),
    video_generation_enabled: z.boolean(),
    topapi_video_enabled: z.boolean(),
    commercial_terms_verified: z.boolean(),
    max_active_jobs_per_user: z.number().int().min(1).max(100),
    max_jobs_per_minute: z.number().int().min(1).max(600),
    max_batch_size: z.number().int().min(1).max(50),
  })
  .partial();
export const updateSettingsFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => settingsSchema.parse(d))
  .handler(async ({ data, context }) => {
    const patch: Record<string, boolean | number> = {};
    for (const [k, v] of Object.entries(data)) if (v !== undefined) patch[k] = v;
    await updateSettings(await requireAdmin(context), patch);
    return { ok: true };
  });

export const updateModelFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ modelKey: z.string().max(64), credits: z.number().int().min(1).max(100000), active: z.boolean() }).parse(d))
  .handler(async ({ data, context }) => {
    await updateModel(await requireAdmin(context), data.modelKey, data.credits, data.active);
    return { ok: true };
  });

export const updatePlanFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z
      .object({
        id: z.string().uuid(),
        credits: z.number().int().min(1).max(1000000),
        priceMmk: z.number().int().min(0).max(100000000),
        confirmed: z.boolean(),
        active: z.boolean(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => updatePlan(await requireAdmin(context), data.id, data.credits, data.priceMmk, data.confirmed, data.active));

export const savePaymentMethodFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z
      .object({
        key: z.enum(PAYMENT_METHOD_KEYS),
        accountName: z.string().trim().max(80),
        accountNumber: z.string().trim().max(40),
        enabled: z.boolean(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => savePaymentMethod(await requireAdmin(context), data.key, data.accountName, data.accountNumber, data.enabled));

export const setPaymentsModeFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ mode: z.enum(["test", "live"]) }).parse(d))
  .handler(async ({ data, context }) => setPaymentsMode(await requireAdmin(context), data.mode));

/** A link to any order's receipt, for operators only, that stops working after a minute. */
export const getOrderProofLink = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ orderId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    await requireAdmin(context);
    return { url: await proofLink(data.orderId, null) };
  });

export const resolveJobFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ jobId: z.string().uuid(), action: z.enum(["refund", "recheck"]) }).parse(d))
  .handler(async ({ data, context }) => resolveJob(await requireAdmin(context), data.jobId, data.action));

export const runWorkerFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => runWorker(await requireAdmin(context)));

// ───────────── API keys ─────────────

/** Where the TopAPI key comes from and when it changed. Never the key itself. */
export const getApiKeys = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    setResponseHeader("Cache-Control", "private, no-store");
    await requireAdmin(context);
    return loadApiKeys();
  });

/** A rejected input is never echoed back: the error carries no part of what was sent. */
function keyInput(d: unknown): { key: string; allowPending: boolean } {
  const parsed = z.object({ key: z.string().max(2048), allowPending: z.boolean() }).safeParse(d);
  if (!parsed.success) throw new Error("Invalid request");
  return { key: parsed.data.key.trim(), allowPending: parsed.data.allowPending };
}

/** POST only, so the key travels in the request body and never in an address. */
export const saveTopApiKeyFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(keyInput)
  .handler(async ({ data, context }) => {
    setResponseHeader("Cache-Control", "private, no-store");
    return saveTopApiKey(await requireAdmin(context), data.key, data.allowPending);
  });

export const testTopApiKeyFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    setResponseHeader("Cache-Control", "private, no-store");
    return testTopApiKey(await requireAdmin(context));
  });

export const removeTopApiKeyFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ allowPending: z.boolean() }).parse(d))
  .handler(async ({ data, context }) => {
    setResponseHeader("Cache-Control", "private, no-store");
    return removeTopApiKey(await requireAdmin(context), data.allowPending);
  });
