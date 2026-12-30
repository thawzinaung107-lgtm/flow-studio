import { useState, useEffect } from "react";
import { VoicePicker } from "../voice-picker";
import { listEditorVoicesFn } from "@/lib/editor.functions";
import { Button } from "@/components/ui/button";
import { EDITOR_STYLES, type EditorRatioId, type EditorStyleId } from "@/lib/editor";
import { BgmVolume, MusicControls } from "./audio-mix-drawer";
import type { HarnessMode, HarnessProject, MusicDraft, VoiceDraft } from "./studio-types";
import { spokenLanguage, type SpokenLanguage, type VoiceSettings } from "@/lib/editor-audio";

const languages: Record<SpokenLanguage, string> = {
  "": "Auto",
  my: "Burmese",
  en: "English",
  th: "Thai",
  zh: "Chinese",
  ja: "Japanese",
  ko: "Korean",
  vi: "Vietnamese",
  id: "Indonesian",
};

export const initialSetup: VoiceDraft &
  MusicDraft & {
    topic: string;
    script: string;
    shots: string;
    language: "my" | "en";
    seconds: number;
    ratio: EditorRatioId;
    style: EditorStyleId;
    volume?: number;
  } = {
  voiceId: "",
  spokenLanguage: null,
  voiceSettings: { stability: 0.5, speed: 1 },
  mode: "simple",
  title: "",
  tags: "",
  negativeTags: "",
  lyrics: "",
  topic: "",
  script: "",
  shots: "",
  prompt: "",
  instrumental: true,
  language: "en",
  seconds: 30,
  ratio: "9:16",
  style: "professional-motion",
};
export type Setup = typeof initialSetup;
const presets = [
  ["Narrated Story", "ai", "ai"],
  ["Clean VO", "ai", "off"],
  ["Music Montage", "off", "ai"],
  ["Native Audio / Silent", "off", "off"],
] as const;
const surface = "min-w-0 rounded-lg border border-[#1e232c] bg-[#11141a] p-4 space-y-3";
const field = "w-full min-w-0 rounded-md border border-[#292f38] bg-[#0b0d10] p-2 text-sm";
const chip =
  "min-h-10 shrink-0 rounded-md border border-[#1e232c] px-3 text-xs text-slate-300 aria-pressed:border-[#b8f229] aria-pressed:text-[#b8f229] md:min-h-8";
