import { useEffect, useState, type ReactNode } from "react";
import { ChevronLeft, ChevronRight, Play, Square } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import type { HarnessProject, StudioSceneItem } from "./studio-types";

export type PreviewProject = HarnessProject & {
  logoUrl?: string | null;
  hasLogo?: boolean;
  audioUrl?: string | null;
  bgmUrl?: string | null;
  updatedAt?: string | null;
  subtitles?: boolean;
  logoEnabled?: boolean;
};
export type OverlayProps = {
  project: PreviewProject;
  onSubtitles: (enabled: boolean) => void;
  onLogo: (enabled: boolean) => void;
  onLogoUpload: (file: File) => void;
  onBrandColor: (color: string) => void;
  busy?: boolean;
};

export function StudioSheet({
  open,
  onClose,
  title,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
}) {
  return (
    <Sheet
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <SheetContent
        side="bottom"
        aria-describedby={undefined}
        className="max-h-[92dvh] overflow-y-auto rounded-t-xl border-[#1e232c] bg-[#11141a] p-4 pb-[max(1rem,env(safe-area-inset-bottom))] text-[#f3f5f7] md:inset-y-0 md:left-auto md:h-full md:max-h-none md:w-[26rem] md:rounded-none md:border-l md:border-t-0 md:data-[state=open]:slide-in-from-right md:data-[state=closed]:slide-out-to-right"
      >
        <SheetTitle className="mb-3 text-sm text-inherit">{title}</SheetTitle>
        {children}
      </SheetContent>
    </Sheet>
  );
}

export function SceneMedia({
  item,
  index,
  playing = false,
}: {
  item: StudioSceneItem | undefined;
  index: number;
  playing?: boolean;
}) {
  if (!item?.previewUrl && !item?.clipUrl) return null;
  const label = `Scene ${index + 1} preview`;
  return item.clipUrl || (item.previewType ?? item.kind) === "video" ? (
    <video
      aria-label={label}
      src={item.clipUrl ?? item.previewUrl ?? undefined}
      poster={item.previewType === "image" ? (item.previewUrl ?? undefined) : undefined}
      className="size-full object-cover"
      muted
      playsInline
      autoPlay={playing}
      preload="metadata"
    />
  ) : (
    <img
      src={item.previewUrl ?? undefined}
      alt={label}
      loading="lazy"
      className="size-full object-cover"
    />
  );
}

export function ScenePreview({ project }: { project: PreviewProject }) {
  const [index, setIndex] = useState(0);
  const [playing, setPlaying] = useState(false);
  const scenes = project.storyboard?.scenes ?? [];
  const position = Math.min(index, Math.max(0, scenes.length - 1));
  const scene = scenes[position];
  const duration = scene ? scene.end - scene.start : 0;
  const item = project.sceneItems?.[position];
  useEffect(() => {
    if (!playing) return;
    const timeout = window.setTimeout(
      () => {
        if (position + 1 >= scenes.length) setPlaying(false);
        else setIndex(position + 1);
      },
      Math.max(0.1, duration) * 1000,
    );
    return () => window.clearTimeout(timeout);
  }, [playing, position, scenes.length, duration]);
  const shape =
    project.aspectRatio === "9:16"
      ? "aspect-[9/16] max-w-[32dvh]"
      : project.aspectRatio === "1:1"
        ? "aspect-square max-w-[56dvh]"
        : "aspect-video";
  return (
    <div className="space-y-2">
      <div
        className={`relative mx-auto grid w-full place-items-center overflow-hidden rounded-lg bg-black ${shape}`}
      >
        {item?.clipUrl || item?.previewUrl ? (
          <SceneMedia
            key={`${position}-${playing}`}
            item={item}
            index={position}
            playing={playing}
          />
        ) : (
          <p className="line-clamp-5 px-4 text-center text-sm text-slate-400">
            {scene?.visualPrompt || "Create a storyboard to preview scenes."}
          </p>
        )}
        {project.logoUrl && project.logoEnabled !== false && (
          <img
            alt="Logo"
            className="absolute right-[3%] top-[3%] size-[10%] object-contain"
            src={project.logoUrl}
          />
        )}
        {scene && (
          <div className="absolute inset-x-3 bottom-[8%] space-y-1 text-center text-sm font-medium [overflow-wrap:anywhere]">
            {scene.onScreenText && (
              <div>
                <span
                  className="box-decoration-clone rounded bg-black/80 px-2"
                  style={{ color: project.brandColor ?? "#ffffff" }}
                >
                  {scene.onScreenText}
                </span>
              </div>
            )}
            {project.subtitles !== false && scene.narration && (
              <span className="box-decoration-clone rounded bg-black/80 px-2 text-white">
                {scene.narration}
              </span>
            )}
          </div>
        )}
      </div>
      {scene && (
        <div className="flex items-center justify-between gap-1 text-xs tabular-nums">
          <Button
            variant="ghost"
            size="icon"
            aria-label="Previous scene"
            disabled={position === 0}
            onClick={() => {
              setPlaying(false);
              setIndex(position - 1);
            }}
          >
            <ChevronLeft />
          </Button>
          {position + 1} / {scenes.length}
          <Button
            variant="outline"
            onClick={() => {
              if (!playing) setIndex(0);
              setPlaying(!playing);
            }}
          >
            {playing ? <Square /> : <Play />}
            {playing ? "Stop" : "Preview once"}
          </Button>
          <Button
            variant="ghost"
            size="icon"
            aria-label="Next scene"
            disabled={position === scenes.length - 1}
            onClick={() => {
              setPlaying(false);
              setIndex(position + 1);
            }}
          >
            <ChevronRight />
          </Button>
        </div>
      )}
    </div>
  );
}

