import { Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { LoadingProgress } from "@/components/loading-progress";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { JOB_STATUS_LABEL } from "@/lib/catalog";
import type { EditorAsset, StoryboardScene } from "@/lib/editor-storyboard";
import type { EditorProjectDetail } from "@/lib/server/editor-analyze.server";
import { estimateJobProgress } from "@/lib/progress";

function time(seconds: number) {
  const ticks = Math.round(seconds * 100);
  return `${Math.floor(ticks / 6000)}:${((ticks % 6000) / 100).toFixed(2).padStart(5, "0")}`;
}

export function BeatCard({
  index,
  scene,
  item,
  assets,
  onChange,
  locked,
  canPolish,
  onPolish,
  credits,
  onRegenerate,
  nowMs,
}: {
  index: number;
  scene: StoryboardScene;
  item: EditorProjectDetail["sceneItems"][number] | undefined;
  assets: EditorAsset[];
  onChange: (scene: StoryboardScene) => void;
  locked: boolean;
  canPolish: boolean;
  onPolish: () => void;
  credits: number | undefined;
  onRegenerate: () => void;
  nowMs?: number;
}) {
  const number = index + 1;
  const tags = scene.assetIds ?? [];
  const preview = `Scene ${number} preview`;
  const active =
    !!item?.status && ["queued", "dispatching", "running", "needs_review"].includes(item.status);
  const progress = active
    ? estimateJobProgress({
        status: item.status!,
        kind: item.kind === "video" ? "video" : "image",
        createdAt: item.createdAt,
        updatedAt: item.updatedAt,
        nowMs: nowMs ?? Date.now(),
      })
    : 0;
  return (
    <article className="min-w-0 space-y-3 rounded-xl border bg-card p-3 sm:p-4">
      <header className="flex flex-wrap items-center gap-2 text-xs">
        <h3 className="text-sm font-semibold">Beat #{number}</h3>
        <span className="tabular-nums text-muted-foreground">
          {time(scene.start)}–{time(scene.end)}
        </span>
        <span className="ml-auto rounded-full bg-secondary px-2 py-1">
          {active
            ? `Loading · ${progress}%`
            : item?.status
              ? (JOB_STATUS_LABEL[item.status] ?? "Loading")
              : "Not generated"}
        </span>
      </header>
      {item?.previewUrl &&
        (item.previewType === "video" ? (
          <video
            className="max-h-64 w-full rounded-lg bg-black object-contain"
            controls
            preload="metadata"
            src={item.previewUrl}
            aria-label={preview}
          />
        ) : (
          <img
            className="max-h-64 w-full rounded-lg bg-muted object-contain"
            loading="lazy"
            src={item.previewUrl}
            alt={preview}
          />
        ))}
      {active ? (
        <div className="rounded-lg bg-muted/50 p-2">
          <LoadingProgress value={progress} size="sm" />
        </div>
      ) : null}
      <fieldset disabled={locked} className="min-w-0 space-y-3 text-xs">
        {assets.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-muted-foreground">Assets</span>
            {assets.map((asset) => {
              const selected = asset.kind === "style" || tags.includes(asset.id);
              return (
                <button
                  key={asset.id}
                  type="button"
                  aria-pressed={selected}
                  disabled={asset.kind === "style"}
                  className="max-w-full truncate rounded-full border px-2.5 py-1.5 aria-pressed:border-primary/40 aria-pressed:bg-primary/15"
                  onClick={() =>
                    onChange({
                      ...scene,
                      assetIds: selected
                        ? tags.filter((id) => id !== asset.id)
                        : [...tags, asset.id],
                    })
                  }
                >
                  {asset.name || asset.kind}
                  {asset.kind === "style" && " · All beats"}
                </button>
              );
            })}
          </div>
        )}
        <label className="block">
          Narration
          <Textarea
            dir="auto"
            className="mt-1 leading-relaxed"
            rows={2}
            maxLength={2000}
            aria-label={`Scene ${number} Narration`}
            value={scene.narration}
            onChange={(e) => onChange({ ...scene, narration: e.target.value })}
          />
        </label>
        <div>
          <div className="mb-1 flex items-center justify-between gap-2">
            <label htmlFor={`visual-${index}`}>Visual Prompt</label>
            <Button
              size="xs"
              variant="ghost"
              disabled={!canPolish}
              onClick={onPolish}
              title={canPolish ? undefined : "AI assistance is currently unavailable."}
            >
              <Sparkles aria-hidden /> Polish with AI
            </Button>
          </div>
          <Textarea
            id={`visual-${index}`}
            dir="auto"
            className="leading-relaxed"
            rows={3}
            maxLength={2000}
            aria-label={`Scene ${number} Visual prompt`}
            value={scene.visualPrompt}
            onChange={(e) => onChange({ ...scene, visualPrompt: e.target.value })}
          />
        </div>
        <div className="grid gap-2 sm:grid-cols-2">
          <label>
            On-Screen Text
            <Input
              dir="auto"
              className="mt-1"
              maxLength={200}
              aria-label={`Scene ${number} On-screen text`}
              value={scene.onScreenText}
              onChange={(e) => onChange({ ...scene, onScreenText: e.target.value })}
            />
          </label>
          <label>
            Motion (video guidance)
            <Input
              dir="auto"
              className="mt-1"
              maxLength={300}
              aria-label={`Scene ${number} Motion`}
              value={scene.motion}
              onChange={(e) => onChange({ ...scene, motion: e.target.value })}
            />
          </label>
        </div>
        {credits !== undefined && (
          <Button size="sm" variant="outline" onClick={onRegenerate}>
            Regenerate scene · {credits} credits
          </Button>
        )}
      </fieldset>
    </article>
  );
}
