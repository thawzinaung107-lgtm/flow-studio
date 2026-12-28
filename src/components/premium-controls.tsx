import {
  Aperture,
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
        className="focus-ring mt-2 h-11 w-full rounded-lg border border-white/15 bg-stone-950 px-3 text-sm disabled:text-stone-300"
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

export type Reference = { id: string; name: string; url: string };
export function PrivateInputs({
  images,
  limit,
  mode,
  motionName,
  upload,
  remove,
  removeMotion,
}: {
  images: Reference[];
  limit: number;
  mode: string;
  motionName: string | undefined;
  upload: (files: File[], motion: boolean) => void;
  remove: (item: Reference) => void;
  removeMotion: () => void;
}) {
  const imageInput = useRef<HTMLInputElement>(null);
  const motionInput = useRef<HTMLInputElement>(null);
  return (
    <section className="space-y-3 rounded-xl border border-dashed border-white/20 bg-black/20 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-sm font-medium">
          <LockKeyhole className="size-4 text-amber-200" aria-hidden />
          Private uploads
        </h3>
        <span className="text-xs text-stone-300">
          {images.length}/{limit} images
        </span>
      </div>
      <p className="text-xs leading-relaxed text-stone-300">
        {mode === "startend"
          ? "Add the start frame first, then the end frame."
          : limit > 1
            ? `Choose 1–${limit} reference images.`
            : "Choose one reference image."}{" "}
        JPG, PNG or WebP · up to 8 MB each.
      </p>
      <div className="flex flex-wrap gap-3">
        {images.map((item, index) => (
          <div key={item.id} className="relative overflow-hidden rounded-lg border border-white/10">
            <img src={item.url} alt={item.name} className="size-28 object-cover" />
            {mode === "startend" && (
              <span className="absolute bottom-1 left-1 rounded bg-black/85 px-2 py-1 text-xs">
                {index ? "End" : "Start"}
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
          </div>
        ))}
        <input
          ref={imageInput}
          type="file"
          accept={INPUT_ACCEPT}
          multiple={limit - images.length > 1}
          hidden
          aria-label="Upload reference images"
          onChange={(e) => {
            const files = Array.from(e.target.files ?? []);
            e.target.value = "";
            if (files.length) upload(files, false);
          }}
        />
        {images.length < limit && (
          <Button
            type="button"
            variant="outline"
            className="h-11 self-center"
            onClick={() => imageInput.current?.click()}
          >
            <ImagePlus aria-hidden />
            Add image
          </Button>
        )}
      </div>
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