export function OverlayControls({
  project,
  onSubtitles,
  onLogo,
  onLogoUpload,
  onBrandColor,
  busy,
}: OverlayProps) {
  const hasLogo = !!(project.hasLogo || project.logoUrl);
  const color = project.brandColor ?? "#ffffff";
  return (
    <fieldset
      disabled={busy || project.status === "rendering"}
      className="space-y-2 text-sm accent-[#b8f229]"
    >
      <div className="flex flex-wrap gap-x-4">
        <label className="flex min-h-10 items-center gap-2">
          <input
            type="checkbox"
            checked={project.subtitles !== false}
            onChange={(e) => onSubtitles(e.target.checked)}
          />{" "}
          Subtitles
        </label>
        {hasLogo && (
          <label className="flex min-h-10 items-center gap-2">
            <input
              type="checkbox"
              checked={project.logoEnabled !== false}
              onChange={(e) => onLogo(e.target.checked)}
            />{" "}
            Logo Overlay
          </label>
        )}
      </div>
      {!hasLogo && (
        <label className="block">
          Logo Overlay
          <input
            type="file"
            accept="image/png,image/jpeg,image/webp"
            className="mt-2 block w-full text-xs file:mr-2 file:rounded file:bg-[#1e232c] file:px-3 file:py-2 file:text-white"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) onLogoUpload(file);
              e.target.value = "";
            }}
          />
        </label>
      )}
      <div className="flex flex-wrap items-center gap-1">
        <label className="mr-auto flex items-center gap-2">
          Brand Color
          <input
            className="size-7 cursor-pointer bg-transparent"
            type="color"
            value={color}
            onChange={(e) => onBrandColor(e.target.value)}
          />
        </label>
        {["#ffffff", "#7c3aed", "#38bdf8", "#f59e0b"].map((swatch) => (
          <button
            key={swatch}
            type="button"
            aria-label={`Brand color ${swatch}`}
            aria-pressed={color.toLowerCase() === swatch}
            className="grid size-9 place-items-center rounded-full aria-pressed:ring-1 aria-pressed:ring-white"
            onClick={() => onBrandColor(swatch)}
          >
            <span className="size-6 rounded-full" style={{ backgroundColor: swatch }} />
          </button>
        ))}
      </div>
    </fieldset>
  );
}

export function PreviewDrawer({
  open,
  onClose,
  ...props
}: OverlayProps & { open: boolean; onClose: () => void }) {
  return (
    <StudioSheet open={open} onClose={onClose} title="Preview">
      <ScenePreview key={props.project.id} project={props.project} />
      <OverlayControls {...props} />
    </StudioSheet>
  );
}
