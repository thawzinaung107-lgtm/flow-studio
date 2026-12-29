import { Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { WorkbenchHealthBar } from "./workbench-health-bar";
import { BgmVolume } from "./audio-mix-drawer";
import { OverlayControls, ScenePreview, type OverlayProps } from "./preview-drawer";

export function StageExport({
  onRender,
  onMix,
  startingRender = false,
  ...overlays
}: OverlayProps & {
  onRender: () => void;
  onMix: (db: number) => void;
  startingRender?: boolean;
}) {
  const { project, busy } = overlays;
  const total = project.storyboard?.scenes.length ?? 0;
  const ready =
    project.scenes?.done ??
    project.sceneItems?.filter((item) => item.status === "succeeded").length ??
    0;
  const rendering = project.status === "rendering" || startingRender;
  const output = project.status === "done" ? (project.downloadUrl ?? project.outputUrl) : null;
  const locked = rendering || !!busy;
  return (
    <div className="mx-auto grid max-w-4xl items-start gap-3 p-3 md:grid-cols-[1fr_340px] md:p-4">
      <section
        aria-label="Video preview"
        className="min-w-0 space-y-3 rounded-xl border border-[#1e232c] bg-[#11141a] p-3"
      >
        {output ? (
          <>
            <video
              playsInline
              controls
              src={output}
              className="max-h-[60dvh] w-full rounded-lg bg-black"
            />
            <Button asChild variant="outline" className="w-full">
              <a href={output} download="flow-editor-video.mp4">
                <Download /> Download MP4
              </a>
            </Button>
          </>
        ) : (
          <ScenePreview key={project.id} project={project} />
        )}
      </section>
      <section className="min-w-0 space-y-3 rounded-xl border border-[#1e232c] bg-[#11141a] p-4">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold">Export controls</h2>
          <span className="rounded-full border border-[#1e232c] px-2 py-1 text-xs text-slate-300">
            1080p • 30fps
          </span>
        </div>
        <OverlayControls {...overlays} busy={locked} />
        <BgmVolume project={project} disabled={locked} onVolume={onMix} />
        <Button
          className="hidden w-full bg-[#b8f229] text-[#0b0d10] hover:bg-[#ccff4e] md:flex"
          disabled={locked || !total || ready !== total}
          onClick={onRender}
        >
          {rendering ? "Rendering…" : "Render 1080p MP4"}
        </Button>
        {project.status === "failed" && !rendering && (
          <p role="alert" className="text-sm text-amber-200">
            {ready === total && total
              ? "Export failed. Retry with the existing scenes."
              : "Check unfinished scenes in Produce."}
          </p>
        )}
        <div className="[&_button]:hidden">
          <WorkbenchHealthBar
            title="Render status"
            ready={ready}
            total={total}
            refunded={0}
            loading={project.scenes?.active ?? 0}
            locked={locked}
            onRender={onRender}
            completed={!!output}
            status={project.status}
            startingRender={startingRender}
            updatedAt={project.updatedAt ?? project.revision ?? null}
            renderProgress={project.renderProgress ?? null}
          />
        </div>
      </section>
    </div>
  );
}
