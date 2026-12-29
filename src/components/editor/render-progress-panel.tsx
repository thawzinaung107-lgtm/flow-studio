import { LoaderCircle } from "lucide-react";
import { useProgressTick } from "@/hooks/use-progress-tick";
import { LoadingProgress } from "@/components/loading-progress";
import type { RenderProgress } from "@/lib/render-progress";

export function RenderProgressPanel({
  progress,
  startedAt,
  starting,
}: {
  progress?: RenderProgress | null;
  startedAt?: string | null;
  starting: boolean;
}) {
  const now = useProgressTick(true);
  const start = startedAt ? Date.parse(startedAt) : NaN;
  const seconds = Number.isFinite(start) ? Math.max(0, Math.floor((now - start) / 1000)) : 0;
  const time = [Math.floor(seconds / 60), seconds % 60]
    .map((n) => String(n).padStart(2, "0"))
    .join(":");
  const stage = progress?.stage;
  const scene = progress?.scene ? `${progress.scene} of ${progress.total}` : "";
  const label = starting
    ? "Preparing project"
    : !stage
      ? "Waiting for render worker"
      : stage === "sandbox"
        ? "Starting Docker sandbox"
        : stage === "assets"
          ? scene
            ? `Downloading scene ${scene}`
            : "Preparing audio and assets"
          : stage === "scene"
            ? `Rendering scene ${scene}`
            : stage === "join"
              ? "Combining scenes"
              : stage === "encode"
                ? "Encoding MP4 with audio and subtitles"
                : "Uploading final MP4";
  const percent =
    stage === "scene" || stage === "join" || stage === "encode" ? progress?.percent : null;
  return (
    <section
      aria-label="Render progress"
      className="space-y-2 rounded-lg border border-primary/25 bg-primary/5 p-3"
    >
      <div className="flex items-center gap-2 text-sm font-medium">
        <LoaderCircle
          aria-hidden
          className="size-4 shrink-0 text-primary motion-safe:animate-spin"
        />
        Rendering video
        <span className="ml-auto text-xs tabular-nums text-muted-foreground">Elapsed {time}</span>
      </div>
      {progress?.health && progress.health !== "live" && (
        <p role="status" className="text-xs text-amber-600 dark:text-amber-400">
          {progress.health === "slow"
            ? "This step is taking longer than usual. The worker is still connected."
            : progress.health === "stalled"
              ? "Checking for a completed upload before stopping the render…"
              : "Reconnecting to the render worker…"}
        </p>
      )}
      {progress?.recovered?.map((item) => (
        <p key={item.scene} role="status" className="text-xs text-amber-600 dark:text-amber-400">
          Preview only · Scene {item.scene} uses{" "}
          {item.source === "thumbnail" ? "a thumbnail" : "the previous image"}.
        </p>
      ))}
      <div aria-live="polite" className="sr-only">
        {label}
      </div>
      {percent != null ? (
        <LoadingProgress value={percent} label={label} />
      ) : (
        <div className="space-y-1.5">
          <span className="text-xs text-muted-foreground">{label}</span>
          <div
            role="progressbar"
            aria-label={label}
            className="h-2 rounded-full bg-primary/20 motion-safe:animate-pulse"
          />
        </div>
      )}
    </section>
  );
}
