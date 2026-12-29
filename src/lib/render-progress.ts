import { z } from "zod";

export const renderProgressSchema = z
  .object({
    stage: z.enum(["sandbox", "assets", "scene", "join", "encode", "upload"]),
    scene: z.number().int().nonnegative(),
    total: z.number().int().positive(),
    percent: z.number().int().min(0).max(100).nullable(),
  })
  .refine((p) => p.scene <= p.total && (p.stage !== "scene" || p.scene > 0));
export type RenderProgress = z.infer<typeof renderProgressSchema>;
