import { MODELS, type PremiumModel } from "./premium-models";
import { GUIDANCE_OPTIONS, GUIDANCE_LABEL, cleanAvoid, composePrompt } from "./studio-options";

export type PremiumSettings = {
  model: PremiumModel;
  mode: string;
  duration: number;
  resolution: string;
  ratio: string;
};

export const choices = {
  ...GUIDANCE_OPTIONS,
  camera: [...GUIDANCE_OPTIONS.camera, "pan left", "pan right", "zoom in", "zoom out"],
  grade: ["warm tones", "cool tones", "teal and orange", "monochrome"],
  lens: ["24mm lens", "35mm lens", "50mm lens", "85mm lens"],
  environment: ["rain", "fog", "snow", "sunny day", "night"],
} as const;
export const labels = {
  ...GUIDANCE_LABEL,
  grade: "Color grading",
  lens: "Lens",
  environment: "Environment",
};
export type Field = keyof typeof choices;
export type Direction = Partial<Record<Field | "avoid", string>>;
export const fields = (kind: PremiumModel["kind"]) =>
  (Object.keys(choices) as Field[]).filter(
    (key) => kind === "video" || (key !== "camera" && key !== "motion"),
  );

export function directionFor(value: unknown, kind: PremiumModel["kind"]): Direction {
  const result: Direction = {};
  if (!value || typeof value !== "object") return result;
  const input = value as Record<string, unknown>;
  for (const field of fields(kind)) {
    const v = input[field];
    if (typeof v === "string" && (choices[field] as readonly string[]).includes(v))
      result[field] = v;
  }
  if (typeof input["avoid"] === "string" && input["avoid"].trim())
    result.avoid = cleanAvoid(input["avoid"]).trim();
  return result;
}

export function finalPrompt(text: string, direction: Direction, kind: PremiumModel["kind"]) {
  const valid = directionFor(direction, kind);
  const parts = fields(kind)
    .map((k) => valid[k])
    .filter(Boolean);
  const avoid = valid.avoid?.replace(/[.\s]+$/, "");
  const suffix = [
    parts.length ? `Direction: ${parts.join(", ")}.` : "",
    avoid ? `Avoid: ${avoid}.` : "",
  ]
    .filter(Boolean)
    .join(" ");
  return composePrompt(text, suffix);
}

export type PremiumPreset = Omit<PremiumSettings, "model"> & {
  name: string;
  modelKey: string;
  direction: Direction;
};
export function makePreset(name: string, s: PremiumSettings, direction: Direction): PremiumPreset {
  return {
    name: name.trim().slice(0, 48),
    modelKey: s.model.key,
    mode: s.mode,
    duration: s.duration,
    resolution: s.resolution,
    ratio: s.ratio,
    direction: directionFor(direction, s.model.kind),
  };
}
export function restorePreset(p: PremiumPreset) {
  const model = MODELS.find((m) => m.key === p.modelKey);
  if (
    !model ||
    typeof p.name !== "string" ||
    !p.name.trim() ||
    !model.modes.includes(p.mode) ||
    !model.durations.includes(p.duration) ||
    !model.ratios.includes(p.ratio) ||
    !model.resolutions.includes(p.resolution)
  )
    return null;
  return {
    settings: {
      model,
      mode: p.mode,
      duration: p.duration,
      ratio: p.ratio,
      resolution: p.resolution,
    },
    direction: directionFor(p.direction, model.kind),
  };
}
