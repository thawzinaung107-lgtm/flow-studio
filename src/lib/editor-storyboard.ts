// Pure storyboard parsing/validation shared by server and tests.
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
export function parseStoryboard(raw: string, durationSeconds: number): Storyboard | null {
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
  for (const item of rawScenes) {
    if (!item || typeof item !== "object") continue;
    const scene = item as Record<string, unknown>;
    const start = Math.max(0, num(scene["start"], scenes.at(-1)?.end ?? 0));
    const end = Math.min(durationSeconds, Math.max(start + 0.5, num(scene["end"], start + 3)));
    const narration = str(scene["narration"]);
    const visualPrompt = str(scene["visualPrompt"] ?? scene["visual_prompt"]);
    if (start >= durationSeconds || (!narration && !visualPrompt)) continue;
    scenes.push({
      start: Math.round(start * 100) / 100,
      end: Math.round(end * 100) / 100,
      narration,
      visualPrompt,
      onScreenText: str(scene["onScreenText"] ?? scene["on_screen_text"], 200),
      motion: str(scene["motion"], 300),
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

export function storyboardPrompt(input: {
  styleLabel: string;
  customStyle?: string | null;
  aspectRatio: string;
  durationSeconds: number;
  segments: TranscriptSegment[];
}): string {
  const transcript = input.segments
    .map((s) => `[${s.start.toFixed(1)}-${s.end.toFixed(1)}s] ${s.text}`)
    .join("\n");
  return [
    "You are the storyboard director for an audio-driven video editor.",
    `Editing style: ${input.customStyle || input.styleLabel}. Aspect ratio: ${input.aspectRatio}.`,
    `Voice-over duration: ${input.durationSeconds.toFixed(1)} seconds.`,
    "The transcript below came from speech recognition and may contain errors;",
    "correct obvious recognition mistakes from context, keep the original language,",
    "and never invent claims the narration does not make.",
    "Use at most 60 scenes to cover the ENTIRE recording. Aim for 3-8 seconds per scene, using longer scenes when needed to fit the limit.",
    "Reply with ONLY a JSON object, no markdown, in this shape:",
    '{"title":"...","summary":"...","scenes":[{"start":0,"end":4.5,"narration":"exact narration for this scene, corrected","visualPrompt":"detailed image/video generation prompt for this scene","onScreenText":"short caption or empty","motion":"camera/motion-graphics direction"}]}',
    "Scene times must cover the whole voice-over in order without gaps.",
    "",
    "Transcript:",
    transcript,
  ].join("\n");
}
