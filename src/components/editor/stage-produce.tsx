import { useState } from "react";
import { AudioLines, Eye, RotateCw, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SceneMedia, type PreviewProject } from "./preview-drawer";

function statusLabel(status: string | null | undefined, generating: boolean) {
  if (status === "succeeded") return "Ready";
  if (!status) return generating ? "Generating" : "Not generated";
  if (["queued", "running", "dispatching"].includes(status)) return "Generating";
  if (["failed", "canceled", "cancelled"].includes(status)) return "Retry needed";
  return "Under review";
}
export function StageProduce({
  project,
  onAssets,
  onAudio,
  onPreview,
  onRegenerate,
  onGenerateBgm,
  onNext,
  busy = false,
}: {
  project: PreviewProject;
  onAssets: () => void;
  onAudio: () => void;
  onPreview: () => void;
  onRegenerate: (index: number) => void;
  onGenerateBgm: () => void;
  onNext: () => void;
  busy?: boolean;
}) {
  const [timeline, setTimeline] = useState(false);
  const scenes = project.storyboard?.scenes ?? [];
  const ready =
    project.scenes?.done ??
    project.sceneItems?.filter((item) => item.status === "succeeded").length ??
    0;
  const voice = project.voiceoverMode !== "off";
  const music = project.bgmMode !== "off";
  const volume = project.bgmVolumeDb ?? (voice ? -22 : -4);
  const locked =
    busy ||
    !!project.scenes?.active ||
    !["storyboard", "done", "failed"].includes(project.status) ||
    project.sceneItems?.some((item) => statusLabel(item.status, false) === "Under review");
  const aspect =
    project.aspectRatio === "9:16"
      ? "aspect-[9/16]"
      : project.aspectRatio === "1:1"
        ? "aspect-square"
        : "aspect-video";
  return (
    <section className="space-y-3 p-3 sm:p-4">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <Button variant="outline" onClick={onAssets}>
          <Users />
          Cast &amp; Assets ({project.assets?.length ?? 0})
        </Button>
        <Button variant="outline" onClick={onAudio}>
          <AudioLines />
          Audio Mix
        </Button>
        <Button variant="outline" onClick={onPreview}>
          <Eye />
          Preview
        </Button>
        <span className="tabular-nums text-slate-300" aria-live="polite">
          {ready}/{scenes.length} ready · {project.aspectRatio}
        </span>
        <div className="ml-auto flex rounded-lg border border-[#1e232c] p-1">
          {["Grid", "Timeline"].map((name, index) => (
            <button
              type="button"
              key={name}
              aria-pressed={timeline === !!index}
              className="rounded px-3 py-2 aria-pressed:bg-[#b8f229] aria-pressed:text-[#0b0d10]"
              onClick={() => setTimeline(!!index)}
            >
              {name}
            </button>
          ))}
        </div>
      </div>
      {!scenes.length && (
        <p className="text-sm text-slate-400">Approve a storyboard to start generating scenes.</p>
      )}
      <div
        className={
          timeline
            ? "flex snap-x gap-3 overflow-x-auto pb-2"
            : "grid grid-cols-2 gap-2.5 sm:gap-3 md:grid-cols-3 xl:grid-cols-4"
        }
      >
        {scenes.map((scene, index) => {
          const item = project.sceneItems?.[index];
          const label = statusLabel(item?.status, project.status === "generating");
          return (
            <article
              key={index}
              className={`min-w-0 overflow-hidden rounded-xl border border-[#1e232c] bg-[#11141a] ${timeline ? "w-56 shrink-0 snap-start" : ""}`}
            >
              <div
                className={`relative grid place-items-center overflow-hidden bg-black/40 ${aspect}`}
              >
                {item?.previewUrl ? (
                  <SceneMedia item={item} index={index} />
                ) : (
                  <span
                    className={`text-xs text-slate-400 ${label === "Generating" ? "motion-safe:animate-pulse" : ""}`}
                  >
                    {label === "Ready" ? "Preview unavailable" : label}
                  </span>
                )}
                <span className="absolute left-2 top-2 rounded-full bg-black/75 px-2 py-1 text-xs tabular-nums">
                  {(scene.end - scene.start).toFixed(1)}s
                </span>
                <button
                  type="button"
                  className="absolute right-1 top-1 grid size-11 place-items-center rounded-full bg-black/75 text-white hover:bg-black disabled:opacity-50"
                  aria-label={`Regenerate scene ${index + 1}`}
                  title="Regenerate"
                  disabled={locked || label === "Generating"}
                  onClick={() => onRegenerate(index)}
                >
                  <RotateCw className="size-4" />
                </button>
              </div>
              <div className="space-y-1 p-2.5 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-1">
                  <h3 className="font-semibold">Scene {index + 1}</h3>
                  <span
                    className={`rounded-full border border-[#29313d] px-2 py-0.5 text-[11px] ${label === "Retry needed" ? "text-amber-200" : "text-slate-300"}`}
                  >
                    {label}
                  </span>
                </div>
                {timeline && (
                  <p className="tabular-nums text-slate-400">
                    {scene.start.toFixed(1)}s – {scene.end.toFixed(1)}s
                  </p>
                )}
                <p className="line-clamp-2 text-slate-300 [overflow-wrap:anywhere]">
                  {scene.visualPrompt}
                </p>
              </div>
            </article>
          );
        })}
      </div>
      <footer className="sticky bottom-16 flex flex-wrap items-center gap-2 rounded-xl border border-[#1e232c] bg-[#11141a] px-3 py-2 text-xs md:bottom-0 md:flex-nowrap md:gap-4">
        <button
          type="button"
          className="flex min-h-9 items-center gap-2 rounded-full bg-[#1e232c] px-3"
          onClick={onAudio}
        >
          <AudioLines className="size-4" />
          {voice && <span>VO</span>}
          {music && <span>BGM {volume} dB</span>}
          {!voice && !music && "Native Audio"}
        </button>
        {project.bgmMode === "ai" && !project.bgmUrl && !project.bgmPath && (
          <Button
            size="sm"
            variant="outline"
            disabled={busy || project.status === "rendering"}
            onClick={onGenerateBgm}
          >
            Generate BGM
          </Button>
        )}
        {project.subtitles !== false && <span>Subtitles</span>}
        <span className="ml-auto text-slate-300">
          {scenes.length} scenes • {(scenes.at(-1)?.end ?? 0).toFixed(1)}s
        </span>
        <Button
          className="hidden bg-[#b8f229] text-[#0b0d10] hover:bg-[#ccff4e] md:flex"
          onClick={onNext}
        >
          Continue to Export →
        </Button>
      </footer>
    </section>
  );
}
