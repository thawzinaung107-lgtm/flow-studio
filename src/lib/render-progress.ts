import { z } from "zod";

export const renderProgressSchema = z
  .object({
    stage: z.enum(["sandbox", "assets", "scene", "join", "encode", "upload"]),
    recovered: z
      .array(
        z.object({
          scene: z.number().int().positive().max(60),
          source: z.enum(["thumbnail", "previous"]),
          reason: z.enum(["truncated PNG", "decode failed"]),
        }),
      )
      .max(60)
      .optional(),
    health: z.enum(["live", "slow", "reconnecting", "stalled"]).optional(),
    scene: z.number().int().nonnegative(),
    total: z.number().int().positive(),
    percent: z.number().int().min(0).max(100).nullable(),
  })
  .refine((p) => p.scene <= p.total && (p.stage !== "scene" || p.scene > 0));
export type RenderProgress = z.infer<typeof renderProgressSchema>;
