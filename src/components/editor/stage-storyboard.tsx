import { useState } from "react";
import { LayoutGrid, List, Plus, Save, Sparkles, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { MAX_AUDIO_SECONDS } from "@/lib/editor";
import type { Storyboard, StoryboardScene } from "@/lib/editor-storyboard";
import type { HarnessProject, StudioQuote } from "./studio-types";
import { selectedModelOffer } from "./studio-actions";

type Mode = "image" | "video";
type Props = {
  project: HarnessProject & { quote?: StudioQuote | null };
  mode: Mode;
  onMode: (mode: Mode) => void;
  modelKey?: string | undefined;
  onModel?: (modelKey: string) => void;
  onBoard: (board: Storyboard) => void;
  onAssets: () => void;
  onExtract?: (() => void) | undefined;
  onPolish?: ((index: number) => void) | undefined;
  onSave: () => void;
  onApprove: () => void;
  locked?: boolean;
  dirty?: boolean;
};

const seconds = (value: number) => Math.round(value * 100) / 100;
const duration = (scene: StoryboardScene) => seconds(scene.end - scene.start);
const toggle =
  "min-h-11 rounded-md px-3 text-xs font-medium text-slate-300 hover:bg-white/5 aria-pressed:bg-[#b8f229] aria-pressed:text-black disabled:opacity-50 md:min-h-8";

// Keep captions and clips on one clock; avoid cumulative floating-point gaps.
function retime(scenes: StoryboardScene[]) {
  let cursor = 0;
  return scenes.map((scene) => {
    const start = cursor;
    cursor = seconds(start + duration(scene));
    return { ...scene, start, end: cursor };
  });
}

function Duration({
  scene,
  index,
  max,
  onCommit,
}: {
  scene: StoryboardScene;
  index: number;
  max: number;
  onCommit: (value: number) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const value = duration(scene);
  return (
    <label className="flex min-h-11 items-center rounded-full border border-[#272d38] bg-[#0b0d10] px-2 text-xs tabular-nums focus-within:ring-1 md:min-h-8">
      <input
        aria-label={`Duration ${index + 1} in seconds`}
        className="w-14 text-center outline-none"
        type="number"
        step="0.01"
        min={0.1}
        max={max}
        disabled={max <= 0.1}
        value={draft ?? (Number.isInteger(value) ? value.toFixed(1) : value)}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") event.currentTarget.blur();
          if (event.key === "Escape") setDraft(null);
        }}
        onBlur={() => {
          if (draft && Number.isFinite(+draft) && +draft !== value)
            onCommit(seconds(Math.min(max, Math.max(0.1, +draft))));
          setDraft(null);
        }}
      />
      s
    </label>
  );
}

