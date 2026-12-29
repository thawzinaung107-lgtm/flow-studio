// Pure storyboard parsing/validation shared by server and tests.
import { MAX_PROMPT_CHARS } from "./catalog";

export type EditorAssetKind = "character" | "location" | "prop" | "style";

export interface EditorAsset {
  id: string;
  kind: EditorAssetKind;
  name: string;
  description: string;
  imageInputId?: string | null | undefined;
}
export interface TranscriptSegment {
  start: number;
  end: number;
  text: string;
}

export interface StoryboardScene {
  start: number;
  end: number;
  narration: string;
  visualPrompt: string;
  onScreenText: string;
  motion: string;
  assetIds?: string[] | undefined;
}

export interface Storyboard {
  title: string;
  summary: string;
  scenes: StoryboardScene[];
}

function num(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function str(value: unknown, max = 2000): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

/** Parses the model's storyboard JSON; returns null when it is unusable. */
export function parseStoryboard(
  raw: string,
  durationSeconds: number,
  segments?: TranscriptSegment[],
): Storyboard | null {
  const match = raw.match(/\{[\s\S]*\}/);
  if (!match) return null;
  let data: unknown;
  try {
    data = JSON.parse(match[0]);
  } catch {
    return null;
  }
  if (!data || typeof data !== "object") return null;
  const obj = data as Record<string, unknown>;
  const rawScenes = Array.isArray(obj["scenes"]) ? obj["scenes"] : [];
  const scenes: StoryboardScene[] = [];
  if (rawScenes.length > 60 || !Number.isFinite(durationSeconds) || durationSeconds <= 0)
    return null;
  // Only fresh analyses have transcript references. Never snap saved manual edits.
  const anchored = segments?.length && rawScenes.some((s) => s?.startSegment != null);
  let previous = -1;
  for (const item of rawScenes) {
    if (!item || typeof item !== "object") continue;
    const scene = item as Record<string, unknown>;
    let start = Math.max(0, num(scene["start"], scenes.at(-1)?.end ?? 0));
    if (anchored && segments) {
      const index = num(scene["startSegment"], -1);
      const segment = segments[index];
      if (
        !Number.isInteger(index) ||
        !segment ||
        index <= previous ||
        (previous === -1 && index !== 0) ||
        !Number.isFinite(segment.start) ||
        segment.start < 0 ||
        segment.start >= durationSeconds ||
        segment.start <= (scenes.at(-1)?.start ?? -1)
      )
        return null;
      start = segment.start;
      previous = index;
    }
    const end = Math.min(durationSeconds, Math.max(start + 0.5, num(scene["end"], start + 3)));
    const narration = str(scene["narration"]);
    const visualPrompt = str(scene["visualPrompt"] ?? scene["visual_prompt"]);
    if (start >= durationSeconds || (!narration && !visualPrompt)) {
      if (anchored) return null;
      continue;
    }
    scenes.push({
      start: Math.round(start * 100) / 100,
      end: Math.round(end * 100) / 100,
      narration,
      visualPrompt,
      onScreenText: str(scene["onScreenText"] ?? scene["on_screen_text"], 200),
      motion: str(scene["motion"], 300),
      ...(Array.isArray(scene["assetIds"])
        ? {
            assetIds: scene["assetIds"]
              .filter((id): id is string => typeof id === "string")
              .slice(0, 100),
          }
        : {}),
    });
  }
  if (!scenes.length) return null;
  scenes.sort((a, b) => a.start - b.start);
  // Concatenation uses durations, while captions use absolute times. Keep them aligned.
  const duration = Math.round(durationSeconds * 100) / 100;
  scenes[0]!.start = 0;
  for (const [i, scene] of scenes.entries()) {
    scene.end = scenes[i + 1]?.start ?? duration;
    if (scene.end <= scene.start) return null;
  }
  return {
    title: str(obj["title"], 160),
    summary: str(obj["summary"], 1000),
    scenes,
  };
}

export function sceneAssets(scene: StoryboardScene, assets: EditorAsset[]) {
  const selected = new Set(scene.assetIds ?? []);
  return assets.filter((asset) => asset.kind === "style" || selected.has(asset.id));
}

/** Adds tagged assets and project-wide style descriptions to a scene prompt. */
export function composeScenePromptWithAssets(
  scene: StoryboardScene,
  assets: EditorAsset[],
): string {
  const labels: Record<EditorAssetKind, string> = {
    character: "Character",
    location: "Location",
    prop: "Prop",
    style: "Style",
  };
  const restriction =
    "\nNo text, no letters, no numbers, no watermark, no typography. No Burmese calligraphy or writing on scrolls, books, signs, maps, or banners.";
  return (
    [
      scene.visualPrompt || scene.narration,
      ...sceneAssets(scene, assets).map(
        (asset) => `${labels[asset.kind]}: ${asset.name} — ${asset.description}`,
      ),
    ]
      .join("\n")
      .slice(0, MAX_PROMPT_CHARS - restriction.length) + restriction
  );
}

export function storyboardPrompt(input: {
  styleLabel: string;
  customStyle?: string | null;
  aspectRatio: string;
  durationSeconds: number;
  segments: TranscriptSegment[];
  scriptDraft?: string | null;
}): string {
  const transcript = input.segments
    .map((s, i) => `#${i} [${s.start.toFixed(2)}-${s.end.toFixed(2)}s] ${s.text}`)
    .join("\n");
  return [
    "You are the storyboard director for an audio-driven video editor.",
    `Editing style: ${input.customStyle || input.styleLabel}. Aspect ratio: ${input.aspectRatio}.`,
    `Voice-over duration: ${input.durationSeconds.toFixed(1)} seconds.`,
    "The transcript below came from speech recognition and may contain errors;",
    "correct obvious recognition mistakes from context, keep the original language,",
    "and never invent claims the narration does not make.",
    ...(input.scriptDraft
      ? [
          "Use the script draft as the authoritative spelling reference for Burmese names, dates, and numbers, correcting recognition errors. Match spoken timestamps and never invent unvoiced lines.",
          "Script draft:",
          input.scriptDraft,
        ]
      : []),
    "Use at most 60 scenes to cover the ENTIRE recording. Aim for 3-8 seconds per scene, using longer scenes when needed to fit the limit.",
    "Group consecutive whole transcript segments. startSegment is the first segment index for each scene. Start at 0, then use strictly increasing indices. Never split or skip segments.",
    "Match each visual to the words in its group. Keep years and names in narration or short onScreenText only. Describe a full scene without written text, calendar pages, numeric displays or empty title panels.",
    "Visual prompts must specify: no text, no letters, no numbers, no watermark, no typography; no Burmese calligraphy or writing on scrolls, books, signs, maps, or banners.",
    "Keep the complete spoken wording in narration. No summaries, repeated headings, or ellipses in place of omitted words.",
    "Reply with ONLY a JSON object, no markdown, in this shape:",
    '{"title":"...","summary":"...","scenes":[{"startSegment":0,"start":0,"end":4.5,"narration":"exact narration for this scene, corrected","visualPrompt":"detailed image/video generation prompt for this scene","onScreenText":"short title or empty","motion":"camera/motion-graphics direction"}]}',
    "Scene times must cover the whole voice-over in order without gaps.",
    "",
    "Transcript:",
    transcript,
  ].join("\n");
}
