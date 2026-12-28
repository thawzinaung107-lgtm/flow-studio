// Server-side rollout check. Never submit a job or log keys, balances, prices or responses.
import { MODELS, OPTIONS, premiumCost } from "../src/lib/premium-models";
import { premiumAdminPricing, premiumAvailability } from "../src/lib/server/premium.server";
import { premiumEstimate } from "../src/lib/server/premium-provider.server";

async function check() {
  const [config, status] = await Promise.all([premiumAdminPricing(), premiumAvailability()]);
  const priced = OPTIONS.filter((o) => config.prices[o.key]).length;
  console.log(
    "Premium checks: pricing %d/%d, wallet %s, catalog %d/%d",
    priced,
    OPTIONS.length,
    status.balance === null ? "unavailable" : "ok",
    status.available.length,
    MODELS.length,
  );
  if (!status.connected || !priced) return;
  // Before initial activation, verify a representative estimate per model with public demo media.
  if (config.enabled.length > 0) return;
  for (const m of MODELS) {
    if (!status.available.includes(m.key)) continue;
    const input = {
      model: m.key,
      prompt: "A quiet landscape in daylight",
      mode: m.modes[0]!,
      duration: m.durations.includes(5) ? 5 : m.durations[0]!,
      resolution: m.resolutions.includes("720p") ? "720p" : m.resolutions[0]!,
      ratio: m.ratios[0]!,
      images: m.key === "kling" ? ["https://flow.aitoolsbydavid.xyz/gallery/bagan.jpg"] : [],
    };
    const total = premiumCost(input, config.prices);
    const cost = await premiumEstimate(input);
    const f = config.finance;
    const result = !cost
      ? "no-estimate"
      : !total || cost * f.packUsd * f.usdMmk > total * f.mmkPerCredit * f.packCredits
        ? "check-rate"
        : "ok";
    console.log("Premium estimate %s %s", m.key, result);
  }
}
check().catch(() => console.log("Premium checks unavailable"));
