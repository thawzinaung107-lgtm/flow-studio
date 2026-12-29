import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import {
  ASPECT_RATIOS,
  MAX_VOICE_DESCRIPTION,
  TOPAPI_VOICES,
  walletAllowance,
  customerText,
  customerLedgerNote,
  customerModelLabel,
} from "./catalog";
import { inputLinks, removeInput, uploadInput } from "./server/inputs.server";
import { cancelJob, submitJobs } from "./server/jobs.server";
import { IMAGE_MODES } from "./video-inputs";
import { PAYMENT_METHOD_KEYS } from "./payments";
import {
  cancelOrder,
  createTransferOrder,
  orderInstructions,
  proofLink,
  submitProof,
} from "./server/payments.server";
import { loadCatalog } from "./server/public.server";
import { listProviderTests, mediaDownloadLink, mediaLinks } from "./server/media-store.server";

const JOB_COLUMNS =
  "id, batch_key, kind, model_key, model_label, prompt, aspect_ratio, credits, status, error_code, error_message, result_path, result_mime, result_bytes, created_at, updated_at, finished_at";

/** Public: models, current prices and whether generation is switched on. No private data. */
export const getCatalog = createServerFn({ method: "GET" }).handler(async () => loadCatalog());

export const getAccount = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const [wallet, admin] = await Promise.all([
      context.supabase.from("wallets").select("*").maybeSingle(),
      context.supabase.rpc("has_role", { _user_id: context.userId, _role: "admin" }),
    ]);
    if (wallet.error) throw new Error("Could not load your balance");
    return {
      remaining: walletAllowance(wallet.data),
      balance: wallet.data?.balance ?? 0,
      isAdmin: admin.data === true,
    };
  });

const submitSchema = z.object({
  batchKey: z.string().uuid(),
  expectedTotal: z.number().int().nonnegative(),
  items: z
    .array(
      z.object({
        modelKey: z.string().min(1).max(64),
        prompt: z.string().trim().min(1).max(8000),
        aspectRatio: z.enum(ASPECT_RATIOS).optional(),
        voice: z.enum(TOPAPI_VOICES).optional(),
        voiceDescription: z
          .string()
          .trim()
          .max(MAX_VOICE_DESCRIPTION * 2)
          .refine((v) => Array.from(v).length <= MAX_VOICE_DESCRIPTION)
          .optional(),
        seconds: z.number().int().min(3).max(15).optional(),
        size: z.enum(["360p", "720p"]).optional(),
        sourceJob: z.string().uuid().optional(),
        imageMode: z.enum(IMAGE_MODES).optional(),
        imageIds: z.array(z.string().uuid()).max(5).optional(),
      }),
    )
    .min(1)
    .max(50),
  /** Results per prompt. The server multiplies; every result is its own job with its own reserve. */
  outputs: z.number().int().min(1).max(4).default(1),
});

export const submitJobsFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => submitSchema.parse(d))
  .handler(async ({ data, context }) =>
    submitJobs(context.userId, data.batchKey, data.items, data.outputs, data.expectedTotal),
  );

// Image inputs for image-to-video: private uploads, owner-only, checked by their first bytes.
export const uploadVideoInputFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => {
    if (!(d instanceof FormData)) throw new Error("Expected a form");
    const file = d.get("file");
    if (!(file instanceof File)) throw new Error("An image is required");
    return { file };
  })
  .handler(async ({ data, context }) => uploadInput(context.userId, data.file));

/** Short-lived thumbnails of the caller's own images; anything missing or not theirs is left out. */
export const videoInputLinksFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ ids: z.array(z.string().uuid()).max(10) }).parse(d))
  .handler(async ({ data, context }) => ({ items: await inputLinks(context.userId, data.ids) }));

export const removeVideoInputFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ id: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => removeInput(context.userId, data.id));

export const listOmniSources = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { data, error } = await context.supabase
      .from("jobs")
      .select("id,prompt,aspect_ratio,created_at")
      .eq("user_id", context.userId)
      .eq("provider", "flow2api")
      .eq("status", "succeeded")
      .in("provider_model", ["omni-1.2-flash", "omni-1.2-flash-extend"])
      .not("provider_inputs->duration", "is", null)
      .order("created_at", { ascending: false })
      .limit(100);
    if (error) throw new Error("Could not load source clips");
    return data.map((r) => ({ ...r, prompt: r.prompt.slice(0, 70) }));
  });

function customerJob<
  T extends { model_key: string; model_label: string; kind: string; error_message: string | null },
>(job: T) {
  const { model_key, ...fields } = job;
  return {
    ...fields,
    isPremium: model_key.startsWith("premium."),
    model_label: model_key.startsWith("premium.")
      ? job.model_label
      : customerModelLabel(
          job.model_label,
          (job.kind === "image" && !model_key.startsWith("image.fpi.")) ||
            model_key.startsWith("video.topapi.")
            ? "topapi"
            : "flow2api",
        ),
    error_message: null,
    error_code: null,
  };
}

export const listJobs = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { data, error } = await context.supabase
      .from("jobs")
      .select(JOB_COLUMNS)
      .order("created_at", { ascending: false })
      .limit(100);
    if (error) throw new Error("Could not load your jobs");
    return data.map(customerJob);
  });

export const listLibrary = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { data, error } = await context.supabase
      .from("jobs")
      .select(JOB_COLUMNS)
      .eq("status", "succeeded")
      .not("result_path", "is", null)
      .order("created_at", { ascending: false })
      .limit(60);
    if (error) throw new Error("Could not load your library");
    return data.map(customerJob);
  });

/**
 * Moves the caller's own due TopAPI jobs one step while their app is open. No input: the owner is
 * the verified session, and the answer is counts and a waiting time only.
 */
