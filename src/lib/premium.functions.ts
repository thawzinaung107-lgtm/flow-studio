import { createServerFn } from "@tanstack/react-start";
import { setResponseHeader } from "@tanstack/react-start/server";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { MODELS, OPTIONS, validPremium } from "./premium-models";
import {
  premiumCatalog,
  premiumAdminPricing,
  premiumAvailability,
  savePremium,
  submitPremium,
  quotePremium,
} from "./server/premium.server";
import { uploadMotion, copyForAnimation } from "./server/premium-files.server";
const price = z.number().int().min(1).max(10000).nullable();
const pricing = z
  .object({
    prices: z
      .record(z.string(), price)
      .refine((p) => Object.keys(p).every((k) => OPTIONS.some((o) => o.key === k))),
    enabled: z.array(z.string().refine((k) => MODELS.some((m) => m.key === k))).max(8),
    finance: z
      .object({
        usdMmk: z.number().positive(),
        packUsd: z.number().positive(),
        packCredits: z.number().positive(),
        mmkPerCredit: z.number().positive(),
        margin: z.number().min(0).max(95),
      })
      .strict(),
  })
  .strict();
const request = z
  .object({
    model: z.string(),
    prompt: z.string().trim().min(1).max(4000),
    duration: z.number().int(),
    resolution: z.string(),
    ratio: z.string(),
    mode: z.string(),
    images: z.array(z.string().uuid()).max(16),
    motionId: z.string().uuid().optional(),
  })
  .strict();
const submit = request
  .extend({ expectedTotal: z.number().int().positive().max(300000), batchKey: z.string().uuid() })
  .refine(validPremium);
export const premiumCatalogFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async () => premiumCatalog());
export const premiumAdminFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { data } = await context.supabase.rpc("has_role", {
      _user_id: context.userId,
      _role: "admin",
    });
    if (data !== true) throw new Error("Forbidden");
    setResponseHeader("Cache-Control", "private, no-store");
    return premiumAdminPricing();
  });
export const premiumAdminStatusFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { data } = await context.supabase.rpc("has_role", {
      _user_id: context.userId,
      _role: "admin",
    });
    if (data !== true) throw new Error("Forbidden");
    setResponseHeader("Cache-Control", "private, no-store");
    return premiumAvailability();
  });
export const premiumSaveFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => pricing.parse(d))
  .handler(async ({ context, data }) => {
    const role = await context.supabase.rpc("has_role", {
      _user_id: context.userId,
      _role: "admin",
    });
    if (role.data !== true) throw new Error("Forbidden");
    return savePremium(context.userId, data);
  });
export const premiumQuoteFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => request.refine(validPremium).parse(d))
  .handler(async ({ context, data }) => {
    const { ok, total, code } = await quotePremium(context.userId, data);
    return { ok, total, code };
  });
export const premiumSubmitFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => submit.parse(d))
  .handler(async ({ context, data }) => submitPremium(context.userId, data));
export const premiumMotionFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => {
    const file = d instanceof FormData ? d.get("file") : null;
    if (!(file instanceof File)) throw new Error("Select an MP4");
    return { file };
  })
  .handler(async ({ context, data }) => uploadMotion(context.userId, data.file));
export const premiumAnimateFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ jobId: z.string().uuid() }).parse(d))
  .handler(async ({ context, data }) => copyForAnimation(context.userId, data.jobId));

export const premiumHistoryFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { data, error } = await context.supabase
      .from("jobs")
      .select("id,model_key,model_label,prompt,status,kind,created_at,updated_at")
      .eq("user_id", context.userId)
      .like("model_key", "premium.%")
      .order("created_at", { ascending: false })
      .limit(25);
    if (error) throw new Error("Unable to load Premium prompts");
    return data.map((row) => ({
      id: row.id,
      label: row.model_label,
      prompt: row.prompt,
      status: row.status,
      kind: row.kind,
      created_at: row.created_at,
      updated_at: row.updated_at,
    }));
  });

// This picker lists only the caller's completed images. Originals are copied only on selection.
export const premiumLibraryFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .validator((d) => z.object({ page: z.number().int().min(0).max(10000) }).parse(d))
  .handler(async ({ context, data }) => {
    const { mediaLinks } = await import("./server/media-store.server");
    const { thumbnailPath } = await import("./thumbnails");
    const start = data.page * 24;
    const { data: jobs, error } = await context.supabase
      .from("jobs")
      .select("id,model_label,prompt,result_path,result_bytes")
      .eq("user_id", context.userId)
      .eq("status", "succeeded")
      .eq("kind", "image")
      .not("result_path", "is", null)
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .range(start, start + 24);
    if (error) throw new Error("Could not load Library images");
    const page = jobs.slice(0, 24).flatMap((row) => {
      if (!row.result_path || !row.result_path.startsWith(context.userId + "/")) return [];
      return [
        {
          id: row.id,
          label: row.model_label,
          prompt: row.prompt.slice(0, 100),
          bytes: row.result_bytes,
          thumb: thumbnailPath(row.result_path),
        },
      ];
    });
    const links = await mediaLinks(
      context.userId,
      page.map((x) => x.thumb),
    );
    setResponseHeader("Cache-Control", "private, no-store");
    return {
      more: jobs.length > 24,
      items: page.map(({ thumb, ...row }) => ({ ...row, url: links[thumb] ?? null })),
    };
  });
