// The panels that open from the composer dock: model and settings, prompt direction, image inputs
// and the voice tray. On a phone they are bottom sheets; on a wider screen they float above the dock.
import {
  ArrowLeftRight,
  Check,
  Minus,
  Plus,
  RectangleHorizontal,
  RectangleVertical,
  Square,
  Trash2,
  Upload,
  Wand2,
  X,
} from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import { radioKeys, Segmented } from "./composer-controls";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import {
  ASPECT_RATIOS,
  creditLabel,
  modelPricingLabel,
  MAX_PROMPT_CHARS,
  MAX_VOICE_DESCRIPTION,
  modelReady,
  promptLength,
  TOPAPI_VIDEO_RATIOS,
  TOPAPI_VOICES,
  type JobKind,
  type ModelOption,
  type Readiness,
} from "@/lib/catalog";
import type { Draft } from "@/lib/draft";
import {
  castName,
  cleanAvoid,
  GUIDANCE_LABEL,
  GUIDANCE_OPTIONS,
  MAX_AVOID_CHARS,
  MAX_OUTPUTS,
  VIDEO_ONLY_FIELDS,
  EMPTY_GUIDANCE,
  type Capability,
  type Composition,
  type GuidanceField,
  type SettingsPreset,
  type VoicePreset,
} from "@/lib/studio-options";
import {
  IMAGE_MODE_HINT,
  IMAGE_MODE_LABEL,
  IMAGE_MODE_LIMITS,
  INPUT_ACCEPT,
  type ImageMode,
} from "@/lib/video-inputs";

type Patch = (patch: Partial<Draft>) => void;

function SectionTitle({
  id,
  children,
  note,
}: {
  id?: string;
  children: ReactNode;
  note?: ReactNode;
}) {
  return (
    <div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
      <h3 id={id} className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
        {children}
      </h3>
      {note ? <span className="text-[11px] text-muted-foreground">{note}</span> : null}
    </div>
  );
}

const TILE =
  "focus-ring flex min-w-0 flex-col items-center justify-center gap-1 rounded-xl border border-input bg-background px-2 py-2.5 text-center text-xs text-muted-foreground transition-colors hover:text-foreground aria-checked:border-primary aria-checked:bg-accent aria-checked:text-accent-foreground";

const SHAPE_META: Record<string, { name: string; icon: typeof Square }> = {
  "1:1": { name: "Square", icon: Square },
  "16:9": { name: "Landscape", icon: RectangleHorizontal },
  "9:16": { name: "Vertical", icon: RectangleVertical },
  "4:3": { name: "Classic", icon: RectangleHorizontal },
};