export const advanceMyJobsFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { advanceOwnJobs } = await import("./server/store.server");
    try {
      return await advanceOwnJobs(context.userId);
    } catch (error) {
      console.error(
        "[progress] own jobs step failed",
        error instanceof Error ? error.message : "unknown",
      );
      return { waiting: 1, advanced: 0, nextInMs: 30_000 };
    }
  });

export const cancelJobFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ jobId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => ({ result: await cancelJob(context.userId, data.jobId) }));

export const redeemCodeFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ code: z.string().trim().min(8).max(30) }).parse(d))
  .handler(async ({ data, context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    // The test-only redeem RPC is applied manually and is not in the Lovable-generated schema yet.
    const db = supabaseAdmin as unknown as import("@supabase/supabase-js").SupabaseClient;
    const ip =
      getRequest()?.headers.get("cf-connecting-ip") ??
      getRequest()?.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
      "";
    const res = await db.rpc("redeem_code", {
      _user: context.userId,
      _code: data.code,
      _ip: ip,
    });
    if (res.error) throw new Error("The code could not be redeemed");
    return res.data as { ok: boolean; code?: string; credits?: number; balance?: number };
  });

export const getBilling = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const db = context.supabase;
    const [wallet, ledger, orders, subs] = await Promise.all([
      db.from("wallets").select("*").maybeSingle(),
      db
        .from("credit_ledger")
        .select("id, kind, delta, balance_after, note, mode, created_at")
        .order("id", { ascending: false })
        .limit(100),
      db
        .from("payment_orders")
        .select(
          "id, plan_name, kind, credits, amount_mmk, mode, method, status, payer_reference, review_note, proof_uploaded_at, created_at, reviewed_at",
        )
        .order("created_at", { ascending: false })
        .limit(50),
      db
        .from("subscriptions")
        .select("id, plan_name, credits_granted, period_start, period_end, mode")
        .order("period_end", { ascending: false })
        .limit(20),
    ]);
    if (ledger.error || orders.error || subs.error) throw new Error("Could not load your credits");
    if (wallet.error) throw new Error("Could not load your balance");
    return {
      remaining: walletAllowance(wallet.data),
      balance: wallet.data?.balance ?? 0,
      testBalance: wallet.data?.test_balance ?? 0,
      ledger: ledger.data.map((entry) => ({
        ...entry,
        note: entry.kind === "grant" ? customerText(entry.note) : customerLedgerNote(entry.note),
      })),
      orders: orders.data,
      subscriptions: subs.data,
    };
  });

/** The amount and the mode come from the server; the browser only names a plan and a method. */
export const createOrderFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z.object({ planId: z.string().uuid(), method: z.enum(PAYMENT_METHOD_KEYS) }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const email = typeof context.claims["email"] === "string" ? context.claims["email"] : "";
    return createTransferOrder(context.userId, email, data.planId, data.method);
  });

export const getOrderInstructions = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ orderId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => orderInstructions(context.userId, data.orderId));

export const submitProofFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => {
    if (!(d instanceof FormData)) throw new Error("Expected a form");
    const file = d.get("file");
    if (!(file instanceof File)) throw new Error("A receipt image is required");
    const orderId = z.string().uuid().parse(d.get("orderId"));
    return { orderId, file };
  })
  .handler(async ({ data, context }) => submitProof(context.userId, data.orderId, data.file));

/** A link to the caller's own receipt that stops working after a minute. */
export const getMyProofLink = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ orderId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => ({ url: await proofLink(data.orderId, context.userId) }));

export const cancelOrderFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ orderId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => ({
    canceled: await cancelOrder(context.userId, data.orderId),
  }));

// Saved prompts: plain owner-only rows, so these run as the signed-in user.
export const listPrompts = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { data, error } = await context.supabase
      .from("saved_prompts")
      .select("id, title, prompt, kind, created_at")
      .order("created_at", { ascending: false })
      .limit(200);
    if (error) throw new Error("Could not load your saved prompts");
    return data;
  });

const promptSchema = z.object({
  title: z.string().trim().min(1).max(80),
  prompt: z.string().trim().min(1).max(8000),
  kind: z.enum(["image", "video"]),
});

export const savePrompt = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => promptSchema.extend({ id: z.string().uuid().optional() }).parse(d))
  .handler(async ({ data, context }) => {
    const row = { title: data.title, prompt: data.prompt, kind: data.kind };
    const res = data.id
      ? await context.supabase
          .from("saved_prompts")
          .update({ ...row, updated_at: new Date().toISOString() })
          .eq("id", data.id)
      : await context.supabase.from("saved_prompts").insert({ ...row, user_id: context.userId });
    if (res.error) throw new Error("The prompt could not be saved");
    return { ok: true };
  });

export const deletePrompt = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ id: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const { error } = await context.supabase.from("saved_prompts").delete().eq("id", data.id);
    if (error) throw new Error("The prompt could not be deleted");
    return { ok: true };
  });

/** Preview links for the caller's own library files (R2 or Supabase storage, decided server-side). */
export const mediaLinksFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ paths: z.array(z.string().min(1).max(300)).max(100) }).parse(d))
  .handler(async ({ data, context }) => ({ links: await mediaLinks(context.userId, data.paths) }));

export const mediaDownloadFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ path: z.string().min(1).max(300) }).parse(d))
  .handler(async ({ data, context }) => ({
    url: await mediaDownloadLink(context.userId, data.path),
  }));

/** Provider-test files in the caller's own private folder. */
export const providerTestsFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => ({
    items: (await listProviderTests(context.userId)).map((item) => ({
      ...item,
      name: customerText(item.name),
      run: customerText(item.run),
    })),
  }));
