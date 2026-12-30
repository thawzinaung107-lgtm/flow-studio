import {
  confirmEditorUploadsFn,
  createEditorProjectFn,
  createHarnessProjectFn,
  studioUploadFn,
  uploadProjectBgmFn,
  confirmProjectBgmUploadFn,
  generateHarnessPlanFn,
  getEditorProjectFn,
} from "@/lib/editor.functions";
import type { Storyboard } from "@/lib/editor-storyboard";
import { musicSettings } from "@/lib/editor-audio";
import type { Setup } from "./stage-setup";
import type { HarnessMode, StudioModeQuote } from "./studio-types";
export type Detail = NonNullable<Awaited<ReturnType<typeof getEditorProjectFn>>>;
export function check<T extends { ok: boolean }>(result: T): asserts result is T & { ok: true } {
  if (!result.ok) throw new Error("action");
}
function putFile(url: string, file: File, onProgress?: (percent: number) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open("PUT", url);
    request.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress?.(Math.round((event.loaded / event.total) * 100));
    };
    request.onload = () =>
      request.status >= 200 && request.status < 300 ? resolve() : reject(new Error("upload"));
    request.onerror = () => reject(new Error("upload"));
    request.onabort = request.onerror;
    request.send(file);
  });
}
function fileMeta(file: File) {
  return {
    name: file.name,
    mime:
      (
        {
          "audio/x-wav": "audio/wav",
          "audio/x-m4a": "audio/mp4",
          "audio/mp3": "audio/mpeg",
        } as Record<string, string>
      )[file.type] ?? file.type,
    bytes: file.size,
  };
}

export function voicePreferences(setup: Setup) {
  return {
    ...(setup.voiceId && { voiceId: setup.voiceId }),
    conceptLanguage: setup.language,
    followConcept: setup.spokenLanguage === null,
    languageCode: setup.spokenLanguage ?? setup.language,
    voiceSettings: setup.voiceSettings,
  };
}
export function audioDraft(setup: Setup) {
  return {
    ...voicePreferences(setup),
    bgmPrompt: setup.prompt,
    instrumental: setup.instrumental,
    musicSettings: musicSettings(setup.instrumental, setup),
  };
}
export async function create(
  setup: Setup,
  voiceoverMode: HarnessMode,
  bgmMode: HarnessMode,
  progress: (n: number) => void,
  audio?: File,
) {
  const base = { style: setup.style, aspectRatio: setup.ratio };
  const result = audio
    ? await createEditorProjectFn({ data: { ...base, audio: fileMeta(audio) } })
    : await createHarnessProjectFn({
        data: {
          ...base,
          topicPrompt: setup.topic,
          ...audioDraft(setup),
          bgmVolumeDb: setup.volume,
          voiceoverMode,
          bgmMode,
        },
      });
  check(result);
  if (audio) {
    const upload = result.uploads.find((u) => u.kind === "audio");
    if (!upload) throw new Error("upload");
    progress(0);
    await putFile(upload.url, audio, progress);
    check(await confirmEditorUploadsFn({ data: { projectId: result.projectId } }));
  }
  return result.projectId;
}
export async function upload(
  project: Detail,
  kind: "logo" | "voice-over" | "bgm",
  file: File,
  progress: (n: number) => void,
) {
  const data = { projectId: project.id, revision: project.revision, file: fileMeta(file) };
  progress(0);
  if (kind === "bgm") {
    const result = await uploadProjectBgmFn({ data });
    check(result);
    await putFile(result.url, file, progress);
    check(
      await confirmProjectBgmUploadFn({
        data: { projectId: project.id, bytes: file.size, mime: data.file.mime },
      }),
    );
    return;
  }
  const result = await studioUploadFn({ data: { ...data, kind, confirm: false } });
  if (!result.ok || !result.url) throw new Error("upload");
  await putFile(result.url, file, progress);
  check(await studioUploadFn({ data: { ...data, kind, confirm: true } }));
}
export function outline(
  plan: Extract<Awaited<ReturnType<typeof generateHarnessPlanFn>>, { ok: true }>,
): Storyboard {
  let cursor = 0;
  let elapsed = 0;
  return {
    title: plan.title,
    summary: "",
    scenes: plan.sceneOutline.map((s) => {
      const start = cursor;
      elapsed += s.durationSec;
      cursor = Math.round(elapsed * 100) / 100;
      return {
        start,
        end: cursor,
        narration: "",
        motion: "",
        visualPrompt: s.visualPrompt,
        onScreenText: s.caption ?? "",
      };
    }),
  };
}
export function applyText(
  board: Storyboard | null,
  setup: Setup,
  silent: boolean,
): Storyboard | null {
  const lines = setup.shots
    .split(/\n/)
    .map((x) => x.trim())
    .filter(Boolean);
  if (
    silent &&
    lines.length &&
    lines.join("\n") !== board?.scenes.map((s) => s.visualPrompt).join("\n")
  ) {
    if (lines.length > 60 || setup.seconds < 10 || setup.seconds > 300) throw new Error("shots");
    const at = (i: number) => Math.round(((setup.seconds * i) / lines.length) * 100) / 100;
    return {
      title: board?.title ?? setup.topic.slice(0, 160),
      summary: "",
      scenes: lines.map((visualPrompt, i) => ({
        ...((lines.length === board?.scenes.length && board.scenes[i]) || {
          motion: "",
          onScreenText: "",
          narration: "",
          start: at(i),
          end: at(i + 1),
        }),
        visualPrompt,
      })),
    };
  }
  if (!board || silent || !setup.script) return board;
  const words = setup.script.trim().split(/\s+/);
  const units = words.length >= board.scenes.length ? words : Array.from(setup.script);
  const at = (i: number) => Math.round((i * units.length) / board.scenes.length);
  return {
    ...board,
    scenes: board.scenes.map((scene, i) => ({
      ...scene,
      narration: units.slice(at(i), at(i + 1)).join(units === words ? " " : ""),
    })),
  };
}

// Resolve on every render/action: a stale catalog key must never be submitted
// with another model's estimate. Older quote responses need no model selection.
export function selectedModelOffer(
  offer: StudioModeQuote | null | undefined,
  modelKey?: string,
): StudioModeQuote | null | undefined {
  if (!offer?.models) return offer;
  const selected = offer.models.find((model) => model.modelKey === modelKey);
  const cheapest = offer.models.reduce<(typeof offer.models)[number] | undefined>(
    (best, model) => (!best || model.perScene < best.perScene ? model : best),
    undefined,
  );
  const model = selected ?? cheapest;
  return model ? { ...offer, ...model } : null;
}
