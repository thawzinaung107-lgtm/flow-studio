import { expect, it } from "vitest";
import { modelPriceInput } from "@/lib/model-pricing";
import { modelPricingLabel, outputCost, unitCost } from "@/lib/catalog";

const videoRates = { low: 2, high: 5, lowExtra: 3, highExtra: 7 };
const input = { modelKey: "video.omni-1.2-flash", videoRates, active: true };
const video = {
  model_key: input.modelKey,
  video_rates: videoRates,
  credits: 30,
  kind: "video",
  provider: "flow2api",
  label: "Omni",
  blurb: "",
} as const;

it("accepts only the applicable pricing mode", () => {
  expect(modelPriceInput.parse(input)).toEqual(input);
  expect(modelPriceInput.safeParse({ ...input, credits: 5 }).success).toBe(false);
  expect(modelPriceInput.safeParse({ ...input, modelKey: "video.veo-3.1-lite" }).success).toBe(
    false,
  );
  expect(
    modelPriceInput.safeParse({ modelKey: input.modelKey, credits: 10, active: true }).success,
  ).toBe(false);
  expect(
    modelPriceInput.safeParse({ modelKey: "video.veo-3.1-lite", credits: 10, active: false })
      .success,
  ).toBe(true);
});

it.each([0, 10001, 1.2, null, [], "3"])("rejects invalid rate %j", (low) => {
  expect(modelPriceInput.safeParse({ ...input, videoRates: { ...videoRates, low } }).success).toBe(
    false,
  );
});

it("quotes custom tiers at the boundary and preserves free allowances", () => {
  expect(unitCost(video, { seconds: 10, resolution: "720p" })).toBe(50);
  expect(unitCost(video, { seconds: 15, resolution: "720p" })).toBe(85);
  expect(
    outputCost(video, 3, { image: 0, video: 1 }, { seconds: 12, resolution: "360p" }).total,
  ).toBe(52);
  expect(modelPricingLabel(video)).toContain("After 10s: 3 / 7");
  const extend = { ...video, model_key: `${input.modelKey}-extend` };
  expect(unitCost(extend)).toBe(40);
  expect(modelPricingLabel(extend)).not.toContain("After");
});
