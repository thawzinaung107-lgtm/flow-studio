import type { SupabaseClient } from "@supabase/supabase-js";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { premiumReady, premiumEstimate, premiumStatus } from "./premium-provider.server";
import {
  MODELS,
  premiumCost,
  type PremiumRequest,
  type Finance,
  type Prices,
} from "../premium-models";
import { dispatchLinks } from "./inputs.server";
import { motionLink } from "./premium-files.server";
const db = supabaseAdmin as unknown as SupabaseClient;
type Config = { prices: Prices; finance: Finance; enabled: string[] };
async function config(): Promise<Config> {
  const { data, error } = await db
    .from("premium_prices")
    .select("prices,finance,enabled")
    .eq("id", true)
    .single();
  if (error || !data) throw new Error("Premium pricing unavailable");
  return data;
}
async function availability() {
  const [status, settings] = await Promise.all([
    premiumStatus(),
    db
      .from("app_settings")
      .select("commercial_terms_verified,video_generation_enabled,image_generation_enabled")
      .eq("id", true)
      .single(),
  ]);
  const available = MODELS.filter(
    (m) =>
      settings.data?.commercial_terms_verified === true &&
      settings.data[`${m.kind}_generation_enabled`] === true &&
      status.available.includes(m.key),
  ).map((m) => m.key);
  return { ...status, available };
}
export function premiumCatalog(
  admin: true,
): Promise<
  Config & { ready: boolean; available: string[]; balance: number | null; connected: boolean }
>;
export function premiumCatalog(
  admin: false,
): Promise<{ ready: boolean; prices: Prices; available: string[] }>;
export async function premiumCatalog(admin: boolean) {
  const [c, s] = await Promise.all([config(), availability()]);
  if (admin) return { ...c, ...s, ready: true };
  return {
    ready: premiumReady() && s.connected,
    prices: c.prices,
    available: s.available.filter((k) => c.enabled.includes(k)),
  };
}
export async function savePremium(actor: string, config: Config) {
  const { error } = await db.rpc("save_premium_prices", { _actor: actor, _rates: config });
  if (error) throw new Error("Unable to save Premium prices");
  return { ok: true };
}
export async function quotePremium(user: string, r: PremiumRequest) {
  const blocked = (code: string) => ({ ok: false, code, total: 0, maxCost: 0 });
  if (!premiumReady()) return blocked("generation_disabled");
  const [c, s] = await Promise.all([config(), availability()]);
  const model = MODELS.find((m) => m.key === r.model);
  const total = premiumCost(r, c.prices);
  if (
    !model ||
    !total ||
    !s.connected ||
    !c.enabled.includes(r.model) ||
    !s.available.includes(r.model)
  )
    return blocked("generation_disabled");
  const links = r.images.length
    ? await dispatchLinks(user, r.images)
    : { ok: true as const, urls: [] };
  if (!links.ok) return blocked("bad_images");
  const motionUrl = r.motionId ? await motionLink(user, r.motionId) : undefined;
  const cost = await premiumEstimate({
    model: model.id,
    prompt: r.prompt,
    ratio: r.ratio,
    resolution: r.resolution,
    duration: r.duration,
    mode: r.mode,
    images: links.urls,
    motionUrl,
  });
  const f = c.finance;
  if (
    !cost ||
    !Number.isFinite(cost) ||
    cost <= 0 ||
    cost * f.packUsd * f.usdMmk > total * f.mmkPerCredit * f.packCredits ||
    s.balance === null ||
    cost > s.balance
  )
    return blocked("generation_disabled");
  return { ok: true, code: "quoted", total, maxCost: cost };
}
export async function submitPremium(
  user: string,
  request: PremiumRequest & { batchKey: string; expectedTotal: number },
) {
  const q = await quotePremium(user, request);
  if (!q.ok) return { ok: false, code: q.code };
  if (q.total !== request.expectedTotal) return { ok: false, code: "quote_changed" };
  const { data, error } = await db.rpc("create_premium_job", {
    _user: user,
    _request: { ...request, maxCost: q.maxCost },
  });
  if (error || !data) throw new Error("Could not confirm submission");
  return { ok: data.ok === true, code: String(data.code) };
}
