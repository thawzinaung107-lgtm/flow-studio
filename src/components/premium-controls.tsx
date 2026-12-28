import {
  Aperture,
  ArrowLeft,
  ArrowRight,
  ArrowLeftRight,
  Images,
  Check,
  Clapperboard,
  Film,
  Image,
  ImagePlus,
  Layers,
  LockKeyhole,
  Orbit,
  Sparkles,
  Trash2,
  Video,
  Waves,
  Zap,
} from "lucide-react";
import { useRef } from "react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Button } from "@/components/ui/button";
import { INPUT_ACCEPT } from "@/lib/video-inputs";
import { MODELS, type PremiumModel } from "@/lib/premium-models";

const icons: Record<string, typeof Sparkles> = {
  seedance: Waves,
  kling: Clapperboard,
  grok: Orbit,
  lite: Zap,
  mini: Film,
  grokimg: Orbit,
  gpt: Layers,
  flux: Aperture,
};
const modeNames: Record<string, string> = {
  t2v: "Text to video",
  i2v: "Image to video",
  startend: "Start + end",
  r2v: "Reference to video",
  motion: "Motion transfer",
  t2i: "Text to image",
  i2i: "Image to image",
};

export function ModeName({ value }: { value: string }) {
  return <>{modeNames[value] ?? value}</>;
}

export function ModelPicker({
  model,
  available,
  choose,
  busy,
}: {
  model: PremiumModel;
  available: string[] | undefined;
  choose: (m: PremiumModel) => void;
  busy: boolean;
}) {
  return (
    <Tabs
      value={model.kind}
      activationMode="manual"
      onValueChange={(kind) =>
        choose(
          MODELS.find((m) => m.kind === kind && (!available || available.includes(m.key))) ??
            MODELS.find((m) => m.kind === kind)!,
        )
      }
    >
      <TabsList
        aria-label="Output type"
        className="grid h-13 w-full grid-cols-2 bg-black/35 sm:max-w-sm"
      >
        {(["image", "video"] as const).map((kind) => {
          const Icon = kind === "image" ? Image : Video;
          return (
            <TabsTrigger
              key={kind}
              value={kind}
              disabled={busy}
              className="h-11 gap-2 capitalize data-[state=active]:bg-amber-200 data-[state=active]:text-stone-950"
            >
              <Icon aria-hidden className="size-4" />
              {kind === "image" ? "Image" : "Video"}
            </TabsTrigger>
          );
        })}
      </TabsList>
      {(["image", "video"] as const).map((kind) => (
        <TabsContent key={kind} value={kind} className="mt-5">
          <h2 className="mb-3 text-sm font-semibold">Choose a model</h2>
          <div className="grid grid-cols-2 gap-2.5 md:grid-cols-3 xl:grid-cols-4">
            {MODELS.filter((m) => m.kind === kind).map((m) => {
              const Icon = icons[m.key] ?? Sparkles;
              const logo =
                m.key === "seedance" || m.key === "mini"
                  ? "/model-logos/seedance.svg"
                  : m.key === "grok" || m.key === "lite" || m.key === "grokimg"
                    ? "/model-logos/grok.svg"
                    : m.key === "kling"
                      ? "/model-logos/kling.svg"
                      : null;
              const unavailable = available && !available.includes(m.key);
              return (
                <button
                  key={m.key}
                  type="button"
                  aria-pressed={m.key === model.key}
                  onClick={() => choose(m)}
                  className="focus-ring flex cursor-pointer flex-col rounded-xl border border-white/10 bg-white/[.025] p-3 text-left transition-colors hover:border-amber-200/50 aria-pressed:border-amber-200/80 aria-pressed:bg-gradient-to-br aria-pressed:from-amber-300/15 aria-pressed:to-amber-200/[.02] sm:p-4"
                >
                  <span className="mb-3 flex w-full items-center justify-between text-amber-200">
                    {logo ? (
                      <img src={logo} alt="" aria-hidden="true" className="size-6 object-contain" />
                    ) : (
                      <Icon aria-hidden className="size-5" />
                    )}
                    {m.key === model.key && <Check aria-hidden className="size-4" />}
                  </span>
                  <span className="text-sm font-semibold">{m.label}</span>
                  <span className="mt-1 text-xs leading-relaxed text-stone-300">
                    {unavailable ? "Unavailable" : m.badge}
                  </span>
                </button>
              );
            })}
          </div>
        </TabsContent>
      ))}
    </Tabs>
  );
}