/** A fact about the clip that can't be changed here, said plainly instead of offered as a fake control. */
function FactRow({
  label,
  value,
  badge,
}: {
  label: string;
  value: string;
  badge: "Fixed" | "Auto";
}) {
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 px-3 py-2.5">
      <div className="min-w-0">
        <dt className="text-xs text-muted-foreground">{label}</dt>
        <dd className="truncate text-sm">{value}</dd>
      </div>
      <span
        className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium ${badge === "Fixed" ? "bg-accent text-accent-foreground" : "bg-secondary text-muted-foreground"}`}
      >
        {badge}
      </span>
    </div>
  );
}

interface SettingsProps {
  seconds: number;
  sourceId: string;
  sourceNote: string;
  onSource: (id: string) => void;
  sources: { id: string; prompt: string; aspect_ratio: string | null; created_at: string }[];
  draft: Draft;
  onChange: Patch;
  models: ModelOption[];
  model: ModelOption | undefined;
  cap: Capability;
  ready: Readiness;
  jobs: number;
  unit: number;
  maxJobs: number;
  presets: SettingsPreset[];
  presetScope: string;
  onSavePreset: (name: string) => void;
  onApplyPreset: (preset: SettingsPreset) => void;
  onRemovePreset: (name: string) => void;
}

export function SettingsPanel({
  seconds,
  sourceId,
  sourceNote,
  onSource,
  sources,
  draft,
  onChange,
  models,
  model,
  cap,
  ready,
  jobs,
  unit,
  maxJobs,
  presets,
  presetScope,
  onSavePreset,
  onApplyPreset,
  onRemovePreset,
}: SettingsProps) {
  const [presetName, setPresetName] = useState("");
  const kindModels = models.filter((m) => m.kind === draft.kind);
  const video = draft.kind === "video";
  return (
    <div className="space-y-5">
      <Segmented
        label="Type"
        className="flex w-full"
        value={draft.kind}
        onChange={(kind: JobKind) => onChange({ kind, modelKey: null, imageMode: "text" })}
        options={[
          { value: "image", label: "Image" },
          { value: "video", label: "Video" },
        ]}
      />

      <section aria-labelledby="set-model">
        <SectionTitle id="set-model">Model</SectionTitle>
        {kindModels.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No models are available for this type right now.
          </p>
        ) : null}
        <div
          role="radiogroup"
          aria-labelledby="set-model"
          onKeyDown={radioKeys}
          className="space-y-1.5"
        >
          {kindModels.map((m, index) => {
            const selected = model?.model_key === m.model_key;
            const on = modelReady(m, ready);
            return (
              <button
                key={m.model_key}
                type="button"
                role="radio"
                aria-checked={selected}
                tabIndex={selected || (!model && index === 0) ? 0 : -1}
                onClick={() => onChange({ modelKey: m.model_key, imageMode: "text" })}
                className="focus-ring grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-3 rounded-xl border border-input bg-background px-3 py-2.5 text-left transition-colors hover:border-muted-foreground/40 aria-checked:border-primary aria-checked:bg-accent"
              >
                <span className="min-w-0">
                  <span className="block truncate text-sm font-medium">{m.label}</span>
                  <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
                    <span className="whitespace-normal font-mono tabular-nums text-foreground">
                      {modelPricingLabel(m)}
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <span
                        aria-hidden
                        className={`size-1.5 rounded-full ${on ? "bg-success" : "bg-muted-foreground/50"}`}
                      />
                      {on ? "Ready" : "Currently unavailable"}
                    </span>
                  </span>
                </span>
                <span
                  aria-hidden
                  className={`inline-flex size-5 items-center justify-center rounded-full ${selected ? "bg-primary text-primary-foreground" : "border border-input"}`}
                >
                  {selected ? <Check className="size-3.5" /> : null}
                </span>
              </button>
            );
          })}
        </div>
        {video ? (
          <p className="mt-2 text-[11px] text-muted-foreground">
            Choose the model that fits your clip.
          </p>
        ) : null}
      </section>

      {cap.extend ? (
        <label className="block space-y-2 text-sm">
          Source clip
          <select
            className="focus-ring h-10 w-full rounded-xl border border-input bg-background px-3"
            value={sourceId}
            onChange={(e) => onSource(e.target.value)}
          >
            <option value="">Select a clip</option>
            {sources.map((r) => (
              <option key={r.id} value={r.id}>
                {new Date(r.created_at).toLocaleString()} · {r.aspect_ratio} · {r.prompt}
              </option>
            ))}
          </select>
          <span className="block text-xs text-muted-foreground">
            {sourceNote} Shape follows the source.
          </span>
        </label>
      ) : cap.shape.type === "native" ? (
        <section aria-labelledby="set-shape">
          <SectionTitle id="set-shape">Shape</SectionTitle>
          <div
            role="radiogroup"
            aria-labelledby="set-shape"
            onKeyDown={radioKeys}
            className={`grid gap-1.5 ${video ? "grid-cols-2" : "grid-cols-4"}`}
          >
            {(video ? TOPAPI_VIDEO_RATIOS : ASPECT_RATIOS).map((ratio) => {
              const meta = SHAPE_META[ratio];
              const Icon = meta?.icon ?? Square;
              const checked = (video ? draft.videoRatio : draft.ratio) === ratio;
              return (
                <button
                  key={ratio}
                  type="button"
                  role="radio"
                  aria-checked={checked}
                  tabIndex={checked ? 0 : -1}
                  aria-label={`${ratio} ${meta?.name ?? ""}`}
                  onClick={() =>
                    onChange(video ? { videoRatio: ratio as Draft["videoRatio"] } : { ratio })
                  }
                  className={TILE}
                >
                  <Icon className="size-5" aria-hidden />
                  <span className="font-mono">{ratio}</span>
                  <span className="text-[11px]">{meta?.name}</span>
                </button>
              );
            })}
          </div>
        </section>
      ) : (
        <section aria-labelledby="set-framing">
          <SectionTitle id="set-framing" note="Prompt direction only">
            Framing
          </SectionTitle>
          <div
            role="radiogroup"
            aria-labelledby="set-framing"
            onKeyDown={radioKeys}
            className="grid grid-cols-3 gap-1.5"
          >
            {(
              [
                ["auto", "Auto", Wand2],
                ["landscape", "Ask for landscape", RectangleHorizontal],
                ["portrait", "Ask for vertical", RectangleVertical],
              ] as const
            ).map(([value, name, Icon]) => (
              <button
                key={value}
                type="button"
                role="radio"
                aria-checked={draft.composition === value}
                tabIndex={draft.composition === value ? 0 : -1}
                onClick={() => onChange({ composition: value as Composition })}
                className={TILE}
              >
                <Icon className="size-5" aria-hidden />
                <span className="text-[11px] leading-tight">{name}</span>
              </button>
            ))}
          </div>
          <p className="mt-2 text-[11px] text-muted-foreground">
            Your shape choice is added to the prompt as guidance.
          </p>
        </section>
      )}

      {video ? (
        <section aria-labelledby="set-clip">
          <SectionTitle id="set-clip">Clip</SectionTitle>
          {cap.durations ? (
            <div className="grid grid-cols-2 gap-3 text-sm">
              <label>
                {cap.extend ? "Extra seconds" : "Duration"}
                <select
                  className="focus-ring mt-1 h-10 w-full rounded-xl border border-input bg-background px-3"
                  value={seconds}
                  onChange={(e) => onChange({ seconds: Number(e.target.value) })}
                >
                  {cap.durations.map((n) => (
                    <option key={n} value={n}>
                      {n} seconds
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Resolution
                <select
                  className="focus-ring mt-1 h-10 w-full rounded-xl border border-input bg-background px-3"
                  disabled={cap.resolution !== "select"}
                  value={cap.resolution === "select" ? draft.size : "720p"}
                  onChange={(e) => onChange({ size: e.target.value === "360p" ? "360p" : "720p" })}
                >
                  <option>720p</option>
                  {cap.resolution === "select" && <option>360p</option>}
                </select>
              </label>
            </div>
          ) : (
            <dl className="divide-y divide-border rounded-xl border border-input bg-background">
              {cap.length.type === "fixed" ? (
                <FactRow
                  label="Clip length"
                  value={`${cap.length.seconds} seconds`}
                  badge="Fixed"
                />
              ) : (
                <FactRow label="Clip length" value="Not selectable for this model" badge="Auto" />
              )}
              <FactRow
                label="Resolution"
                value={
                  cap.shape.type === "native" ? "Model default" : "Not selectable for this model"
                }
                badge="Auto"
              />
              {cap.audio === "always_on" ? (
                <FactRow label="Audio" value="Sound always on, can't be muted" badge="Fixed" />
              ) : (
                <FactRow label="Audio" value="Not selectable for this model" badge="Auto" />
              )}
            </dl>
          )}
          <p className="mt-2 text-[11px] text-muted-foreground">
            {cap.durations
              ? cap.extend
                ? "Describe how the action continues."
                : cap.imageModes.includes("startFrame")
                  ? "Use Add images for frames or references. Available durations follow your input mode."
                  : "Use Add images for up to three references. Clips over 10 seconds require Plus."
              : cap.audio === "always_on"
                ? "Choose a voice with the microphone button."
                : "Length, resolution and sound are automatic for this model."}
          </p>
        </section>
      ) : null}

      <section aria-labelledby="set-outputs">
        <SectionTitle
          id="set-outputs"
          note={model ? `${creditLabel(unit)} per paid output` : undefined}
        >
          Outputs per prompt
        </SectionTitle>
        <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 rounded-xl border border-input bg-background px-3 py-2">
          <p className="min-w-0 text-xs text-muted-foreground">
            Each output is its own job and its own charge.
            {jobs > maxJobs ? (
              <span className="block text-destructive">
                {jobs} jobs is over the limit of {maxJobs} per submission.
              </span>
            ) : null}
          </p>
          <div
            className="inline-flex items-center gap-1"
            role="group"
            aria-label="Outputs per prompt"
          >
            <button
              type="button"
              aria-label="Fewer outputs"
              disabled={draft.outputs <= 1}
              onClick={() => onChange({ outputs: draft.outputs - 1 })}
              className="focus-ring inline-flex size-8 items-center justify-center rounded-full bg-secondary disabled:opacity-40"
            >
              <Minus className="size-4" aria-hidden />
            </button>
            <output aria-live="polite" className="w-7 text-center font-mono text-sm tabular-nums">
              {draft.outputs}
            </output>
            <button
              type="button"
              aria-label="More outputs"
              disabled={draft.outputs >= MAX_OUTPUTS}
              onClick={() => onChange({ outputs: draft.outputs + 1 })}
              className="focus-ring inline-flex size-8 items-center justify-center rounded-full bg-secondary disabled:opacity-40"
            >
              <Plus className="size-4" aria-hidden />
            </button>
          </div>
        </div>
        <label className="mt-2 grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 rounded-xl border border-input bg-background px-3 py-2.5 text-sm">
          <span className="min-w-0">
            Batch
            <span className="block text-xs text-muted-foreground">
              One prompt per line, each made {draft.outputs > 1 ? `${draft.outputs} times` : "once"}
              .
            </span>
          </span>
          <Switch
            checked={draft.batch}
            onCheckedChange={(batch) => onChange({ batch })}
            aria-label="Batch: one prompt per line"
          />
        </label>
      </section>

      <section aria-labelledby="set-presets">
        <SectionTitle id="set-presets" note={`On this device · ${presetScope}`}>
          Saved settings
        </SectionTitle>
        {presets.length > 0 ? (
          <ul className="mb-2 space-y-1.5">
            {presets.map((p) => (
              <li
                key={p.name}
                className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-1.5 rounded-xl border border-input bg-background py-1 pl-3 pr-1"
              >
                <span className="truncate text-sm">{p.name}</span>
                <Button size="sm" variant="ghost" className="h-8" onClick={() => onApplyPreset(p)}>
                  Apply
                </Button>
                <button
                  type="button"
                  aria-label={`Remove saved settings ${p.name}`}
                  onClick={() => onRemovePreset(p.name)}
                  className="focus-ring inline-flex size-8 items-center justify-center rounded-full text-muted-foreground hover:bg-secondary hover:text-foreground"
                >
                  <Trash2 className="size-4" aria-hidden />
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        <form
          className="grid grid-cols-[minmax(0,1fr)_auto] gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (!presetName.trim()) return;
            onSavePreset(presetName.trim().slice(0, 40));
            setPresetName("");
          }}
        >
          <Label htmlFor="preset-name" className="sr-only">
            Name for these settings
          </Label>
          <Input
            id="preset-name"
            value={presetName}
            maxLength={40}
            onChange={(e) => setPresetName(e.target.value)}
            placeholder="Name these settings"
            className="h-9 bg-background text-sm"
          />
          <Button
            type="submit"
            size="sm"
            variant="secondary"
            className="h-9"
            disabled={!presetName.trim()}
          >
            Save
          </Button>
        </form>
        <p className="mt-2 text-[11px] text-muted-foreground">
          Saves the model, shape, outputs, direction and voice. Prompts and images are not included.
        </p>
      </section>
    </div>
  );
}

interface DirectionProps {
  draft: Draft;
  onChange: Patch;
  /** The first prompt exactly as it would be sent, or "" when nothing is written yet. */
  preview: string;
  promptCount: number;
}

export function DirectionPanel({ draft, onChange, preview, promptCount }: DirectionProps) {
  const g = draft.guidance;
  const fields = (Object.keys(GUIDANCE_OPTIONS) as GuidanceField[]).filter(
    (f) => draft.kind === "video" || !VIDEO_ONLY_FIELDS.includes(f),
  );
  const length = promptLength(preview);
  return (
    <div className="space-y-4">
      <p className="rounded-xl bg-secondary px-3 py-2 text-xs text-muted-foreground">
        Prompt guidance: your picks are added after your own words as plain text, once per prompt.
        The model may follow them loosely.
      </p>
      {fields.map((field) => (
        <section key={field} aria-labelledby={`dir-${field}`}>
          <SectionTitle id={`dir-${field}`}>{GUIDANCE_LABEL[field]}</SectionTitle>
          <div role="group" aria-labelledby={`dir-${field}`} className="flex flex-wrap gap-1.5">
            {GUIDANCE_OPTIONS[field].map((option) => (
              <button
                key={option}
                type="button"
                aria-pressed={g[field] === option}
                onClick={() =>
                  onChange({ guidance: { ...g, [field]: g[field] === option ? "" : option } })
                }
                className="focus-ring rounded-full border border-input bg-background px-3 py-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground aria-pressed:border-primary aria-pressed:bg-accent aria-pressed:text-accent-foreground"
              >
                {option}
              </button>
            ))}
          </div>
        </section>
      ))}
      <div className="space-y-1.5">
        <Label
          htmlFor="dir-avoid"
          className="text-xs font-semibold uppercase tracking-wide text-muted-foreground"
        >
          Avoid
        </Label>
        <Input
          id="dir-avoid"
          dir="auto"
          value={g.avoid}
          onChange={(e) => onChange({ guidance: { ...g, avoid: cleanAvoid(e.target.value) } })}
          placeholder="e.g. text, watermarks, extra fingers"
          className="h-9 bg-background text-sm"
        />
        <p className="text-right font-mono text-[11px] tabular-nums text-muted-foreground">
          {Array.from(g.avoid).length} / {MAX_AVOID_CHARS}
        </p>
      </div>
      <section aria-labelledby="dir-preview">
        <SectionTitle
          id="dir-preview"
          note={promptCount > 1 ? `First of ${promptCount} prompts` : undefined}
        >
          Final prompt
        </SectionTitle>
        <p
          dir="auto"
          data-testid="final-prompt"
          className="max-h-40 overflow-y-auto whitespace-pre-wrap break-words rounded-xl border border-input bg-background px-3 py-2 text-sm leading-relaxed"
        >
          {preview || (
            <span className="text-muted-foreground">
              Write a prompt to see exactly what will be sent.
            </span>
          )}
        </p>
        <p
          className={`mt-1 text-right font-mono text-[11px] tabular-nums ${length > MAX_PROMPT_CHARS ? "text-destructive" : "text-muted-foreground"}`}
        >
          {length.toLocaleString()} / {MAX_PROMPT_CHARS.toLocaleString()}
        </p>
      </section>
      <Button variant="secondary" size="sm" onClick={() => onChange({ guidance: EMPTY_GUIDANCE })}>
        Reset direction
      </Button>
    </div>
  );
}

export interface Slot {
  key: string;
  url: string | null;
}

interface AttachProps {
  modes: readonly ImageMode[];
  referenceLimit: number;
  supported: boolean;
  /** Offered when the current model can't take images. */
  switchLabel: string | null;
  onSwitch: () => void;
  mode: ImageMode;
  onMode: (mode: ImageMode) => void;
  slots: Slot[];
  busy: boolean;
  signedIn: boolean;
  onPick: (files: File[], replaceIndex: number | null) => void;
  onRemove: (index: number) => void;
  onSwap: () => void;
}

function slotName(mode: ImageMode, index: number): string {
  if (mode === "startFrame") return "Start frame";
  if (mode === "startAndEnd") return index === 0 ? "Start frame" : "End frame";
  return `Reference ${index + 1}`;
}

export function AttachPanel({
  modes,
  referenceLimit,
  supported,
  switchLabel,
  onSwitch,
  mode,
  onMode,
  slots,
  busy,
  signedIn,
  onPick,
  onRemove,
  onSwap,
}: AttachProps) {
  const file = useRef<HTMLInputElement>(null);
  const target = useRef<number | null>(null);
  if (!supported) {
    return (
      <div className="space-y-3 text-sm">
        <p className="text-muted-foreground">
          This model cannot take image attachments. Choose Omni Flash for references, or Veo Lite or
          Omni Flash for exact frames.
        </p>
        {switchLabel ? (
          <Button size="sm" onClick={onSwitch}>
            Use {switchLabel}
          </Button>
        ) : (
          <p className="text-muted-foreground">That model isn't available right now.</p>
        )}
      </div>
    );
  }
  const max = mode === "reference" ? referenceLimit : IMAGE_MODE_LIMITS[mode].max;
  const open = (index: number | null) => {
    target.current = index;
    file.current?.click();
  };
  return (
    <div className="space-y-4">
      <section aria-labelledby="att-mode">
        <SectionTitle id="att-mode">How images are used</SectionTitle>
        <div
          role="radiogroup"
          aria-labelledby="att-mode"
          onKeyDown={radioKeys}
          className="grid grid-cols-2 gap-1.5"
        >
          {modes.map((m) => (
            <button
              key={m}
              type="button"
              role="radio"
              aria-checked={mode === m}
              tabIndex={mode === m ? 0 : -1}
              onClick={() => onMode(m)}
              className={`${TILE} items-start text-left`}
            >
              <span className="text-sm font-medium text-foreground">{IMAGE_MODE_LABEL[m]}</span>
              <span className="text-[11px] leading-snug">
                {m === "reference"
                  ? `1 to ${referenceLimit} images to guide the look.`
                  : IMAGE_MODE_HINT[m]}
              </span>
            </button>
          ))}
        </div>
      </section>

      {!modes.includes("startFrame") && switchLabel ? (
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
          <span>Need exact start and end frames?</span>
          <Button size="sm" variant="outline" onClick={onSwitch}>
            Use {switchLabel}
          </Button>
        </div>
      ) : null}
      {mode !== "text" ? (
        <section aria-labelledby="att-slots">
          <SectionTitle id="att-slots" note={`${slots.length} of ${max}`}>
            Images
          </SectionTitle>
          <input
            ref={file}
            type="file"
            accept={INPUT_ACCEPT}
            multiple={mode === "reference"}
            className="sr-only"
            tabIndex={-1}
            aria-label="Choose image files"
            onChange={(e) => {
              const files = Array.from(e.target.files ?? []);
              e.target.value = "";
              if (files.length > 0) onPick(files, target.current);
            }}
          />
          <ul className="grid grid-cols-2 gap-2 min-[420px]:grid-cols-3">
            {slots.map((slot, index) => (
              <li
                key={slot.key}
                className="overflow-hidden rounded-xl border border-input bg-background"
              >
                <div className="relative aspect-square bg-secondary">
                  {slot.url ? (
                    <img
                      src={slot.url}
                      alt={slotName(mode, index)}
                      className="size-full object-cover"
                    />
                  ) : (
                    <div className="size-full animate-pulse" aria-label="Loading preview" />
                  )}
                  <span className="absolute left-1.5 top-1.5 rounded-full bg-background/85 px-2 py-0.5 text-[11px] font-medium">
                    {slotName(mode, index)}
                  </span>
                </div>
                <div className="grid grid-cols-2 divide-x divide-border border-t border-border text-xs">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => open(index)}
                    className="focus-ring h-8 text-muted-foreground hover:text-foreground disabled:opacity-50"
                  >
                    Change
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => onRemove(index)}
                    aria-label={`Remove ${slotName(mode, index)}`}
                    className="focus-ring h-8 text-muted-foreground hover:text-foreground disabled:opacity-50"
                  >
                    Remove
                  </button>
                </div>
              </li>
            ))}
            {slots.length < max ? (
              <li>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => open(null)}
                  className="focus-ring flex aspect-square w-full flex-col items-center justify-center gap-1.5 rounded-xl border border-dashed border-input bg-background text-xs text-muted-foreground hover:border-primary hover:text-foreground disabled:opacity-50"
                >
                  <Upload className="size-5" aria-hidden />
                  {busy ? "Adding…" : `Add ${slotName(mode, slots.length).toLowerCase()}`}
                </button>
              </li>
            ) : null}
          </ul>
          {mode === "startAndEnd" && slots.length === 2 ? (
            <Button variant="secondary" size="sm" className="mt-2" disabled={busy} onClick={onSwap}>
              <ArrowLeftRight /> Swap start and end
            </Button>
          ) : null}
          <p className="mt-2 text-[11px] text-muted-foreground">
            JPEG, PNG or WebP, up to 8 MB each.{" "}
            {signedIn
              ? "Kept privately in your account."
              : "Preview only: these stay on this device. Sign in to upload them privately and generate."}
          </p>
        </section>
      ) : null}
    </div>
  );
}

interface VoiceProps {
  supported: boolean;
  /** Why voice can't be chosen for the current model. */
  unsupportedText: string;
  switchLabel: string | null;
  onSwitch: () => void;
  draft: Draft;
  onChange: Patch;
  presets: VoicePreset[];
  presetScope: string;
  onSavePreset: (name: string) => void;
  onRemovePreset: (name: string) => void;
  onClose: () => void;
}

const VOICE_NAME: Record<string, string> = { aria: "Aria", helio: "Helio" };

export function VoiceTray({
  supported,
  unsupportedText,
  switchLabel,
  onSwitch,
  draft,
  onChange,
  presets,
  presetScope,
  onSavePreset,
  onRemovePreset,
  onClose,
}: VoiceProps) {
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState("");
  const descLength = Array.from(draft.voiceDescription.trim()).length;
  const cast = castName(name);
  return (
    <div
      id="voice-tray"
      role="region"
      aria-label="Voice"
      className="max-h-[42dvh] overflow-y-auto overscroll-contain border-b border-border px-3 pb-3 pt-2.5 sm:px-4"
    >
      <div className="mb-2 grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2">
        <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Voice</p>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close voice tray"
          className="focus-ring inline-flex size-7 items-center justify-center rounded-full text-muted-foreground hover:bg-secondary hover:text-foreground"
        >
          <X className="size-4" aria-hidden />
        </button>
      </div>
      {!supported ? (
        <div className="space-y-2 text-sm">
          <p className="text-muted-foreground">{unsupportedText}</p>
          {switchLabel ? (
            <Button size="sm" variant="secondary" onClick={onSwitch}>
              Use {switchLabel}
            </Button>
          ) : null}
        </div>
      ) : (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <Segmented
              label="Speaker"
              value={draft.voice}
              onChange={(voice) => onChange({ voice })}
              options={[
                { value: "", label: "Auto" },
                ...TOPAPI_VOICES.map((v) => ({ value: v, label: VOICE_NAME[v] ?? v })),
              ]}
            />
            <label className="inline-flex items-center gap-2 text-xs text-muted-foreground">
              <Switch
                checked={draft.keepVoice}
                onCheckedChange={(keepVoice) => onChange({ keepVoice })}
                aria-label="Keep voice for next clip"
              />
              Keep voice for next clip
            </label>
          </div>
          <div>
            <Label htmlFor="voice-desc" className="sr-only">
              Voice description
            </Label>
            <Textarea
              id="voice-desc"
              dir="auto"
              rows={2}
              value={draft.voiceDescription}
              onChange={(e) => onChange({ voiceDescription: e.target.value })}
              aria-invalid={descLength > MAX_VOICE_DESCRIPTION}
              placeholder="Describe the voice (optional): calm, warm narrator, slow pace"
              className="min-h-0 resize-none bg-background text-sm"
            />
            <p
              className={`mt-1 text-right font-mono text-[11px] tabular-nums ${descLength > MAX_VOICE_DESCRIPTION ? "text-destructive" : "text-muted-foreground"}`}
            >
              {descLength} / {MAX_VOICE_DESCRIPTION}
            </p>
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-xs text-muted-foreground">Saved @cast</span>
              {presets.map((p) => (
                <span
                  key={p.name}
                  className="inline-flex items-center rounded-full border border-input bg-background text-xs"
                >
                  <button
                    type="button"
                    onClick={() =>
                      onChange({
                        voice: p.voice === "aria" || p.voice === "helio" ? p.voice : "",
                        voiceDescription: p.description,
                      })
                    }
                    aria-label={`Use saved voice @${p.name}`}
                    className="focus-ring rounded-l-full py-1 pl-2.5 pr-1.5 hover:text-primary"
                  >
                    @{p.name}
                  </button>
                  <button
                    type="button"
                    onClick={() => onRemovePreset(p.name)}
                    aria-label={`Remove saved voice @${p.name}`}
                    className="focus-ring rounded-r-full py-1 pl-0.5 pr-2 text-muted-foreground hover:text-foreground"
                  >
                    <X className="size-3" aria-hidden />
                  </button>
                </span>
              ))}
              {!naming ? (
                <button
                  type="button"
                  onClick={() => setNaming(true)}
                  className="focus-ring inline-flex items-center gap-1 rounded-full border border-dashed border-input px-2.5 py-1 text-xs text-muted-foreground hover:border-primary hover:text-foreground"
                >
                  <Plus className="size-3" aria-hidden /> New
                </button>
              ) : null}
            </div>
            {naming ? (
              <form
                className="mt-2 grid grid-cols-[minmax(0,1fr)_auto_auto] gap-1.5"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!cast) return;
                  onSavePreset(cast);
                  setName("");
                  setNaming(false);
                }}
              >
                <Label htmlFor="cast-name" className="sr-only">
                  Name for this voice
                </Label>
                <Input
                  id="cast-name"
                  autoFocus
                  value={name}
                  maxLength={30}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="@narrator"
                  className="h-8 bg-background text-sm"
                />
                <Button type="submit" size="sm" className="h-8" disabled={!cast}>
                  Save{cast ? ` @${cast}` : ""}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-8"
                  onClick={() => setNaming(false)}
                >
                  Cancel
                </Button>
              </form>
            ) : null}
            <p className="mt-1.5 text-[11px] text-muted-foreground">
              Sound is always on for this model. Voice only picks who speaks. A saved @cast is a
              named speaker and description kept on this device ({presetScope}); it is not a voice
              clone.
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
