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

/** Only fixed copy and a bounded scene number may cross the editor error boundary. */
export function editorFailureMessage(value: unknown) {
  if (
    value === "Insufficient credits. Top up and retry missing scenes." ||
    value === "Render failed. Retry Render MP4 using your existing scenes."
  )
    return value;
  if (
    typeof value === "string" &&
    /^Scene (?:[1-9]|[1-5]\d|60) has an unreadable image\. Replace or regenerate this scene, then retry Render MP4\.$/.test(
      value,
    )
  )
    return value;
  return "Could not complete. Please try again.";
}
