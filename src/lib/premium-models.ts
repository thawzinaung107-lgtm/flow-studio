export type PremiumModel = {
  key: string;
  id: string;
  label: string;
  badge: string;
  kind: "image" | "video";
  modes: string[];
  durations: number[];
  resolutions: string[];
  ratios: string[];
  maxRefs: number;
};
export type Prices = Record<string, number | null>;
export type PremiumRequest = {
  model: string;
  prompt: string;
  duration: number;
  resolution: string;
  ratio: string;
  mode: string;
  images: string[];
  motionId?: string | undefined;
};
export type Finance = {
  usdMmk: number;
  packUsd: number;
  packCredits: number;
  mmkPerCredit: number;
  margin: number;
};
export const DEFAULT_FINANCE: Finance = {
  usdMmk: 5700,
  packUsd: 2.7,
  packCredits: 50000,
  mmkPerCredit: 20,
  margin: 50,
};
const ratios = ["16:9", "9:16", "1:1", "4:3", "3:4"];
const hd = ["480p", "720p", "1080p"];
const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => i + a);
export const MODELS: PremiumModel[] = [
  {
    key: "seedance",
    id: "bytedance/seedance-2.5",
    label: "Seedance 2.5",
    badge: "Featured",
    kind: "video",
    modes: ["t2v"],
    durations: range(4, 30),
    resolutions: hd,
    ratios,
    maxRefs: 0,
  },
  {
    key: "grok",
    id: "model-60368777-545f-4804-bf5c-4fcfa9fbd39d",
    label: "Grok Imagine 1.5",
    badge: "Best value",
    kind: "video",
    modes: ["t2v", "i2v", "r2v", "startend"],
    durations: [6, 10, 15],
    resolutions: hd,
    ratios: [...ratios, "3:2", "2:3"],
    maxRefs: 5,
  },
  {
    key: "lite",
    id: "xai/grok-imagine-video-1.5-lite",
    label: "Grok Imagine 1.5 Lite",
    badge: "Budget",
    kind: "video",
    modes: ["t2v", "i2v"],
    durations: range(1, 15),
    resolutions: hd,
    ratios,
    maxRefs: 1,
  },
  {
    key: "mini",
    id: "model-62d69b66-c20c-4c4f-835e-953199dc3096",
    label: "Seedance 2.0 Mini",
    badge: "Motion",
    kind: "video",
    modes: ["t2v", "i2v", "r2v", "motion"],
    durations: range(4, 15),
    resolutions: ["auto"],
    ratios: [...ratios, "21:9"],
    maxRefs: 10,
  },
  {
    key: "kling",
    id: "model-ee1de0db-6785-4813-b898-d4ff62e56857",
    label: "Kling 3.0 Video",
    badge: "Full HD",
    kind: "video",
    modes: ["i2v"],
    durations: [8],
    resolutions: ["1080p"],
    ratios: ["auto"],
    maxRefs: 1,
  },
  {
    key: "grokimg",
    id: "xai/grok-imagine-image-2.0",
    label: "Grok Imagine Image 2.0",
    badge: "Featured",
    kind: "image",
    modes: ["t2i", "i2i"],
    durations: [1],
    resolutions: ["1k", "2k"],
    ratios: [...ratios, "21:9"],
    maxRefs: 5,
  },
  {
    key: "gpt",
    id: "openai-compatible-image",
    label: "GPT Image 2",
    badge: "Design",
    kind: "image",
    // The provider currently publishes a rate only for text-to-image.
    modes: ["t2i"],
    durations: [1],
    resolutions: ["1k"],
    ratios: ratios.slice(0, 3),
    maxRefs: 0,
  },
  {
    key: "flux",
    id: "flux-2-klein-4b",
    label: "FLUX.2 Klein",
    badge: "Budget",
    kind: "image",
    modes: ["t2i", "i2i"],
    durations: [1],
    resolutions: ["1k"],
    ratios,
    maxRefs: 4,
  },
];
type Option = {
  key: string;
  model: string;
  label: string;
  unit: "second" | "fixed" | "base";
  suggested: number;
  providerCost: number;
};
export const OPTIONS: Option[] = [
  ...hd.map((r, i) => ({
    key: `p${r.slice(0, -1)}`,
    model: "seedance",
    label: r,
    unit: "second" as const,
    suggested: [4, 8, 18][i]!,
    providerCost: [110, 240, 580][i]!,
  })),
  ...hd.map((r, i) => ({
    key: `grok_${r}`,
    model: "grok",
    label: r,
    unit: "fixed" as const,
    suggested: [20, 22, 25][i]!,
    providerCost: [498, 598, 698][i]!,
  })),
  ...hd.map((r, i) => ({
    key: `lite_${r}`,
    model: "lite",
    label: r,
    unit: "second" as const,
    suggested: i === 2 ? 5 : 1,
    providerCost: [20, 30, 140][i]!,
  })),
  {
    key: "lite_base",
    model: "lite",
    label: "Base fee",
    unit: "base",
    suggested: 2,
    providerCost: 30,
  },
  { key: "mini", model: "mini", label: "4–15s", unit: "fixed", suggested: 110, providerCost: 3282 },
  {
    key: "kling",
    model: "kling",
    label: "8s · 1080p",
    unit: "fixed",
    suggested: 100,
    providerCost: 3120,
  },
  ...["1k", "2k"].flatMap((r) =>
    ["t2i", "i2i"].map((mode) => ({
      key: `grokimg_${r}_${mode}`,
      model: "grokimg",
      label: `${r} · ${mode === "t2i" ? "Create" : "Edit"}`,
      unit: "fixed" as const,
      suggested: mode === "t2i" ? 5 : 4,
      providerCost: mode === "t2i" ? 135 : 90,
    })),
  ),
  { key: "gpt", model: "gpt", label: "1k", unit: "fixed", suggested: 5, providerCost: 100 },
  { key: "flux", model: "flux", label: "1k", unit: "fixed", suggested: 4, providerCost: 98 },
];
export function premiumCost(r: PremiumRequest, prices: Prices): number | null {
  const k =
    r.model === "seedance"
      ? `p${r.resolution.slice(0, -1)}`
      : r.model === "grokimg"
        ? `grokimg_${r.resolution}_${r.mode}`
        : ["lite", "grok"].includes(r.model)
          ? `${r.model}_${r.resolution}`
          : r.model;
  const rate = prices[k];
  if (!rate) return null;
  if (r.model === "lite")
    return prices["lite_base"] ? prices["lite_base"] + rate * r.duration : null;
  return r.model === "seedance" ? rate * r.duration : rate;
}
export function validPremium(r: PremiumRequest) {
  const m = MODELS.find((m) => m.key === r.model);
  if (
    !m ||
    !m.modes.includes(r.mode) ||
    !m.durations.includes(r.duration) ||
    !m.ratios.includes(r.ratio) ||
    !m.resolutions.includes(r.resolution) ||
    !!r.motionId !== (r.mode === "motion")
  )
    return false;
  const n = r.images.length;
  if (new Set(r.images).size !== n) return false;
  if (["i2i", "r2v"].includes(r.mode)) return n > 0 && n <= m.maxRefs;
  return n === (r.mode === "startend" ? 2 : ["i2v", "motion"].includes(r.mode) ? 1 : 0);
}
