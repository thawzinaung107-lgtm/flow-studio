import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Bookmark,
  BookmarkPlus,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Undo2,
  Wand2,
} from "lucide-react";
import { MAX_PROMPT_CHARS } from "@/lib/catalog";
import { savePrompt, listPrompts } from "@/lib/studio.functions";
import {
  cleanAvoid,
  enhancePrompt,
  readPresets,
  upsertPreset,
  writePresets,
  MAX_AVOID_CHARS,
} from "@/lib/studio-options";
import {
  choices,
  fields,
  labels,
  makePreset,
  restorePreset,
  directionFor,
  type Direction,
  type PremiumPreset,
  type PremiumSettings,
} from "@/lib/premium-composer";
import { ModeName } from "./premium-controls";
import { PremiumSheet } from "./premium-sheet";
import { Input } from "./ui/input";
import { Button } from "./ui/button";
import { Textarea } from "./ui/textarea";

type Props = {
  owner: string;
  settings: PremiumSettings;
  available: string[] | undefined;
  prompt: string;
  preview: string;
  direction: Direction;
  setDirection: (d: Direction) => void;
  replace: (text: string, direction: Direction) => void;
  apply: (s: PremiumSettings, d: Direction) => void;
  hasMedia: boolean;
};
const action = "h-11 bg-amber-200 font-semibold text-stone-950 hover:bg-amber-100";
const tool =
  "focus-ring inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg border border-white/10 bg-white/[.03] px-3 text-xs font-medium text-stone-200 transition hover:bg-white/10 disabled:opacity-45 [&_svg]:size-4 [&_svg]:text-amber-200";