export function StageStoryboard({
  project,
  mode,
  onMode,
  modelKey,
  onModel,
  onBoard,
  onAssets,
  onExtract,
  onPolish,
  onSave,
  onApprove,
  locked = false,
  dirty = false,
}: Props) {
  const [list, setList] = useState(false);
  const board = project.storyboard;
  const assets = project.assets ?? [];
  const scenes = board?.scenes ?? [];
  const total = scenes.at(-1)?.end ?? 0;
  const fixed = project.voiceoverMode !== "off" && !!project.audioSeconds;
  const modeOffer = project.quote?.[mode];
  const offer = selectedModelOffer(modeOffer, modelKey);
  const valid = scenes.length > 0 && scenes.every((scene) => scene.visualPrompt.trim());
  function change(next: StoryboardScene[]) {
    if (board) onBoard({ ...board, scenes: next });
  }
  function resize(index: number, length: number) {
    const scene = scenes[index];
    if (!scene) return;
    const next = scenes.slice();
    next[index] = { ...scene, end: scene.start + length };
    if (fixed) {
      const neighbor = index + 1 < scenes.length ? index + 1 : index - 1;
      const other = scenes[neighbor];
      if (!other) return;
      next[neighbor] = { ...other, end: other.end + duration(scene) - length };
    }
    change(retime(next));
  }
  const split = scenes.reduce(
    (best, scene, i) => (duration(scene) >= duration(scenes[best]!) ? i : best),
    0,
  );
  function add() {
    const next = scenes.slice();
    const source = next[split];
    const length = fixed && source ? seconds(duration(source) / 2) : 5;
    if (fixed && source) next[split] = { ...source, end: source.end - length };
    next.splice(fixed ? split + 1 : next.length, 0, {
      start: 0,
      end: length,
      narration: "",
      visualPrompt: "",
      onScreenText: "",
      motion: "",
    });
    change(retime(next));
  }
  function remove(index: number) {
    const next = scenes.slice();
    const [removed] = next.splice(index, 1);
    const neighbor = Math.min(index, next.length - 1);
    const other = next[neighbor];
    if (fixed && removed && other)
      next[neighbor] = { ...other, end: other.end + duration(removed) };
    change(retime(next));
  }
  return (
    <fieldset disabled={locked} className="min-w-0 space-y-3 p-3 sm:p-4">
      <div className="flex flex-wrap items-center gap-2 [&>button]:max-md:min-h-11">
        <Button size="sm" variant="outline" onClick={onAssets}>
          Cast &amp; Assets ({assets.length})
        </Button>
        {onExtract && (
          <Button size="sm" variant="outline" onClick={onExtract}>
            <Sparkles /> Extract Cast
          </Button>
        )}
        <Button
          size="sm"
          variant="outline"
          disabled={
            !board ||
            !scenes.length ||
            scenes.length >= 60 ||
            (fixed ? duration(scenes[split]!) < 0.2 : total + 5 > MAX_AUDIO_SECONDS)
          }
          onClick={add}
        >
          <Plus /> Add Scene
        </Button>
        <Button size="sm" variant="outline" disabled={!valid} onClick={onSave}>
          <Save /> Save Storyboard
        </Button>
        <div className="ml-auto inline-flex rounded-lg border border-[#1e232c] p-0.5">
          <button
            aria-label="Grid"
            className={toggle}
            aria-pressed={!list}
            onClick={() => setList(false)}
          >
            <LayoutGrid className="size-4" />
          </button>
          <button
            aria-label="List"
            className={toggle}
            aria-pressed={list}
            onClick={() => setList(true)}
          >
            <List className="size-4" />
          </button>
        </div>
      </div>
      {fixed && (
        <p className="text-xs text-slate-400">
          Timing stays aligned to the voiceover. Adjusting a scene changes its neighbor; adding a
          scene splits the longest one.
        </p>
      )}
      {!scenes.length && (
        <p className="text-sm text-slate-300">Complete Setup to create a storyboard.</p>
      )}
      <div
        className={
          list
            ? "grid grid-cols-1 gap-3"
            : "grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4"
        }
      >
        {scenes.map((scene, i) => {
          const neighbor = scenes[i + 1] ?? scenes[i - 1];
          const max = fixed
            ? neighbor
              ? seconds(duration(scene) + duration(neighbor) - 0.1)
              : 0
            : seconds(MAX_AUDIO_SECONDS - total + duration(scene));
          const patch = (value: Partial<StoryboardScene>) =>
            change(scenes.map((item, index) => (i === index ? { ...item, ...value } : item)));
          return (
            <article
              key={i}
              className={`grid min-w-0 gap-2 rounded-xl border border-[#1e232c] bg-[#11141a] p-3 ${list ? "lg:grid-cols-[15rem_1fr_1fr] lg:items-center" : ""}`}
            >
              <div className="flex items-center gap-1 text-xs">
                <h3 className="mr-auto font-semibold">Scene {i + 1}</h3>
                <Duration
                  index={i}
                  scene={scene}
                  max={max}
                  onCommit={(length) => resize(i, length)}
                />
                {onPolish && (
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    className="max-md:size-11"
                    aria-label={`Polish scene ${i + 1}`}
                    title="AI Polish"
                    onClick={() => onPolish(i)}
                  >
                    <Sparkles />
                  </Button>
                )}
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="max-md:size-11"
                  aria-label={`Delete scene ${i + 1}`}
                  disabled={scenes.length === 1}
                  onClick={() => remove(i)}
                >
                  <Trash2 />
                </Button>
              </div>
              <Textarea
                dir="auto"
                maxLength={2000}
                rows={3}
                aria-label={`Visual prompt ${i + 1}`}
                placeholder="Describe the scene"
                value={scene.visualPrompt}
                onChange={(event) => patch({ visualPrompt: event.target.value })}
              />
              <Input
                dir="auto"
                maxLength={200}
                aria-label={`Caption ${i + 1}`}
                placeholder="Caption"
                value={scene.onScreenText}
                onChange={(event) => patch({ onScreenText: event.target.value })}
              />
              {assets.length > 0 && (
                <div className="col-span-full flex flex-wrap gap-1">
                  {assets.map((asset) => {
                    const ids = scene.assetIds ?? [];
                    const active = ids.includes(asset.id);
                    return asset.kind === "style" ? (
                      <span key={asset.id} className="self-center px-2 text-xs text-slate-400">
                        {asset.name} · All
                      </span>
                    ) : (
                      <button
                        key={asset.id}
                        className={`${toggle} max-w-full truncate border border-[#272d38]`}
                        aria-pressed={active}
                        onClick={() =>
                          patch({
                            assetIds: active
                              ? ids.filter((id) => id !== asset.id)
                              : [...ids, asset.id],
                          })
                        }
                      >
                        {asset.name}
                      </button>
                    );
                  })}
                </div>
              )}
            </article>
          );
        })}
      </div>
      <div className="flex flex-wrap items-center gap-3 border-t border-[#1e232c] pt-3 text-xs">
        <span>All scenes</span>
        <div
          role="group"
          aria-label="Generation mode for all scenes"
          className="flex rounded-lg border border-[#1e232c] p-0.5"
        >
          {(["image", "video"] as const).map((kind) => (
            <button
              key={kind}
              className={toggle}
              aria-pressed={mode === kind}
              disabled={!!project.quote && !project.quote[kind]}
              onClick={() => onMode(kind)}
            >
              {kind === "image" ? "Image" : "Video"}
            </button>
          ))}
        </div>
        {!!modeOffer?.models?.length && (
          <label className="flex min-w-0 items-center gap-2 text-slate-300">
            <span>Model</span>
            <select
              className="min-h-11 min-w-0 max-w-64 rounded-md border border-[#272d38] bg-[#0b0d10] px-2 text-xs outline-none focus:ring-1 focus:ring-[#b8f229] disabled:opacity-50 md:min-h-8"
              value={offer?.modelKey ?? ""}
              disabled={!onModel}
              onChange={(event) => onModel?.(event.target.value)}
            >
              {modeOffer.models.map((model) => (
                <option key={model.modelKey} value={model.modelKey}>
                  {model.label} · {model.perScene} credits/scene
                </option>
              ))}
            </select>
          </label>
        )}
        {offer?.perScene !== undefined && (
          <span className="rounded-full border border-[#272d38] px-2 py-1 tabular-nums text-slate-300">
            {offer.perScene} credits/scene
          </span>
        )}
        <span className="tabular-nums text-slate-300" aria-live="polite">
          {dirty
            ? "Save to refresh estimate"
            : offer
              ? `Est. ${offer.credits} credits`
              : "Estimate unavailable"}{" "}
          · {scenes.length} scenes · {total.toFixed(1)}s
        </span>
        <Button
          className="ml-auto hidden bg-[#b8f229] text-black hover:bg-[#c6f65e] md:inline-flex"
          disabled={!valid || !offer || dirty}
          onClick={onApprove}
        >
          Approve &amp; Produce →
        </Button>
      </div>
    </fieldset>
  );
}
