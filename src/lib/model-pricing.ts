import { z } from "zod";
import { isPerSecondVideoModel } from "./catalog";

const rate = z.number().int().min(1).max(10000);
const videoRates = z.object({ low: rate, high: rate, lowExtra: rate, highExtra: rate }).strict();
export const modelPriceInput = z
  .object({
    modelKey: z.string().min(1).max(64),
    active: z.boolean(),
    credits: z.number().int().min(1).max(100000).optional(),
    videoRates: videoRates.optional(),
  })
  .strict()
  .refine(
    (data) =>
      isPerSecondVideoModel({ model_key: data.modelKey })
        ? data.videoRates !== undefined && data.credits === undefined
        : data.credits !== undefined && data.videoRates === undefined,
    "Provide per-second rates for Omni Flash and a flat price for other models.",
  );
