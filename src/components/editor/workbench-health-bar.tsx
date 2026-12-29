import { RenderProgressPanel } from "./render-progress-panel";
import type { RenderProgress } from "@/lib/render-progress";
import { Button } from "@/components/ui/button";
import { LoadingProgress } from "@/components/loading-progress";
import { useProgressTick } from "@/hooks/use-progress-tick";
import { batchPercent, estimateJobProgress } from "@/lib/progress";

export function WorkbenchHealthBar({
  title,
  ready,
  total,
  refunded,
  canceled = 0,
  loading = 0,
  locked,
  onRender,
  children,
  completed,
  startingRender,
  renderProgress,
  status,
  createdAt,
  updatedAt,
}: {
  title: string;
  ready: number;
  total: number;
  refunded: number;
  canceled?: number;
  loading?: number;
  locked: boolean;
  onRender: () => void;
  children?: React.ReactNode;
  completed?: boolean;
  startingRender?: boolean;
  renderProgress?: RenderProgress | null;
  status?: string;
  createdAt?: string | null;
  updatedAt?: string | null;
}) {
  const canRender = total > 0 && ready === total && !locked;
  const remaining = Math.max(0, total - ready - refunded - canceled - loading);
  const counts = [
    loading && `${loading} loading`,
    refunded && `${refunded} refunded`,
    canceled && `${canceled} canceled`,
    remaining && `${remaining} not generated`,
  ].filter(Boolean);
  const rendering = status === "rendering" || startingRender;
  const working = status === "queued" || status === "analyzing";
  const nowMs = useProgressTick(working);
  const projectProgress = working
    ? estimateJobProgress({
        status: status!,
        kind: "analyze",
        createdAt: createdAt ?? null,
        updatedAt: updatedAt ?? null,
        nowMs,
      })
    : 0;
  const readyPercent = batchPercent(ready, total);
  return (
    <div className="sticky top-0 z-10 shrink-0 space-y-2 rounded-lg border border-border bg-card p-2 shadow-sm lg:p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="min-w-0 flex-1 truncate text-sm font-semibold">{title}</h2>
        {children}
        <Button
          className="hidden lg:inline-flex"
          size="sm"
          variant={completed ? "outline" : "default"}
          disabled={!canRender || rendering}
          onClick={onRender}
        >
          {rendering
            ? "Rendering…"
            : completed
              ? "Re-render MP4"
              : status === "failed" && total > 0 && ready === total
                ? "Retry Render MP4"
                : "Compose / Render"}
        </Button>
      </div>
      {rendering ? (
        <RenderProgressPanel
          starting={status !== "rendering"}
          startedAt={status === "rendering" ? (updatedAt ?? null) : null}
          progress={status === "rendering" ? (renderProgress ?? null) : null}
        />
      ) : (
        <>
          {" "}
          <div className="flex flex-wrap justify-between gap-2 text-xs text-muted-foreground">
            <span>
              {readyPercent}% · {ready}/{total} ready
            </span>
            <span>{counts.join(" · ")}</span>
          </div>
          <LoadingProgress value={readyPercent} label="Scenes ready" size="sm" />
        </>
      )}
      {working ? <LoadingProgress value={projectProgress} label="Analyzing audio" /> : null}
      {!rendering && !canRender && !completed && (
        <p className="hidden text-xs text-muted-foreground lg:block">
          {locked
            ? "Finish the current action and save changes to render."
            : "Generate all scenes before rendering."}
        </p>
      )}
    </div>
  );
}