export function PremiumTools({
  owner,
  settings,
  prompt,
  preview,
  direction,
  setDirection,
  replace,
  apply,
  available,
  hasMedia,
}: Props) {
  const [panel, open] = useState<"direction" | "enhance" | "presets" | "prompts" | null>(null);
  const [suggestion, edit] = useState("");
  const [undo, setUndo] = useState<{
    text: string;
    direction: Direction;
    result: string;
    model: string;
  } | null>(null);
  const key = "flow-studio.premium.settings.v1." + owner;
  const [presets, setPresets] = useState<PremiumPreset[]>([]);
  const [name, setName] = useState("");
  const [feedback, setFeedback] = useState("");
  useEffect(() => {
    setPresets(readPresets<PremiumPreset>(key).filter((p) => !!restorePreset(p)));
  }, [key]);
  function store(list: PremiumPreset[]) {
    setPresets(list);
    writePresets(key, list);
  }
  function close() {
    open(null);
    setName("");
    setFeedback("");
  }
  const { kind } = settings.model;
  const count = Object.keys(directionFor(direction, kind)).length;
  useEffect(() => {
    if (undo && (prompt !== undo.result || count || settings.model.key !== undo.model))
      setUndo(null);
  }, [undo, prompt, count, settings.model.key]);
  return (
    <>
      <div className="mt-3 flex flex-wrap gap-2" role="group" aria-label="Creative tools">
        <button type="button" className={tool} onClick={() => open("direction")}>
          <Wand2 aria-hidden />
          Direction{count ? ` · ${count}` : ""}
        </button>
        <button
          type="button"
          className={tool}
          disabled={!prompt.trim()}
          onClick={() => {
            edit(enhancePrompt(preview, "", kind));
            open("enhance");
          }}
        >
          <Sparkles aria-hidden />
          Enhance
        </button>
        <button type="button" className={tool} onClick={() => open("presets")}>
          <SlidersHorizontal aria-hidden />
          Presets
        </button>
        <button type="button" className={tool} onClick={() => open("prompts")}>
          <Bookmark aria-hidden />
          Prompts
        </button>
        {undo && (
          <button
            type="button"
            className={tool}
            onClick={() => {
              replace(undo.text, undo.direction);
              setUndo(null);
            }}
          >
            <Undo2 aria-hidden />
            Undo enhance
          </button>
        )}
      </div>
      {count > 0 && (
        <div className="mt-3 rounded-xl border border-amber-200/20 bg-black/20 p-3 text-sm">
          <span className="text-xs font-medium text-amber-200">Final prompt</span>
          <p dir="auto" className="mt-1 max-h-36 overflow-auto whitespace-pre-wrap break-words">
            {preview || "Write your prompt to see the result."}
          </p>
        </div>
      )}
      {panel === "direction" && (
        <PremiumSheet
          title="Direction"
          description="Selections add text to your prompt. The model may interpret these suggestions loosely."
          close={close}
        >
          {fields(kind).map((field) => (
            <section key={field}>
              <h3 className="mb-2 text-sm font-semibold">{labels[field]}</h3>
              <div role="group" aria-label={labels[field]} className="flex flex-wrap gap-2">
                {choices[field].map((option) => (
                  <button
                    type="button"
                    key={option}
                    aria-pressed={direction[field] === option}
                    className="focus-ring min-h-10 rounded-full border border-white/15 px-3 text-sm capitalize text-stone-300 hover:bg-white/5 aria-pressed:border-amber-200 aria-pressed:bg-amber-200/10 aria-pressed:text-amber-100"
                    onClick={() =>
                      setDirection({
                        ...direction,
                        [field]: direction[field] === option ? "" : option,
                      })
                    }
                  >
                    {option}
                  </button>
                ))}
              </div>
            </section>
          ))}
          <label className="block text-sm font-semibold">
            Avoid
            <Input
              className="mt-2 h-11"
              placeholder="Blurry faces, watermarks…"
              dir="auto"
              maxLength={MAX_AVOID_CHARS}
              value={direction.avoid ?? ""}
              onChange={(e) => setDirection({ ...direction, avoid: cleanAvoid(e.target.value) })}
            />
          </label>
          <div className="rounded-xl bg-white/5 p-3 text-sm">
            <h3 className="mb-1 text-amber-200">Final prompt</h3>
            <p className="whitespace-pre-wrap break-words" dir="auto">
              {preview || "Write a prompt to preview direction."}
            </p>
          </div>
          <div className="sticky bottom-0 flex items-center justify-between bg-stone-950 py-2">
            <Button variant="outline" onClick={() => setDirection({})}>
              Reset direction
            </Button>
            <Button className={action} onClick={close}>
              Done
            </Button>
          </div>
        </PremiumSheet>
      )}
      {panel === "enhance" && (
        <PremiumSheet
          title="Enhance preview"
          description="A local suggestion with your direction included. Edit it before applying."
          close={close}
        >
          <Textarea
            aria-label="Enhanced prompt"
            className="min-h-44"
            dir="auto"
            value={suggestion}
            onChange={(e) => edit(e.target.value)}
          />
          <p className="text-right text-xs tabular-nums">
            {suggestion.length} / {MAX_PROMPT_CHARS}
          </p>
          <div className="flex justify-between">
            <Button variant="ghost" onClick={close}>
              Cancel
            </Button>
            <Button
              className={action}
              disabled={!suggestion.trim() || suggestion.length > MAX_PROMPT_CHARS}
              onClick={() => {
                const result = suggestion.trim();
                setUndo({ text: prompt, direction, result, model: settings.model.key });
                replace(result, {});
                close();
              }}
            >
              Apply enhancement
            </Button>
          </div>
        </PremiumSheet>
      )}
      {panel === "presets" && (
        <PremiumSheet
          title="Saved settings"
          description="Save model, mode, output and direction on this device for this account. Prompts and media stay separate."
          close={close}
        >
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (!name.trim()) return;
              store(upsertPreset(presets, makePreset(name, settings, direction)));
              setName("");
              setFeedback("Preset saved.");
            }}
          >
            <Input
              className="h-11 min-w-0"
              aria-label="Preset name"
              placeholder="Preset name"
              value={name}
              maxLength={48}
              onChange={(e) => setName(e.target.value)}
            />
            <Button className={action} disabled={!name.trim()}>
              {presets.some((p) => p.name === name.trim()) ? "Replace" : "Save"}
            </Button>
          </form>
          {feedback && (
            <p role="status" className="text-sm text-amber-200">
              {feedback}
            </p>
          )}
          {presets.map((p) => {
            const restored = restorePreset(p);
            if (!restored) return null;
            const blocked = !available?.includes(p.modelKey);
            const clears =
              hasMedia && (p.modelKey !== settings.model.key || p.mode !== settings.mode);
            return (
              <div
                key={p.name}
                className="flex flex-wrap items-center gap-2 border-t border-white/10 pt-3"
              >
                <div className="min-w-0 flex-1 basis-32 break-words text-sm">
                  <strong>{p.name}</strong>
                  <p className="text-xs text-stone-400">
                    {restored.settings.model.label} · <ModeName value={p.mode} /> · {p.resolution}
                    {restored.settings.model.kind === "video" && ` · ${p.duration}s`} · {p.ratio}{" "}
                    {blocked ? "· Unavailable" : ""}
                  </p>
                </div>
                <Button
                  variant="outline"
                  disabled={blocked}
                  onClick={() => {
                    apply(restored.settings, restored.direction);
                    close();
                  }}
                >
                  {clears ? "Apply & clear media" : "Apply"}
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={`Delete preset ${p.name}`}
                  onClick={() => {
                    store(presets.filter((v) => v.name !== p.name));
                    setFeedback("Preset removed.");
                  }}
                >
                  <Trash2 />
                </Button>
              </div>
            );
          })}
        </PremiumSheet>
      )}
      {panel === "prompts" && (
        <SavedPrompts
          owner={owner}
          text={preview}
          kind={kind}
          close={close}
          onSelectText={(value) => {
            replace(value, {});
            close();
          }}
        />
      )}
    </>
  );
}

