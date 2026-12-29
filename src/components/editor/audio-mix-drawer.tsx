import { useState } from "react";
import { Button } from "@/components/ui/button";
import { StudioSheet, type PreviewProject } from "./preview-drawer";

export function BgmVolume({
  project,
  onVolume,
  disabled,
}: {
  project: PreviewProject;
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
  onBgmUpload,
  onSubtitles,
  busy,
}: {
  open: boolean;
  project: PreviewProject;
  onClose: () => void;
  onVolume: (value: number) => void;
  onRegenerateVoice: () => void;
  onRegenerateBgm: (prompt: string) => void;
  onBgmUpload: (file: File) => void;
  onSubtitles: (enabled: boolean) => void;
  busy?: boolean;
}) {
  const [mood, setMood] = useState<string | null>(null);
  const prompt = mood ?? project.bgmPrompt ?? "Instrumental background music";
  return (
    <StudioSheet open={open} title="Audio Mix" onClose={onClose}>
      <fieldset className="space-y-4 text-sm" disabled={busy || project.status === "rendering"}>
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
              <>
                <label className="block text-xs">
                  BGM mood
                  <input
                    className="mt-2 block w-full rounded border border-[#1e232c] bg-[#0b0d10] p-3 text-base"
                    value={prompt}
                    maxLength={300}
                    onChange={(event) => setMood(event.target.value)}
                  />
                </label>
                <Button
                  variant="outline"
                  disabled={!prompt.trim()}
                  onClick={() => onRegenerateBgm(prompt.trim())}
                >
                  {project.bgmUrl ? "Regenerate Music" : "Generate Music"}
                </Button>
              </>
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
