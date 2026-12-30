import { useState } from "react";
import { Button } from "@/components/ui/button";
import { StudioSheet, type PreviewProject } from "./preview-drawer";
import type { MusicDraft } from "./studio-types";

const moods = ["Cinematic", "Lofi Chill", "Warm Acoustic", "Upbeat Tech", "Dramatic Suspense"];
const field =
  "mt-1 block w-full min-w-0 rounded-md border border-[#292f38] bg-[#0b0d10] p-2 text-sm";

export function MusicControls({
  value,
  edit,
  onGenerate,
  hasTrack,
}: {
  value: MusicDraft;
  edit: (patch: Partial<MusicDraft>) => void;
  onGenerate: (() => void) | undefined;
  hasTrack: boolean;
}) {
  const custom = value.mode === "custom";
  const style = custom ? value.tags : value.prompt;
  return (
    <div className="min-w-0 space-y-2 text-xs text-slate-300">
      <div role="group" aria-label="Music settings" className="flex items-center gap-1">
        {(["simple", "custom"] as const).map((mode) => (
          <button
            key={mode}
            type="button"
            aria-pressed={value.mode === mode}
            className="rounded-md px-3 py-2 aria-pressed:bg-[#292f38] aria-pressed:text-[#b8f229]"
            onClick={() => edit({ mode })}
          >
            {mode === "simple" ? "Simple" : "Custom"}
          </button>
        ))}
        <label className="ml-auto flex items-center gap-1.5 py-2">
          <input
            type="checkbox"
            className="size-4 accent-[#b8f229]"
            checked={value.instrumental}
            onChange={(e) => edit({ instrumental: e.target.checked })}
          />
          Instrumental
        </label>
      </div>
      <div className="flex flex-wrap gap-1">
        {moods.map((mood) => (
          <button
            key={mood}
            type="button"
            aria-pressed={style === mood}
            className="rounded-full border border-[#303641] px-2 py-1.5 hover:bg-white/5 aria-pressed:border-[#b8f229] aria-pressed:text-[#b8f229]"
            onClick={() => edit(custom ? { tags: mood } : { prompt: mood })}
          >
            {mood}
          </button>
        ))}
      </div>
      {custom ? (
        <>
          <label className="block">
            Track Title
            <input
              className={field}
              value={value.title}
              maxLength={80}
              onChange={(e) => edit({ title: e.target.value })}
            />
          </label>
          <label className="block">
            Style &amp; Tempo Tags
            <textarea
              className={field}
              rows={2}
              maxLength={1000}
              value={value.tags}
              placeholder={value.prompt || "Acoustic guitar, warm, 90 BPM"}
              onChange={(e) => edit({ tags: e.target.value })}
            />
          </label>
          <label className="block">
            Exclude (Negative Tags)
            <input
              className={field}
              maxLength={1000}
              value={value.negativeTags}
              placeholder="Heavy drums, distortion"
              onChange={(e) => edit({ negativeTags: e.target.value })}
            />
          </label>
          {!value.instrumental && (
            <label className="block">
              Lyrics
              <textarea
                className={field}
                rows={4}
                maxLength={5000}
                value={value.lyrics}
                onChange={(e) => edit({ lyrics: e.target.value })}
              />
            </label>
          )}
        </>
      ) : (
        <textarea
          className={field}
          aria-label="BGM mood prompt"
          placeholder="Music mood and tempo"
          rows={2}
          maxLength={3000}
          value={value.prompt}
          onChange={(e) => edit({ prompt: e.target.value })}
        />
      )}
      <Button
        variant="outline"
        disabled={!style.trim() && !value.prompt.trim()}
        onClick={onGenerate}
      >
        {hasTrack ? "Regenerate Music" : "Generate Music"}
      </Button>
    </div>
  );
}

export function BgmVolume({
  project,
  onVolume,
  disabled,
}: {
  project: Pick<PreviewProject, "bgmMode" | "voiceoverMode" | "bgmVolumeDb">;
  onVolume: (db: number) => void;
  disabled?: boolean;
}) {
  const [draft, setDraft] = useState<number | null>(null);
  if (project.bgmMode === "off") return null;
  const current = project.bgmVolumeDb ?? (project.voiceoverMode === "off" ? -4 : -22);
  const level = draft ?? current;
  function commit() {
    if (draft !== null && draft !== current) onVolume(draft);
    setDraft(null);
  }
  return (
    <label className="block text-sm">
      BGM volume <span className="float-right tabular-nums">{level} dB</span>
      <input
        type="range"
        aria-label="BGM volume"
        className="block h-10 w-full accent-[#b8f229]"
        min={-36}
        max={0}
        disabled={disabled}
        value={level}
        onChange={(event) => setDraft(Number(event.target.value))}
        onBlur={commit}
        onKeyUp={commit}
        onPointerUp={commit}
        onPointerCancel={() => setDraft(null)}
      />
    </label>
  );
}

export function AudioMixDrawer({
  open,
  project,
  onClose,
  onVolume,
  onRegenerateVoice,
  onRegenerateBgm,
  value,
  onEdit,
  onBgmUpload,
  onSubtitles,
  busy,
}: {
  open: boolean;
  project: PreviewProject;
  onClose: () => void;
  onVolume: (value: number) => void;
  onRegenerateVoice: () => void;
  onRegenerateBgm: () => void;
  value: MusicDraft;
  onEdit: (patch: Partial<MusicDraft>) => void;
  onBgmUpload: (file: File) => void;
  onSubtitles: (enabled: boolean) => void;
  busy?: boolean;
}) {
  return (
    <StudioSheet open={open} title="Audio Mix" onClose={onClose}>
      <fieldset
        className="min-w-0 space-y-4 text-sm"
        disabled={busy || project.status === "rendering"}
      >
        {project.voiceoverMode !== "off" && (
          <section className="space-y-2">
            <h3 className="font-medium">Voiceover</h3>
            {project.audioUrl && (
              <audio className="h-10 w-full" controls preload="none" src={project.audioUrl} />
            )}
            {project.voiceoverMode === "ai" && (
              <Button variant="outline" onClick={onRegenerateVoice}>
                {project.audioUrl ? "Regenerate Voiceover" : "Generate Voiceover"}
              </Button>
            )}
          </section>
        )}
        {project.bgmMode !== "off" && (
          <section className="space-y-2">
            <h3 className="font-medium">Background Music</h3>
            {project.bgmUrl && (
              <audio className="h-10 w-full" controls preload="none" src={project.bgmUrl} />
            )}
            {project.bgmMode === "ai" && (
              <MusicControls
                value={value}
                edit={onEdit}
                onGenerate={onRegenerateBgm}
                hasTrack={!!project.bgmUrl}
              />
            )}
            <label className="block text-xs">
              Upload Music
              <input
                type="file"
                accept="audio/mpeg,audio/wav,audio/mp4,.mp3,.wav,.m4a"
                className="mt-2 block w-full file:mr-2 file:rounded file:bg-[#1e232c] file:px-3 file:py-2 file:text-white"
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  if (file) onBgmUpload(file);
                  event.target.value = "";
                }}
              />
            </label>
            <BgmVolume project={project} onVolume={onVolume} />
          </section>
        )}
        <label className="flex min-h-11 items-center gap-2">
          <input
            type="checkbox"
            checked={project.subtitles !== false}
            className="accent-[#b8f229]"
            onChange={(event) => onSubtitles(event.target.checked)}
          />{" "}
          Subtitles
        </label>
      </fieldset>
    </StudioSheet>
  );
}