export function Setting({
  label,
  options,
  value,
  change,
}: {
  label: string;
  options: (string | number)[];
  value: string | number;
  change: (value: string) => void;
}) {
  const id = `premium-${label.toLowerCase().replaceAll(" ", "-")}`;
  return (
    <div>
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      <select
        id={id}
        value={value}
        onChange={(e) => change(e.target.value)}
        disabled={options.length === 1}
        className="focus-ring mt-2 h-11 w-full min-w-0 rounded-lg border border-white/15 bg-stone-950 px-1.5 text-sm disabled:text-stone-300 sm:px-3"
      >
        {options.map((option) => (
          <option key={option} value={option}>
            {typeof option === "number"
              ? `${option}s`
              : (modeNames[option] ?? (option === "auto" ? "Automatic" : option))}
          </option>
        ))}
      </select>
    </div>
  );
}

export type Reference = { id: string; name: string; url: string; jobId?: string; frame?: number };

export function PrivateInputs({
  images,
  limit,
  mode,
  motionName,
  upload,
  remove,
  removeMotion,
  library,
  move,
  busy,
}: {
  images: Reference[];
  limit: number;
  mode: string;
  motionName: string | undefined;
  upload: (files: File[], motion: boolean, frame?: number) => void;
  remove: (item: Reference) => void;
  removeMotion: () => void;
  library: (frame?: number) => void;
  move: (from: number, to: number) => void;
  busy: boolean;
}) {
  const imageInput = useRef<HTMLInputElement>(null);
  const motionInput = useRef<HTMLInputElement>(null);
  const target = useRef<number | undefined>(undefined);
  const dragging = useRef<number | null>(null);
  const frames = mode === "startend";
  function buttons(frame?: number) {
    const label = frame === 0 ? "start" : frame === 1 ? "end" : "";
    return (
      <div className="flex flex-wrap justify-center gap-2">
        <Button
          type="button"
          variant="outline"
          className="min-h-11 max-w-full px-2 text-xs sm:px-3 sm:text-sm"
          aria-label={label ? `Upload ${label} frame` : "Add image"}
          onClick={() => {
            target.current = frame;
            imageInput.current?.click();
          }}
        >
          <ImagePlus aria-hidden />
          {frames ? "Upload" : "Add image"}
        </Button>
        <Button
          type="button"
          variant="outline"
          className="min-h-11 max-w-full px-2 text-xs sm:px-3 sm:text-sm"
          aria-label={label ? `Choose ${label} frame from Library` : "Choose from Library"}
          onClick={() => library(frame)}
        >
          <Images aria-hidden />
          Library
        </Button>
      </div>
    );
  }
  function tile(item: Reference, index: number) {
    return (
      <div
        key={item.id}
        className="relative min-w-0 overflow-hidden rounded-lg border border-white/10 bg-black/30"
        draggable={!busy && images.length > 1}
        onDragStart={(e) => {
          dragging.current = index;
          e.dataTransfer.effectAllowed = "move";
          e.dataTransfer.setData("text/plain", String(index));
        }}
        onDragEnd={() => {
          dragging.current = null;
        }}
        onDragOver={(e) => {
          if (dragging.current !== null) e.preventDefault();
        }}
        onDrop={(e) => {
          if (dragging.current === null || busy) return;
          e.preventDefault();
          move(dragging.current, index);
          dragging.current = null;
        }}
      >
        <img
          draggable={false}
          src={item.url}
          alt={item.name}
          className={frames ? "h-32 w-full object-contain" : "aspect-square w-full object-cover"}
        />
        {!frames && (
          <span className="absolute top-1 left-1 rounded bg-black/80 px-2 py-1 text-xs">
            {index + 1}
          </span>
        )}
        <button
          type="button"
          className="focus-ring absolute top-1 right-1 grid size-10 cursor-pointer place-items-center rounded-full bg-black/85"
          aria-label={`Remove ${item.name}`}
          onClick={() => remove(item)}
        >
          <Trash2 aria-hidden className="size-4" />
        </button>
        {!frames && images.length > 1 && (
          <div className="grid grid-cols-2">
            <button
              type="button"
              disabled={!index}
              aria-label={`Move image ${index + 1} earlier`}
              onClick={() => move(index, index - 1)}
              className="focus-ring grid h-10 place-items-center disabled:opacity-30"
            >
              <ArrowLeft className="size-4" />
            </button>
            <button
              type="button"
              disabled={index === images.length - 1}
              aria-label={`Move image ${index + 1} later`}
              onClick={() => move(index, index + 1)}
              className="focus-ring grid h-10 place-items-center disabled:opacity-30"
            >
              <ArrowRight className="size-4" />
            </button>
          </div>
        )}
      </div>
    );
  }
  return (
    <section
      className="space-y-3 rounded-xl border border-dashed border-white/20 bg-black/20 p-3 sm:p-4"
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes("Files")) e.preventDefault();
      }}
      onDrop={(e) => {
        if (!e.dataTransfer.files.length) return;
        e.preventDefault();
        if (!busy) upload(Array.from(e.dataTransfer.files), false);
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-sm font-medium">
          <LockKeyhole className="size-4 text-amber-200" aria-hidden />
          {frames ? "Start & end frames" : "Private references"}
        </h3>
        <span className="text-xs text-stone-300">
          {images.length}/{limit} images
        </span>
      </div>
      <p className="text-xs leading-relaxed text-stone-300">
        {frames
          ? "Choose each frame or drop two images in order."
          : limit > 1
            ? "Drop images here. Drag to reorder or use the arrows."
            : "Add one image from your device or Library."}{" "}
        JPG, PNG or WebP · up to 8 MB each.
      </p>
      <input
        ref={imageInput}
        type="file"
        accept={INPUT_ACCEPT}
        multiple={!frames && limit - images.length > 1}
        hidden
        aria-label="Upload reference images"
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          e.target.value = "";
          if (files.length) upload(files, false, target.current);
          target.current = undefined;
        }}
      />
      {frames ? (
        <>
          <div className="grid grid-cols-2 gap-2">
            {["Start", "End"].map((label, index) => {
              const item = images.find((i) => i.frame === index);
              return (
                <div key={label} className="min-w-0 space-y-2">
                  <h4 className="text-sm text-amber-100">{label} frame</h4>
                  {item ? (
                    tile(item, images.indexOf(item))
                  ) : (
                    <div className="grid min-h-32 place-items-center rounded-lg bg-black/25 p-2">
                      {buttons(index)}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
          <Button
            type="button"
            variant="outline"
            disabled={images.length !== 2}
            onClick={() => move(0, 1)}
            className="h-11 w-full"
          >
            <ArrowLeftRight aria-hidden />
            Swap frames
          </Button>
        </>
      ) : (
        <>
          {images.length > 0 && (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">{images.map(tile)}</div>
          )}
          {images.length < limit && buttons()}
        </>
      )}
      {mode === "motion" && (
        <div className="border-t border-white/10 pt-3">
          <input
            ref={motionInput}
            type="file"
            hidden
            aria-label="Upload motion video"
            accept="video/mp4"
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (file) upload([file], true);
            }}
          />
          {motionName ? (
            <div className="flex items-center gap-3 text-sm">
              <Film className="size-4 shrink-0" aria-hidden />
              <span className="truncate">{motionName}</span>
              <Button
                variant="outline"
                className="ml-auto h-11"
                aria-label="Remove motion video"
                onClick={removeMotion}
              >
                <Trash2 aria-hidden />
              </Button>
            </div>
          ) : (
            <Button
              type="button"
              variant="outline"
              className="h-11"
              onClick={() => motionInput.current?.click()}
            >
              <Film aria-hidden />
              Add MP4 · up to 20 MB
            </Button>
          )}
        </div>
      )}
    </section>
  );
}
