import { MODELS } from "../lib/premium-models";
export function matrix(
  input: { model: string; duration: number; resolution: string; mode: string },
  cost: unknown,
) {
  const m = MODELS.find((m) => m.key === input.model || m.id === input.model)!;
  return {
    models: [
      {
        id: m.id,
        type: m.kind,
        is_active: 1,
        is_maintenance: 0,
        caps: {
          modes: m.modes,
          resolutions: m.resolutions,
          aspectRatios: m.ratios,
          durations: m.durations.map((n) => n + "s"),
        },
      },
    ],
    pricing: [
      {
        model: m.id,
        service_type: m.kind,
        input_mode: m.key === "flux" ? null : input.mode,
        duration: m.kind === "image" ? null : input.duration + "s",
        resolution: m.key === "flux" ? null : input.resolution,
        price_unit: m.kind === "image" ? "per_image" : "per_video",
        sell_price: cost,
      },
    ],
  };
}
