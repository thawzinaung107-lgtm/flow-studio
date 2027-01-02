import type { AiToolDefinition } from "./ai.ts";

export interface ToolSchema {
  name: string;
  cost: number;
  requiresApproval: boolean;
  parameters: AiToolDefinition["parameters"];
}

/** Brief-derived defaults so an AI plan can always satisfy a tool's required keys. */
export function briefDefaults(brief: string): Record<string, unknown> {
  const text = brief.trim().slice(0, 4000) || "Untitled brief";
  return {
    text,
    title: text.slice(0, 80),
    scenes: 3,
    sceneCount: 3,
    scene: text.slice(0, 400),
    creditsPerImage: 5,
    imagesPerScene: 1,
    prompt: text.slice(0, 400),
    style: "cinematic",
    tone: "cinematic",
    highlights: "",
  };
}

/**
 * Keep only declared keys, coerce to declared types, and fill missing required keys.
 * The model often uses synonyms or stringified numbers; the container rejects those with 400.
 */
export function normalizeToolArgs(
  tool: ToolSchema,
  raw: Record<string, unknown>,
  brief: string,
): Record<string, unknown> | null {
  const properties = tool.parameters?.properties ?? {};
  const defaults = briefDefaults(brief);
  const args: Record<string, unknown> = {};
  for (const [key, meta] of Object.entries(properties)) {
    const type = meta.type;
    let value = raw[key];
    if (type === "number" && typeof value === "string") {
      const parsed = Number(value);
      value = Number.isFinite(parsed) ? parsed : undefined;
    }
    if (type === "string" && typeof value === "number") value = String(value);
    if (value === undefined || value === null) value = defaults[key];
    if (type === "number" && typeof value !== "number") value = defaults[key];
    if (type === "string" && typeof value !== "string") value = defaults[key];
    if (value === undefined) continue;
    if (type === "number" && typeof value !== "number") continue;
    if (type === "string" && typeof value !== "string") continue;
    args[key] = value;
  }
  const required = tool.parameters?.required ?? [];
  return required.every((key) => key in args) ? args : null;
}
