// Shared Audio-Driven Video Editor constants. The browser offers exactly what
// the server accepts; analysis limits mirror GPT-6.3 Astra's audio limits.

export const EDITOR_STYLES = [
  {
    id: "professional-motion",
    label: "Professional Motion Edit",
    hint: "Clean cuts, bold graphics, polished pacing",
  },
  {
    id: "cinematic-documentary",
    label: "Cinematic Documentary",
    hint: "Slow cinematic shots, film colour",
  },
  {
    id: "historical-documentary",
    label: "Historical Documentary",
    hint: "Archive feel, maps and timelines",
  },
  {
    id: "fast-social",
    label: "Fast-Paced TikTok / Reels",
    hint: "Hook first, quick cuts, big captions",
  },
  { id: "educational", label: "Educational Explainer", hint: "Minimal, clear diagrams and steps" },
  { id: "vox-editorial", label: "Vox-Style Editorial", hint: "Paper collage, charts, highlights" },
  { id: "luxury-commercial", label: "Luxury Commercial", hint: "Premium brand film, elegant type" },
  { id: "kinetic-typography", label: "Kinetic Typography", hint: "Words as the main visual" },
  { id: "podcast", label: "Podcast / Talking-Head", hint: "Speaker focus, lower thirds, captions" },
  { id: "product-tutorial", label: "Product Tutorial", hint: "Screen steps, callouts, zooms" },
  { id: "travel-lifestyle", label: "Travel / Lifestyle Film", hint: "Warm, scenic, music-led" },
  { id: "music-driven", label: "Music-Driven Edit", hint: "Cuts locked to the beat" },
  { id: "corporate", label: "Corporate Presentation", hint: "Business-safe, structured, branded" },
  { id: "custom", label: "Custom Style", hint: "Describe it in your own words" },
] as const;

export type EditorStyleId = (typeof EDITOR_STYLES)[number]["id"];
export const EDITOR_STYLE_IDS = EDITOR_STYLES.map((s) => s.id) as [
  EditorStyleId,
  ...EditorStyleId[],
];

export const EDITOR_RATIOS = [
  { id: "16:9", label: "16:9", hint: "YouTube" },
  { id: "9:16", label: "9:16", hint: "TikTok / Reels" },
  { id: "1:1", label: "1:1", hint: "Square" },
  { id: "4:5", label: "4:5", hint: "Feed" },
] as const;

export type EditorRatioId = (typeof EDITOR_RATIOS)[number]["id"];
export const EDITOR_RATIO_IDS = EDITOR_RATIOS.map((r) => r.id) as [
  EditorRatioId,
  ...EditorRatioId[],
];

export const MAX_AUDIO_BYTES = 100 * 1024 * 1024;
export const MAX_AUDIO_SECONDS = 20 * 60;
export const MAX_BRAND_IMAGE_BYTES = 10 * 1024 * 1024;
export const MAX_REFERENCES = 8;

export const AUDIO_MIME_EXT: Record<string, string> = {
  "audio/mpeg": "mp3",
  "audio/mp3": "mp3",
  "audio/wav": "wav",
  "audio/x-wav": "wav",
  "audio/mp4": "m4a",
  "audio/x-m4a": "m4a",
  "audio/webm": "webm",
  "audio/ogg": "ogg",
};

export const IMAGE_MIME_EXT: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};

export function editorStyleLabel(id: string): string {
  return EDITOR_STYLES.find((s) => s.id === id)?.label ?? id;
}
