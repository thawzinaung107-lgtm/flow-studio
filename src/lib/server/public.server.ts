import { pricingClient } from "./pricing.server";
import { createClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { customerModelLabel, customerText, readiness, type Connections } from "../catalog";
import { topApiConnected } from "./provider-keys.server";
import { cachePublicCatalog } from "./catalog-cache.server";
import { paymentsPublic } from "./payments.server";

/** Read-only client for the public catalog tables (anyone may read them). */
export function publicClient() {
  const key = process.env["SUPABASE_PUBLISHABLE_KEY"]!;
  return createClient<Database>(process.env["SUPABASE_URL"]!, key, {
    auth: { storage: undefined, persistSession: false, autoRefreshToken: false },
    global: {
      fetch: (input, init) => {
        const h = new Headers(init?.headers);
        if (key.startsWith("sb_") && h.get("Authorization") === `Bearer ${key}`)
          h.delete("Authorization");
        h.set("apikey", key);
        return fetch(input, { ...init, headers: h });
      },
    },
  });
}

/**
 * Plain yes/no flags only. TopAPI (images and TopAPI video) needs its key (dashboard or environment); Flow2API video
 * needs a healthy sandbox. Neither depends on the other.
 */
export async function providerReadiness(): Promise<Connections> {
  const since = new Date(Date.now() - 5 * 60_000).toISOString();
  const [topapiKey, { data }] = await Promise.all([
    topApiConnected(),
    supabaseAdmin
      .from("sandboxes")
      .select("models")
      .eq("status", "active")
      .eq("health", "healthy")
      .gt("last_ok_at", since),
  ]);
  const flowModels = [
    ...new Set(
      (data ?? []).flatMap((row) =>
        Array.isArray(row.models)
          ? row.models.filter((m): m is string => typeof m === "string")
          : [],
      ),
    ),
  ];
  return { topapiKey, flowSandbox: flowModels.length > 0, flowModels };
}

// Cache the sanitized, anonymous display data only. Orders, job submission,
// account balances and provider authorization never read this snapshot.
export const loadCatalog = cachePublicCatalog(() => fetchCatalog(false));
// This snapshot is consumed only by Editor server pricing, not the public Studio endpoint.
export const loadEditorCatalog = cachePublicCatalog(() => fetchCatalog(true));

async function fetchCatalog(editor = false) {
  const db = publicClient();
  // A Supabase builder executes once per await. Share its actual promise.
  const settingsRequest = Promise.resolve(db.from("app_settings").select("*").single());
  const [models, plans, settings, ready, payments] = await Promise.all([
    pricingClient(db)
      .from("model_prices")
      .select("model_key, kind, provider, label, blurb, credits, video_rates")
      .eq("active", true)
      .order("sort"),
    db
      .from("plans")
      .select("id, key, name, kind, credits, price_mmk, price_mmk_confirmed, period_days, blurb")
      .eq("active", true)
      .order("sort"),
    settingsRequest,
    providerReadiness(),
    paymentsPublic(settingsRequest),
  ]);
  if (models.error || plans.error || settings.error) throw new Error("Catalog unavailable");
  const s = settings.data;
  const museReady = editor
    ? await import("./muse2api.server").then((m) => m.muse2ApiConnected())
    : false;
  return {
    models: models.data
      .filter((m) => m.provider !== "jcsdo" && (m.provider !== "muse2api" || museReady))
      .filter(
        (m) =>
          m.provider !== "flow2api" ||
          ready.flowModels?.includes(m.model_key.replace(/^(image\.fpi|video)\./, "")),
      )
      .map((m) => ({
        ...m,
        label: customerModelLabel(m.label, m.provider === "flow2api" ? "flow2api" : "topapi"),
        blurb: customerText(m.blurb),
        kind: m.kind === "video" ? ("video" as const) : ("image" as const),
        provider:
          m.provider === "muse2api"
            ? ("muse2api" as const)
            : m.provider === "flow2api"
              ? ("flow2api" as const)
              : ("topapi" as const),
      })),
    plans: plans.data,
    // Only advertise free outputs when the database has enabled reservations.
    starterEnabled: "starter_enabled" in s && s.starter_enabled === true,
    payments,
    maxBatchSize: s.max_batch_size,
    maxActiveJobs: s.max_active_jobs_per_user,
    ready: {
      ...readiness(
        {
          commercial: s.commercial_terms_verified,
          image: s.image_generation_enabled,
          video: s.video_generation_enabled,
          topapiVideo: s.topapi_video_enabled,
        },
        ready,
      ),
      ...(editor
        ? {
            editorImage: s.commercial_terms_verified && s.image_generation_enabled && museReady,
            editorVideo: s.commercial_terms_verified && s.video_generation_enabled && museReady,
          }
        : {}),
    },
  };
}