function Segments({
  music = false,
  value,
  change,
}: {
  music?: boolean;
  value: HarnessMode;
  change: (m: HarnessMode) => void;
}) {
  return (
    <div
      role="group"
      aria-label={music ? "Music" : "Voiceover"}
      className="flex min-w-0 flex-1 items-center gap-1"
    >
      <span className="w-20 text-xs text-slate-400">{music ? "Music" : "Voiceover mode"}</span>
      {(["ai", "upload", "off"] as const).map((id, i) => (
        <button
          key={id}
          aria-pressed={value === id}
          className={`${chip} flex-1 whitespace-nowrap max-sm:px-2`}
          onClick={() => change(id)}
        >
          {[music ? "AI Music" : "AI Voice", "Upload", "Off"][i]}
        </button>
      ))}
    </div>
  );
}
function Picker({ label, upload }: { label: string; upload: ((file: File) => void) | undefined }) {
  return (
    <label className="block cursor-pointer rounded border border-dashed border-slate-600 p-3 text-sm focus-within:ring-1">
      {label}
      <input
        className="sr-only"
        type="file"
        accept=".mp3,.wav,.m4a"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) upload?.(f);
          e.target.value = "";
        }}
      />
    </label>
  );
}
function VoiceBrowser({ value, select }: { value: string; select: (id: string) => void }) {
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(true);
  const [catalog, setCatalog] = useState<Awaited<ReturnType<typeof listEditorVoicesFn>>>({
    voices: [],
    defaultVoiceId: null,
  });
  useEffect(() => {
    let active = true;
    setLoading(true);
    const timer = setTimeout(
      async () => {
        try {
          const result = await listEditorVoicesFn({ data: { search: search.trim() } });
          if (active && result) setCatalog(result);
        } catch {
          if (active) setCatalog({ voices: [], defaultVoiceId: null });
        } finally {
          if (active) setLoading(false);
        }
      },
      search ? 300 : 0,
    );
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [search]);
  return (
    <VoicePicker
      voices={catalog.voices}
      value={value || catalog.defaultVoiceId || ""}
      onChange={select}
      search={search}
      onSearch={setSearch}
      loading={loading}
    />
  );
}
export function StageSetup({
  project,
  voiceoverMode,
  bgmMode,
  onVoiceover,
  onBgm,
  onModes,
  onPlan,
  onNext,
  onVoiceoverGenerate,
  onVoiceoverUpload,
  onBgmGenerate,
  onBgmUpload,
  onVolume,
  value,
  onEdit,
}: {
  project?: HarnessProject | null;
  voiceoverMode: HarnessMode;
  bgmMode: HarnessMode;
  onVoiceover: (m: HarnessMode) => void;
  onBgm: (m: HarnessMode) => void;
  onModes?: (v: HarnessMode, b: HarnessMode) => void;
  onPlan: (topic: string, lang: "en" | "my", duration: number) => void;
  onNext: () => void;
  onVoiceoverGenerate?: (s: string) => void;
  onBgmGenerate?: (() => void) | undefined;
  onVolume?: (db: number) => void;
  onVoiceoverUpload?: (f: File) => void;
  onBgmUpload?: (f: File) => void;
  value?: Setup;
  onEdit?: (patch: Partial<Setup>) => void;
}) {
  const [local, setLocal] = useState(initialSetup);
  const v = value ?? local;
  const edit = onEdit ?? ((patch: Partial<Setup>) => setLocal({ ...local, ...patch }));
  const silent = voiceoverMode === "off";
  const tracks = !silent || bgmMode !== "off";
  const text = silent ? v.shots : v.script;
  return (
    <div className="mx-auto max-w-6xl space-y-3 p-3 md:p-4">
      <div className="flex gap-2 overflow-x-auto pb-1">
        {presets.map(([label, vo, bgm]) => (
          <button
            className={chip}
            key={label}
            aria-pressed={voiceoverMode === vo && bgmMode === bgm}
            onClick={() => {
              if (onModes) onModes(vo, bgm);
              else {
                onVoiceover(vo);
                onBgm(bgm);
              }
            }}
          >
            {label}
          </button>
        ))}
      </div>
      <div className="flex flex-col gap-2 md:flex-row md:gap-4">
        <Segments value={voiceoverMode} change={onVoiceover} />
        <Segments music value={bgmMode} change={onBgm} />
      </div>
      <div className={tracks ? "grid items-start gap-3 lg:grid-cols-2" : "max-w-2xl mx-auto"}>
        <section className={surface}>
          <h2 className="font-semibold">Concept & Script</h2>
          <input
            aria-label="Topic / idea"
            className={field}
            value={v.topic}
            maxLength={2000}
            onChange={(e) => edit({ topic: e.target.value })}
            placeholder="What should this video be about?"
          />
          <div className="grid grid-cols-2 gap-2">
            <select
              className={field}
              aria-label="Language"
              value={v.language}
              onChange={(e) => edit({ language: e.target.value === "my" ? "my" : "en" })}
            >
              <option value="en">English</option>
              <option value="my">Burmese</option>
            </select>
            <label className="flex items-center gap-1 text-xs">
              <input
                className={field}
                type="number"
                min={10}
                max={300}
                list="studio-duration"
                aria-label="Duration"
                value={v.seconds || ""}
                onChange={(e) => edit({ seconds: Number(e.target.value) })}
              />
              sec
            </label>
            <datalist id="studio-duration">
              {[15, 30, 60, 90].map((n) => (
                <option key={n} value={n} />
              ))}
            </datalist>
            <select
              className={field}
              disabled={!!project?.id}
              aria-label="Aspect ratio"
              value={project?.id ? project.aspectRatio : v.ratio}
              onChange={(e) => edit({ ratio: e.target.value as EditorRatioId })}
            >
              {["9:16", "16:9", "1:1", "4:5"].map((r) => (
                <option key={r}>{r}</option>
              ))}
            </select>
            {project?.id ? (
              <span className={field}>{project.style}</span>
            ) : (
              <select
                className={field}
                aria-label="Style"
                value={v.style}
                onChange={(e) => edit({ style: e.target.value as EditorStyleId })}
              >
                {EDITOR_STYLES.filter((s) => s.id !== "custom").map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.label}
                  </option>
                ))}
              </select>
            )}
          </div>
          <Button
            variant="outline"
            disabled={!v.topic.trim() || v.seconds < 10 || v.seconds > 300}
            onClick={() => onPlan(v.topic, v.language, v.seconds)}
          >
            Generate Plan
          </Button>
          <textarea
            aria-label={silent ? "Visual shot list" : "Script"}
            className={`${field} min-h-40`}
            maxLength={20000}
            value={text}
            onChange={(e) => edit(silent ? { shots: e.target.value } : { script: e.target.value })}
            placeholder={
              silent ? "Visual shot list · one shot per line" : "Editable narration script"
            }
          />
          <p className="text-xs text-slate-400">
            {text.trim() ? text.trim().split(/\s+/).length : 0} words · target {v.seconds}s
          </p>
          <Button className="hidden md:inline-flex" variant="outline" onClick={onNext}>
            Next: Storyboard →
          </Button>
        </section>
        {tracks && (
          <div className="min-w-0 space-y-3">
            {!silent && (
              <section className={surface}>
                <h2 className="font-semibold">Voiceover</h2>
                {voiceoverMode === "ai" ? (
                  <>
                    <VoiceBrowser value={v.voiceId} select={(voiceId) => edit({ voiceId })} />
                    <label className="flex items-center justify-between gap-2 text-xs text-slate-300">
                      Spoken Language
                      <select
                        className={`${field} max-w-[55%]`}
                        value={v.spokenLanguage ?? v.language}
                        onChange={(e) => edit({ spokenLanguage: e.target.value as SpokenLanguage })}
                      >
                        {spokenLanguage.options.map((code) => (
                          <option key={code} value={code}>
                            {languages[code]}
                          </option>
                        ))}
                      </select>
                    </label>
                    <details className="text-xs text-slate-300">
                      <summary className="cursor-pointer py-1">Voice tuning</summary>
                      <div className="mt-2 grid grid-cols-2 gap-3">
                        <label>
                          Stability
                          <select
                            className={`${field} mt-1`}
                            value={v.voiceSettings.stability}
                            onChange={(e) =>
                              edit({
                                voiceSettings: {
                                  ...v.voiceSettings,
                                  stability: Number(e.target.value) as NonNullable<
                                    VoiceSettings["stability"]
                                  >,
                                },
                              })
                            }
                          >
                            <option value={0}>Creative (0.0)</option>
                            <option value={0.5}>Natural (0.5)</option>
                            <option value={1}>Robust (1.0)</option>
                          </select>
                        </label>
                        <label>
                          Speed{" "}
                          <span className="float-right tabular-nums">
                            {(v.voiceSettings.speed ?? 1).toFixed(2)}×
                          </span>
                          <input
                            type="range"
                            aria-label="Speed"
                            min={0.85}
                            max={1.15}
                            step={0.01}
                            className="block h-10 w-full accent-[#b8f229]"
                            value={v.voiceSettings.speed}
                            onChange={(e) =>
                              edit({
                                voiceSettings: {
                                  ...v.voiceSettings,
                                  speed: Number(e.target.value),
                                },
                              })
                            }
                          />
                        </label>
                      </div>
                    </details>
                    <Button
                      variant="outline"
                      disabled={!v.script.trim()}
                      onClick={() => onVoiceoverGenerate?.(v.script)}
                    >
                      Generate Voiceover
                    </Button>
                  </>
                ) : (
                  <Picker label="Choose MP3/WAV/M4A" upload={onVoiceoverUpload} />
                )}
                {project?.audioPath && (
                  <audio className="w-full" controls src={project.audioPath} />
                )}
              </section>
            )}
            {bgmMode !== "off" && (
              <section className={surface}>
                <h2 className="font-semibold">Background Music</h2>
                {bgmMode === "ai" ? (
                  <MusicControls
                    value={v}
                    edit={edit}
                    onGenerate={onBgmGenerate}
                    hasTrack={!!project?.bgmPath}
                  />
                ) : (
                  <Picker label="Choose music file" upload={onBgmUpload} />
                )}
                {project?.bgmPath && (
                  <audio className="h-10 w-full" controls preload="none" src={project.bgmPath} />
                )}
                <BgmVolume
                  project={{
                    bgmMode,
                    voiceoverMode,
                    bgmVolumeDb: project?.bgmVolumeDb ?? v.volume ?? (silent ? -4 : -22),
                  }}
                  onVolume={onVolume ?? ((volume) => edit({ volume }))}
                />
              </section>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