function SavedPrompts({
  owner,
  text,
  kind,
  close,
  onSelectText,
}: {
  owner: string;
  text: string;
  kind: "video" | "image";
  close: () => void;
  onSelectText: (s: string) => void;
}) {
  const qc = useQueryClient();
  const [title, setTitle] = useState("");
  const saved = useQuery({
    queryKey: ["prompts", owner],
    queryFn: () => listPrompts(),
    enabled: !!owner,
  });
  const save = useMutation({
    mutationFn: () => savePrompt({ data: { title: title.trim(), prompt: text, kind } }),
    retry: false,
    onSuccess: () => {
      setTitle("");
      void qc.invalidateQueries({ queryKey: ["prompts"] });
    },
  });
  return (
    <PremiumSheet
      title="Saved prompts"
      description="Save the final prompt or replace the current prompt and direction with one from your collection."
      close={close}
    >
      <form
        className="flex flex-wrap gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (title.trim() && text && text.length <= MAX_PROMPT_CHARS && !save.isPending)
            save.mutate();
        }}
      >
        <Input
          aria-label="Prompt title"
          placeholder="Prompt title"
          className="h-11 min-w-0 flex-1 basis-40"
          maxLength={80}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />
        <Button
          className={action}
          disabled={!title.trim() || !text || text.length > MAX_PROMPT_CHARS || save.isPending}
        >
          <BookmarkPlus />
          Save prompt
        </Button>
      </form>
      {save.isSuccess && <p role="status">Prompt saved.</p>}
      {save.isError && <p role="alert">Could not save the prompt. Try again.</p>}
      {saved.isPending ? (
        <p>Loading prompts…</p>
      ) : saved.isError ? (
        <Button variant="outline" onClick={() => void saved.refetch()}>
          Retry loading prompts
        </Button>
      ) : !saved.data.length ? (
        <p>No saved prompts yet.</p>
      ) : (
        <div className="divide-y divide-white/10">
          {saved.data.map((p) => (
            <button
              type="button"
              key={p.id}
              disabled={p.prompt.length > MAX_PROMPT_CHARS}
              className="focus-ring block w-full break-words py-3 text-left text-sm disabled:opacity-50"
              onClick={() => onSelectText(p.prompt)}
            >
              <span className="font-semibold text-amber-200">
                {p.title} · {p.kind}
                {p.prompt.length > MAX_PROMPT_CHARS ? " · Too long" : ""}
              </span>
              <span className="mt-1 line-clamp-2" dir="auto">
                {p.prompt}
              </span>
            </button>
          ))}
        </div>
      )}
    </PremiumSheet>
  );
}
