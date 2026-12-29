import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import {
  ArrowUp,
  BookmarkPlus,
  Mic,
  Plus,
  SlidersHorizontal,
  Sparkles,
  Undo2,
  Wand2,
} from "lucide-react";
import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { PanelLoading, ResponsivePanel, Segmented } from "./composer-controls";
import type { Slot } from "./composer-panels";
import { useAuth } from "@/hooks/use-auth";
import {
  creditLabel,
  outputCost,
  STARTER,
  isTopapiVideo,
  MAX_PROMPT_CHARS,
  MAX_VOICE_DESCRIPTION,
  modelReady,
  promptLength,
  splitBatchPrompts,
  submitErrorMessage,
  type ModelOption,
  type Readiness,
} from "@/lib/catalog";
import { saveGuestDraft, sanitizeDraft, type Draft } from "@/lib/draft";
import { accountQuery } from "@/lib/queries";
import {
  capabilityOf,
  composePrompt,
  directionSuffix,
  EMPTY_GUIDANCE,
  enhancePrompt,
  guidanceCount,
  presetKey,
  readPresets,
  upsertPreset,
  writePresets,
  type SettingsPreset,
  type VoicePreset,
} from "@/lib/studio-options";
import {
  listOmniSources,
  removeVideoInputFn,
  savePrompt,
  submitJobsFn,
  uploadVideoInputFn,
  videoInputLinksFn,
} from "@/lib/studio.functions";
import {
  checkInputImage,
  IMAGE_MODE_HINT,
  IMAGE_MODE_LABEL,
  IMAGE_MODE_LIMITS,
  imageCountOk,
  inputMessage,
  type ImageMode,
} from "@/lib/video-inputs";

// Keep the dock interactive while the requested panel downloads.
const loadPanels = () => import("./composer-panels");
const AttachPanel = lazy(() => loadPanels().then((m) => ({ default: m.AttachPanel })));
const DirectionPanel = lazy(() => loadPanels().then((m) => ({ default: m.DirectionPanel })));
const SettingsPanel = lazy(() => loadPanels().then((m) => ({ default: m.SettingsPanel })));
const VoiceTray = lazy(() => loadPanels().then((m) => ({ default: m.VoiceTray })));

interface Props {
  draft: Draft;
  onChange: (patch: Partial<Draft>) => void;
  models: ModelOption[];
  ready: Readiness;
  maxBatchSize: number;
  maxActiveJobs: number;
  starterEnabled?: boolean;
}

const MYANMAR = /[\u1000-\u109F\uAA60-\uAA7F\uA9E0-\uA9FF]/;
const VOICE_NAME: Record<string, string> = { aria: "Aria", helio: "Helio" };
type PanelName = "settings" | "direction" | "attach";

function shortName(model: ModelOption): string {
  // The duration already appears in the summary.
  return model.label.replace(/ · \d+s$/, "");
}

/** How far the on-screen keyboard covers the page, so the dock can sit above it. */
function useKeyboardInset(): number {
  const [inset, setInset] = useState(0);
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const update = () => {
      const covered = Math.round(window.innerHeight - vv.height - vv.offsetTop);
      setInset(covered > 80 ? covered : 0);
    };
    vv.addEventListener("resize", update);
    vv.addEventListener("scroll", update);
    update();
    return () => {
      vv.removeEventListener("resize", update);
      vv.removeEventListener("scroll", update);
    };
  }, []);
  return inset;
}

function Tip({ label, children }: { label: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <Tooltip open={open} onOpenChange={setOpen}>
      <TooltipTrigger
        asChild
        onPointerEnter={(event) => {
          if (event.pointerType !== "touch") setOpen(true);
        }}
        onPointerLeave={() => setOpen(false)}
      >
        {children}
      </TooltipTrigger>
      <TooltipContent
        side="top"
        sideOffset={8}
        className="pointer-events-none z-[60] max-w-60 bg-popover text-popover-foreground shadow-lg ring-1 ring-border"
      >
        {label}
      </TooltipContent>
    </Tooltip>
  );
}

const ICON_BUTTON =
  "focus-ring relative inline-flex size-9 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground disabled:pointer-events-none disabled:opacity-40 aria-disabled:cursor-not-allowed aria-disabled:opacity-50 aria-expanded:bg-accent aria-expanded:text-accent-foreground";

export function Composer({
  starterEnabled,
  draft,
  onChange,
  models,
  ready,
  maxBatchSize,
  maxActiveJobs,
}: Props) {
  const { user, ready: authReady } = useAuth();
  const userId = user?.id ?? null;
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const account = useQuery({ ...accountQuery, enabled: !!user });
  const submit = useServerFn(submitJobsFn);
  const save = useServerFn(savePrompt);
  const uploadInput = useServerFn(uploadVideoInputFn);
  const removeInput = useServerFn(removeVideoInputFn);
  const fetchLinks = useServerFn(videoInputLinksFn);

  const draftRef = useRef(draft);
  draftRef.current = draft;

  // ── What is selected, and what that model can really do ──
  const kindModels = models.filter((m) => m.kind === draft.kind);
  // Default a new draft to an available model. Never replace an explicit selection.
  const model = draft.modelKey
    ? kindModels.find((m) => m.model_key === draft.modelKey)
    : (kindModels.find((m) => modelReady(m, ready)) ?? kindModels[0]);
  const cap = capabilityOf(model, draft.imageMode);
  const seconds = cap.durations?.includes(draft.seconds)
    ? draft.seconds
    : (cap.durations?.at(-1) ?? 8);
  const size = cap.resolution === "select" ? draft.size : "720p";
  const fetchSources = useServerFn(listOmniSources);
  const [sourceId, setSourceId] = useState("");
  const sources = useQuery({
    queryKey: ["omni-sources", userId],
    queryFn: () => fetchSources(),
    enabled: !!user && !!cap.extend,
  });
  const source = user && cap.extend ? sources.data?.find((r) => r.id === sourceId) : undefined;
  const ratio = source?.aspect_ratio === "9:16" ? "9:16" : source ? "16:9" : draft.videoRatio;
  const topVideo = isTopapiVideo(model);
  const topModel = models.find((m) => isTopapiVideo(m));
  // Readiness belongs to the chosen model's own provider; one video provider never covers for the other.
  const kindReady = model ? modelReady(model, ready) : false;
  const modelLabel = model ? shortName(model) : "This model";

  // ── The prompts exactly as they would be sent. The text the person wrote is never rewritten. ──
  const rawPrompts = draft.batch
    ? splitBatchPrompts(draft.text)
    : draft.text.trim()
      ? [draft.text.trim()]
      : [];
  const suffix = directionSuffix(
    draft.mode === "advanced" ? draft.guidance : null,
    draft.composition,
    draft.kind,
    cap,
  );
  const finalPrompts = rawPrompts.map((p) => composePrompt(p, suffix));
  const jobs = finalPrompts.length * draft.outputs;
  const remaining =
    user && account.data ? (account.data.remaining ?? (starterEnabled ? STARTER : null)) : null;
  const { free, paid, unit, total } = outputCost(model, jobs, remaining, {
    seconds,
    resolution: size,
  });
  const maxJobs = Math.min(maxBatchSize, maxActiveJobs);
  const directionCount = guidanceCount(draft.guidance, draft.kind);

  // ── Provider-native options. Nothing set for one provider is ever sent to another. ──
  const voiceText = draft.voiceDescription.trim();
  const voiceTooLong = topVideo && Array.from(voiceText).length > MAX_VOICE_DESCRIPTION;
  const imageMode: ImageMode = cap.imageModes.includes(draft.imageMode) ? draft.imageMode : "text";
  const imageMax =
    imageMode === "reference" ? (cap.referenceLimit ?? 5) : IMAGE_MODE_LIMITS[imageMode].max;

  const [previews, setPreviews] = useState<Record<string, string>>({});
  const [guestImages, setGuestImages] = useState<Slot[]>([]);
  const ownIds = user && draft.inputOwner === user.id ? draft.imageIds : [];
  const linksQuery = useQuery({
    queryKey: ["input-links", userId, ownIds.join(",")],
    queryFn: () => fetchLinks({ data: { ids: ownIds } }),
    enabled: !!user && ownIds.length > 0,
    staleTime: 60_000,
  });
  const linkById = new Map((linksQuery.data?.items ?? []).map((i) => [i.id, i.url]));
  const allSlots: Slot[] = user
    ? ownIds.map((id) => ({ key: id, url: previews[id] ?? linkById.get(id) ?? null }))
    : guestImages;
  const slots = allSlots.slice(0, imageMax);
  const imageIds = user && imageMode !== "text" ? slots.map((s) => s.key) : [];

  // Image ids are only good for the account that uploaded them: a different or signed-out person starts clean.
  useEffect(() => {
    if (!authReady) return;
    const d = draftRef.current;
    if (d.imageIds.length > 0 && d.inputOwner !== userId)
      onChange({ imageIds: [], inputOwner: null });
  }, [authReady, userId, draft.imageIds.length, draft.inputOwner]); // eslint-disable-line react-hooks/exhaustive-deps
  // After a reload, anything the server no longer has is dropped instead of being sent as a stale reference.
  useEffect(() => {
    if (!linksQuery.data) return;
    const alive = new Set(linksQuery.data.items.map((i) => i.id));
    const d = draftRef.current;
    const kept = d.imageIds.filter((id) => alive.has(id));
    if (kept.length !== d.imageIds.length) {
      onChange({ imageIds: kept });
      toast("An attached image is no longer available and was removed.");
    }
  }, [linksQuery.data]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (user) setGuestImages([]);
  }, [user]);

  const setSlots = (next: Slot[]) => {
    if (user)
      onChange({ imageIds: next.map((s) => s.key), inputOwner: next.length > 0 ? user.id : null });
    else setGuestImages(next);
  };
  const discard = (keys: string[]) => {
    // Best effort: an image a waiting job still needs is kept by the server, and old leftovers are cleared later.
    if (user) for (const id of keys) void removeInput({ data: { id } }).catch(() => undefined);
  };

  const addImages = useMutation({
    mutationFn: async ({ files, replaceIndex }: { files: File[]; replaceIndex: number | null }) => {
      const added: Slot[] = [];
      for (const file of files) {
        const checked = checkInputImage(new Uint8Array(await file.arrayBuffer()));
        if (!checked.ok) throw new Error(checked.code);
        const url = URL.createObjectURL(file);
        if (!user) {
          added.push({ key: crypto.randomUUID(), url });
          continue;
        }
        const form = new FormData();
        form.append("file", file);
        const res = await uploadInput({ data: form });
        if (!res.ok) throw new Error(res.code);
        setPreviews((p) => ({ ...p, [res.id]: url }));
        added.push({ key: res.id, url });
      }
      return { added, replaceIndex };
    },
    onSuccess: ({ added, replaceIndex }) => {
      const d = draftRef.current;
      const current: Slot[] = (
        user
          ? d.inputOwner === user.id
            ? d.imageIds.map((id) => ({ key: id, url: null }))
            : []
          : guestImages
      ).slice(0, imageMax);
      const first = added[0];
      if (replaceIndex !== null && first && current[replaceIndex]) {
        const old = current[replaceIndex];
        current[replaceIndex] = first;
        discard([old.key, ...added.slice(1).map((s) => s.key)]);
        setSlots(current);
        return;
      }
      const room = Math.max(0, imageMax - current.length);
      discard(added.slice(room).map((s) => s.key));
      if (added.length > room)
        toast(
          `This mode takes ${imageMax} image${imageMax === 1 ? "" : "s"}; the extra ones weren't added.`,
        );
      setSlots([...current, ...added.slice(0, room)]);
    },
    onError: (error) => toast.error(inputMessage(error instanceof Error ? error.message : "")),
  });

  const setImageMode = (mode: ImageMode) => {
    const keep = mode === "reference" ? (cap.referenceLimit ?? 5) : IMAGE_MODE_LIMITS[mode].max;
    if (mode !== "text" && allSlots.length > keep) {
      discard(allSlots.slice(keep).map((s) => s.key));
      setSlots(allSlots.slice(0, keep));
    }
    onChange({ imageMode: mode });
  };

  // ── Presets kept on this device, one set per account ──
  const scopeName = user ? "this account" : "guest";
  const [voicePresets, setVoicePresets] = useState<VoicePreset[]>([]);
  const [settingsPresets, setSettingsPresets] = useState<SettingsPreset[]>([]);
  useEffect(() => {
    if (!authReady) return;
    setVoicePresets(readPresets<VoicePreset>(presetKey("voices", userId)));
    setSettingsPresets(readPresets<SettingsPreset>(presetKey("settings", userId)));
  }, [authReady, userId]);
  const storeVoices = (list: VoicePreset[]) => {
    setVoicePresets(list);
    writePresets(presetKey("voices", userId), list);
  };
  const storeSettings = (list: SettingsPreset[]) => {
    setSettingsPresets(list);
    writePresets(presetKey("settings", userId), list);
  };

  // ── Dock state ──
  const [panel, setPanel] = useState<PanelName | null>(null);
  const [voiceOpen, setVoiceOpen] = useState(false);
  const [confirmation, setConfirmation] = useState<string | null>(null);
  const [saveOpen, setSaveOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [enhance, setEnhance] = useState<{ suggestion: string; text: string } | null>(null);
  const [undo, setUndo] = useState<Pick<Draft, "text" | "guidance" | "composition"> | null>(null);
  const toggle = (name: PanelName) => setPanel((p) => (p === name ? null : name));
  const useTopModel = () => {
    if (topModel) onChange({ kind: "video", modelKey: topModel.model_key });
  };

  const dockRef = useRef<HTMLElement>(null);
  const promptRef = useRef<HTMLTextAreaElement>(null);
  const keyboard = useKeyboardInset();
  // The prompt grows with its text up to a share of the screen, then scrolls, so the dock never covers the page.
  useEffect(() => {
    const el = promptRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, Math.max(96, Math.round(window.innerHeight * (draft.batch ? 0.34 : 0.26))))}px`;
  }, [draft.text, draft.batch]);

  // ── Submission ──
  const balance = account.data?.balance;
  const short = balance !== undefined && total > balance;
  const tooLong = finalPrompts.some((p) => promptLength(p) > MAX_PROMPT_CHARS);
  const imagesWrong = imageMode !== "text" && !imageCountOk(imageMode, slots.length);
  const blocker = !model
    ? kindModels.length
      ? "Your previous model is unavailable. Choose another in Model and settings."
      : "No models are available for this type right now."
    : cap.extend && user && !source
      ? "Choose a completed clip in Model and settings."
      : finalPrompts.length === 0
        ? null
        : tooLong
          ? `With direction added, each prompt can be up to ${MAX_PROMPT_CHARS.toLocaleString()} characters.`
          : jobs > maxBatchSize
            ? `That's ${jobs} jobs. One submission can hold up to ${maxBatchSize}.`
            : jobs > maxActiveJobs
              ? `That's ${jobs} jobs. You can have up to ${maxActiveJobs} in progress at once.`
              : voiceTooLong
                ? `The voice description can be up to ${MAX_VOICE_DESCRIPTION} characters.`
                : imagesWrong
                  ? imageMode === "reference"
                    ? `Add 1 to ${imageMax} reference images.`
                    : IMAGE_MODE_HINT[imageMode]
                  : addImages.isPending
                    ? "Wait for the images to finish uploading."
                    : null;

  const payload = model
    ? {
        outputs: draft.outputs,
        items: finalPrompts.map((prompt) => ({
          modelKey: model.model_key,
          prompt,
          ...(draft.kind === "image" ? { aspectRatio: draft.ratio } : {}),
          ...(cap.durations
            ? {
                aspectRatio: ratio,
                seconds,
                size,
                ...(source ? { sourceJob: source.id } : {}),
                ...(imageMode !== "text" ? { imageMode, imageIds } : {}),
              }
            : {}),
          ...(topVideo
            ? {
                aspectRatio: draft.videoRatio,
                ...(draft.voice ? { voice: draft.voice } : {}),
                ...(voiceText ? { voiceDescription: voiceText } : {}),
                ...(imageMode !== "text" ? { imageMode, imageIds } : {}),
              }
            : {}),
        })),
      }
    : null;
  // One key per confirmed submission. A retry after a dropped connection reuses it, so the same work
  // can never be charged or queued twice; any change to what would be sent starts a fresh key.
  const signature = JSON.stringify(payload);
  const quoteKey = JSON.stringify([signature, total, free]);
  const confirmOpen = confirmation !== null;
  const changed = confirmation !== quoteKey;
  const batchKey = useRef<string | null>(null);
  useEffect(() => {
    batchKey.current = null;
  }, [signature]);

  const submitMutation = useMutation({
    mutationFn: async () => {
      if (!payload) throw new Error("no model");
      batchKey.current ??= crypto.randomUUID();
      return submit({ data: { batchKey: batchKey.current, expectedTotal: total, ...payload } });
    },
    onSuccess: (result) => {
      if (!result.ok) {
        if (["quote_changed", "insufficient_credits", "unknown_model"].includes(result.code)) {
          setConfirmation(null);
          for (const key of ["account", "billing", "catalog"])
            void queryClient.invalidateQueries({ queryKey: [key] });
        }
        toast.error(submitErrorMessage(result.code));
        if (result.code === "bad_images")
          void queryClient.invalidateQueries({ queryKey: ["input-links"] });
        return;
      }
      setConfirmation(null);
      batchKey.current = null;
      setUndo(null);
      onChange({
        text: "",
        ...(draftRef.current.keepVoice ? {} : { voice: "", voiceDescription: "" }),
      });
      void queryClient.invalidateQueries({ queryKey: ["account"] });
      void queryClient.invalidateQueries({ queryKey: ["jobs"] });
      void queryClient.invalidateQueries({ queryKey: ["billing"] });
      toast.success(
        result.jobIds.length === 1
          ? "Added to your queue"
          : `${result.jobIds.length} jobs added to your queue`,
      );
      void navigate({ to: "/queue" });
    },
    onError: () => toast.error("Submission unconfirmed. Check Queue or retry the same request."),
  });

  const saveMutation = useMutation({
    mutationFn: () =>
      save({ data: { title: title.trim(), prompt: draft.text.trim(), kind: draft.kind } }),
    onSuccess: () => {
      setSaveOpen(false);
      setTitle("");
      void queryClient.invalidateQueries({ queryKey: ["prompts"] });
      toast.success("Prompt saved");
    },
    onError: () => toast.error("The prompt couldn't be saved"),
  });

  const openEnhance = () => {
    const suggestion = draft.batch
      ? rawPrompts.map((p) => enhancePrompt(p, suffix, draft.kind)).join("\n")
      : enhancePrompt(draft.text, suffix, draft.kind);
    setEnhance({ suggestion, text: suggestion });
  };
  const applyEnhance = () => {
    if (!enhance) return;
    // The direction is now part of the text, so it is cleared here and can't be added a second time.
    setUndo({ text: draft.text, guidance: draft.guidance, composition: draft.composition });
    onChange({ text: enhance.text, guidance: EMPTY_GUIDANCE, composition: "auto" });
    setEnhance(null);
    toast("Prompt enhanced. You can undo it from the composer.");
  };

  // ── Short descriptions for the summary pill and the confirmation ──
  const summaryParts = !model
    ? ["No model"]
    : draft.kind === "image"
      ? [shortName(model), draft.ratio]
      : cap.shape.type === "native"
        ? [
            shortName(model),
            cap.length.type === "fixed" ? `${cap.length.seconds}s` : `${seconds}s`,
            ratio,
            cap.durations ? size : "Native res",
          ]
        : [
            shortName(model),
            "Auto length",
            draft.composition === "auto"
              ? "Auto shape"
              : draft.composition === "landscape"
                ? "Landscape hint"
                : "Vertical hint",
            "Auto res",
          ];
  if (draft.outputs > 1) summaryParts.push(`×${draft.outputs}`);
  const summary = summaryParts.join(" · ");
  const clipLine = topVideo
    ? [
        draft.videoRatio,
        "10s",
        "sound on",
        `voice: ${draft.voice ? (VOICE_NAME[draft.voice] ?? draft.voice) : "Auto"}`,
        imageMode === "text"
          ? "text only"
          : `${IMAGE_MODE_LABEL[imageMode].toLowerCase()} (${slots.length})`,
      ].join(" · ")
    : cap.durations
      ? [
          ratio,
          seconds + "s",
          size,
          source ? "Extend · " + source.prompt : IMAGE_MODE_LABEL[imageMode],
          ...(slots.length ? [slots.length + " attached"] : []),
        ].join(" · ")
      : null;
  const costLine = !model
    ? ""
    : !jobs
      ? remaining?.[model.kind]
        ? `${remaining[model.kind]} free left · then ${creditLabel(unit)} each`
        : `${creditLabel(unit)} each`
      : free
        ? `${free} free${paid ? ` + ${paid} × ${unit}` : ""} = ${creditLabel(total)}`
        : `${jobs} × ${unit} = ${creditLabel(total)}`;
  const notice = blocker
    ? { tone: "text-destructive", text: blocker, alert: true }
    : !kindReady
      ? {
          tone: "text-warning",
          text: `${modelLabel} is unavailable. Choose a ready model to generate.`,
          alert: false,
        }
      : !user
        ? {
            tone: "text-muted-foreground",
            text: starterEnabled
              ? "Sign in to get 2 free videos and 3 free images on any available model."
              : "Sign in to generate and save results. Your prompt and settings stay here.",
            alert: false,
          }
        : account.isError
          ? {
              tone: "text-destructive",
              text: "Could not load your balance. Refresh to try again.",
              alert: true,
            }
          : null;

  return (
    <TooltipProvider delayDuration={0} skipDelayDuration={0} disableHoverableContent>
      {/* The gallery scrolls independently above the dock, even when a draft grows. */}
      <div
        className="z-30 shrink-0 border-t bg-background px-2 py-2 [--nav-offset:calc(3.5rem+env(safe-area-inset-bottom))] sm:px-4 md:py-3 md:[--nav-offset:0px]"
        style={
          keyboard > 0 ? { marginBottom: `max(0px, ${keyboard}px - var(--nav-offset))` } : undefined
        }
      >
        <section
          ref={dockRef}
          aria-labelledby="composer-heading"
          className="mx-auto max-h-[60dvh] w-full max-w-3xl overflow-y-auto rounded-3xl border border-border bg-card shadow-xl"
          style={
            keyboard > 0
              ? { maxHeight: `max(8rem, calc(100dvh - ${keyboard}px - 5rem))` }
              : undefined
          }
        >
          <h2 id="composer-heading" className="sr-only">
            What are you making?
          </h2>

          {voiceOpen ? (
            <Suspense fallback={<PanelLoading />}>
              <VoiceTray
                supported={cap.voice}
                unsupportedText={
                  draft.kind === "image"
                    ? "Voice is for video clips. Images have no sound."
                    : "This model chooses the voice automatically. To pick a voice, use Omni Flash."
                }
                switchLabel={topModel ? topModel.label : null}
                onSwitch={useTopModel}
                draft={draft}
                onChange={onChange}
                presets={voicePresets}
                presetScope={scopeName}
                onSavePreset={(name) =>
                  storeVoices(
                    upsertPreset(voicePresets, {
                      name,
                      voice: draft.voice,
                      description: voiceText,
                    }),
                  )
                }
                onRemovePreset={(name) => storeVoices(voicePresets.filter((p) => p.name !== name))}
                onClose={() => setVoiceOpen(false)}
              />
            </Suspense>
          ) : null}

          <div className="px-3 pt-2 sm:px-4">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
              <Segmented
                label="Controls"
                className="[&>button]:h-10 [&>button]:text-[13px] md:[&>button]:h-9"
                value={draft.mode}
                onChange={(mode) => onChange({ mode })}
                options={[
                  { value: "standard", label: "Standard" },
                  { value: "advanced", label: "Advanced" },
                ]}
              />
              {draft.mode === "advanced" ? (
                <button
                  type="button"
                  aria-haspopup="dialog"
                  aria-expanded={panel === "direction"}
                  onClick={() => toggle("direction")}
                  className="focus-ring inline-flex h-9 items-center gap-1.5 rounded-full border border-input px-3 text-xs text-muted-foreground hover:text-foreground aria-expanded:border-primary aria-expanded:text-primary"
                >
                  <Wand2 className="size-3.5" aria-hidden /> Direction
                  {directionCount > 0 ? ` · ${directionCount}` : ""}
                </button>
              ) : null}
              {undo ? (
                <button
                  type="button"
                  onClick={() => {
                    onChange(undo);
                    setUndo(null);
                  }}
                  className="focus-ring inline-flex h-9 items-center gap-1.5 rounded-full border border-input px-3 text-xs text-muted-foreground hover:text-foreground"
                >
                  <Undo2 className="size-3.5" aria-hidden /> Undo enhance
                </button>
              ) : null}
              <p
                className="ml-auto font-mono text-xs tabular-nums text-muted-foreground"
                aria-live="polite"
              >
                <span className="sr-only">Cost before you submit: </span>
                {jobs > 0 ? <span className="text-primary">{costLine}</span> : costLine}
              </p>
            </div>

            {imageMode !== "text" ? (
              <button
                type="button"
                onClick={() => setPanel("attach")}
                aria-label={`${IMAGE_MODE_LABEL[imageMode]}: ${slots.length} of ${imageMax} images. Edit images`}
                className="focus-ring mt-2 flex w-full items-center gap-2 rounded-xl border border-input bg-background p-1.5 text-left"
              >
                {slots.map((slot) => (
                  <span
                    key={slot.key}
                    className="size-10 shrink-0 overflow-hidden rounded-lg bg-secondary"
                  >
                    {slot.url ? (
                      <img src={slot.url} alt="" className="size-full object-cover" />
                    ) : null}
                  </span>
                ))}
                <span className="min-w-0 flex-1 truncate px-1 text-xs text-muted-foreground">
                  <span className="text-foreground">{IMAGE_MODE_LABEL[imageMode]}</span> ·{" "}
                  {slots.length} of {imageMax}
                  {!user && slots.length > 0 ? " · preview only" : ""}
                </span>
              </button>
            ) : null}

            <Label htmlFor="prompt" className="sr-only">
              Prompt
            </Label>
            <Textarea
              ref={promptRef}
              id="prompt"
              value={draft.text}
              onChange={(e) => onChange({ text: e.target.value })}
              lang={MYANMAR.test(draft.text) ? "my" : undefined}
              dir="auto"
              spellCheck={false}
              rows={draft.batch ? 2 : 1}
              placeholder={
                draft.batch
                  ? "One prompt per line…"
                  : "Describe the shot: subject, place, light, mood. မြန်မာလိုလည်း ရေးနိုင်ပါတယ်။"
              }
              className="mt-1 min-h-10 resize-none rounded-none border-0 bg-transparent px-1 py-1 text-base leading-relaxed shadow-none placeholder:text-muted-foreground/70 focus-visible:ring-0 md:text-[17px]"
            />
            <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-3 px-1 pb-1 text-xs">
              {notice ? (
                <p role={notice.alert ? "alert" : "status"} className={notice.tone}>
                  {notice.text}
                </p>
              ) : user && short && finalPrompts.length > 0 ? (
                <p className="text-warning">
                  You have {balance.toLocaleString()} credits.{" "}
                  <Link to="/credits" className="underline underline-offset-4">
                    Get more
                  </Link>
                </p>
              ) : (
                <span />
              )}
              <span className="font-mono tabular-nums text-muted-foreground">
                {draft.batch
                  ? `${rawPrompts.length} prompt${rawPrompts.length === 1 ? "" : "s"}`
                  : `${promptLength(finalPrompts[0] ?? draft.text).toLocaleString()} / ${MAX_PROMPT_CHARS.toLocaleString()}`}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-1 px-2 pb-2 sm:px-3">
            <Tip label="Add images · Choose a start frame, end frame or references">
              <button
                type="button"
                aria-label="Add images"
                aria-haspopup="dialog"
                aria-expanded={panel === "attach"}
                onClick={() => toggle("attach")}
                className={ICON_BUTTON}
              >
                <Plus className="size-5" aria-hidden />
                {imageMode !== "text" ? (
                  <span
                    aria-hidden
                    className="absolute right-1 top-1 size-2 rounded-full bg-primary"
                  />
                ) : null}
              </button>
            </Tip>
            <Tip
              label={
                rawPrompts.length
                  ? "Voice · Choose who speaks in the clip"
                  : "Enter a prompt to choose a voice"
              }
            >
              <span className="inline-flex">
                <button
                  type="button"
                  aria-label="Voice"
                  aria-controls="voice-tray"
                  aria-expanded={voiceOpen}
                  disabled={!rawPrompts.length}
                  onClick={() => setVoiceOpen((v) => !v)}
                  className={ICON_BUTTON}
                >
                  <Mic className="size-5" aria-hidden />
                  {topVideo && (draft.voice || voiceText) ? (
                    <span
                      aria-hidden
                      className="absolute right-1 top-1 size-2 rounded-full bg-primary"
                    />
                  ) : null}
                </button>
              </span>
            </Tip>
            <Tip
              label={
                rawPrompts.length
                  ? "Enhance prompt · Preview a more detailed version"
                  : "Enter a prompt to enhance"
              }
            >
              <span className="inline-flex">
                <button
                  type="button"
                  aria-label="Enhance prompt"
                  disabled={!rawPrompts.length}
                  onClick={openEnhance}
                  className={ICON_BUTTON}
                >
                  <Sparkles className="size-5" aria-hidden />
                </button>
              </span>
            </Tip>
            {user ? (
              <Tip
                label={
                  !draft.text.trim()
                    ? "Enter a prompt to save"
                    : draft.batch
                      ? "Save one prompt at a time"
                      : "Save this prompt"
                }
              >
                <span className="inline-flex">
                  <button
                    type="button"
                    aria-label="Save prompt"
                    disabled={!draft.text.trim() || draft.batch}
                    onClick={() => setSaveOpen(true)}
                    className={ICON_BUTTON}
                  >
                    <BookmarkPlus className="size-5" aria-hidden />
                  </button>
                </span>
              </Tip>
            ) : null}

            <Tip label="Model, shape, clip details and outputs">
              <button
                type="button"
                aria-haspopup="dialog"
                aria-expanded={panel === "settings"}
                aria-label={`Model and settings: ${summary}. ${kindReady ? "Ready" : "Not ready yet"}`}
                onClick={() => toggle("settings")}
                className="focus-ring ml-auto inline-flex h-10 min-w-0 items-center gap-2 rounded-full border border-border bg-secondary pl-3 pr-2.5 text-xs transition-colors hover:border-muted-foreground/40 aria-expanded:border-primary"
              >
                <span
                  aria-hidden
                  className={`size-1.5 shrink-0 rounded-full ${kindReady ? "bg-success" : "bg-warning"}`}
                />
                <span data-testid="settings-summary" className="min-w-0 truncate">
                  {summary}
                </span>
                <SlidersHorizontal className="size-4 shrink-0 text-muted-foreground" aria-hidden />
              </button>
            </Tip>
            {user ? (
              <Tip
                label={
                  kindReady
                    ? "Generate: you confirm the cost first"
                    : `${modelLabel} isn't ready yet`
                }
              >
                <span className="shrink-0">
                  <Button
                    size="icon"
                    aria-label="Generate"
                    className="size-10 rounded-full"
                    disabled={
                      !kindReady ||
                      finalPrompts.length === 0 ||
                      !!blocker ||
                      short ||
                      !account.data ||
                      account.isError
                    }
                    onClick={() => setConfirmation(quoteKey)}
                  >
                    <ArrowUp className="size-5" />
                  </Button>
                </span>
              </Tip>
            ) : (
              <Tip label="Sign in to generate">
                <Button
                  asChild
                  size="icon"
                  className="size-10 shrink-0 rounded-full"
                  variant={authReady ? "default" : "secondary"}
                >
                  <Link
                    to="/auth"
                    aria-label="Sign in to generate"
                    onClick={() => saveGuestDraft(draft, model?.model_key ?? draft.modelKey)}
                  >
                    <ArrowUp className="size-5" />
                  </Link>
                </Button>
              </Tip>
            )}
          </div>
        </section>
      </div>

      <ResponsivePanel
        open={panel === "settings"}
        onOpenChange={(open) => setPanel(open ? "settings" : null)}
        title="Model and settings"
        description="Only options the selected model really accepts."
        anchorRef={dockRef}
        align="end"
      >
        <SettingsPanel
          seconds={seconds}
          sources={sources.data ?? []}
          sourceId={source?.id ?? ""}
          onSource={setSourceId}
          sourceNote={
            !user
              ? "Sign in to choose a source clip."
              : sources.isPending
                ? "Loading clips…"
                : sources.isError
                  ? "Unable to load clips."
                  : "Choose one of your recent compatible clips."
          }
          draft={draft}
          onChange={onChange}
          models={models}
          model={model}
          cap={cap}
          ready={ready}
          jobs={jobs}
          unit={unit}
          maxJobs={maxJobs}
          presets={settingsPresets}
          presetScope={scopeName}
          onSavePreset={(name) =>
            storeSettings(
              upsertPreset(settingsPresets, {
                name,
                seconds,
                size,
                kind: draft.kind,
                modelKey: model?.model_key ?? null,
                ratio: draft.ratio,
                videoRatio: draft.videoRatio,
                composition: draft.composition,
                outputs: draft.outputs,
                mode: draft.mode,
                guidance: draft.guidance,
                voice: draft.voice,
                voiceDescription: draft.voiceDescription,
                imageMode: draft.imageMode,
              }),
            )
          }
          onApplyPreset={(preset) => {
            const d = draftRef.current;
            // Checked like a stored draft, so an old preset can't bring in a value the app no longer offers.
            const clean = sanitizeDraft({
              ...d,
              ...preset,
              modelKey: models.some((m) => m.model_key === preset.modelKey)
                ? preset.modelKey
                : null,
            });
            onChange({
              ...clean,
              text: d.text,
              batch: d.batch,
              imageIds: d.imageIds,
              inputOwner: d.inputOwner,
              keepVoice: d.keepVoice,
            });
            toast(`Settings “${preset.name}” applied`);
          }}
          onRemovePreset={(name) => storeSettings(settingsPresets.filter((p) => p.name !== name))}
        />
      </ResponsivePanel>

      <ResponsivePanel
        open={panel === "direction"}
        onOpenChange={(open) => setPanel(open ? "direction" : null)}
        title="Direction"
        description="Prompt guidance, added to your words as text."
        anchorRef={dockRef}
        align="center"
      >
        <DirectionPanel
          draft={draft}
          onChange={onChange}
          preview={finalPrompts[0] ?? ""}
          promptCount={finalPrompts.length}
        />
      </ResponsivePanel>

      <ResponsivePanel
        open={panel === "attach"}
        onOpenChange={(open) => setPanel(open ? "attach" : null)}
        title="Images"
        description="Guide a clip with your own images."
        anchorRef={dockRef}
        align="start"
      >
        <AttachPanel
          supported={cap.imageModes.length > 1}
          modes={cap.imageModes}
          referenceLimit={cap.referenceLimit ?? 5}
          switchLabel={topModel ? topModel.label : null}
          onSwitch={useTopModel}
          mode={imageMode}
          onMode={setImageMode}
          slots={slots}
          busy={addImages.isPending}
          signedIn={!!user}
          onPick={(files, replaceIndex) => addImages.mutate({ files, replaceIndex })}
          onRemove={(index) => {
            const gone = slots[index];
            if (!gone) return;
            discard([gone.key]);
            setSlots(slots.filter((_, i) => i !== index));
          }}
          onSwap={() => setSlots([...slots].reverse())}
        />
      </ResponsivePanel>

      <Dialog open={enhance !== null} onOpenChange={(open) => !open && setEnhance(null)}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Enhance preview</DialogTitle>
            <DialogDescription>
              Built on this device from your direction picks plus a short quality line; nothing is
              sent anywhere. Your own words stay first and unchanged. Edit it freely before
              applying.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor="enhance-text">
              {draft.batch ? "Enhanced prompts (one per line)" : "Enhanced prompt"}
            </Label>
            <Textarea
              id="enhance-text"
              dir="auto"
              rows={7}
              value={enhance?.text ?? ""}
              onChange={(e) => setEnhance((s) => (s ? { ...s, text: e.target.value } : s))}
              className="bg-background text-sm leading-relaxed"
            />
          </div>
          <DialogFooter className="gap-2">
            <Button
              variant="ghost"
              disabled={enhance?.text === enhance?.suggestion}
              onClick={() => setEnhance((s) => (s ? { ...s, text: s.suggestion } : s))}
            >
              Reset
            </Button>
            <Button variant="secondary" onClick={() => setEnhance(null)}>
              Cancel
            </Button>
            <Button disabled={!enhance?.text.trim()} onClick={applyEnhance}>
              Apply
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog
        open={confirmOpen}
        onOpenChange={(open) =>
          !submitMutation.isPending && setConfirmation(open ? quoteKey : null)
        }
      >
        <AlertDialogContent className="max-h-[90dvh] overflow-y-auto">
          <AlertDialogHeader>
            <AlertDialogTitle>
              {total === 0 ? "Confirm free generation" : "Confirm " + creditLabel(total)}
            </AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-3 text-left">
                <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-sm">
                  <dt className="text-muted-foreground">Model</dt>
                  <dd className="truncate text-foreground">{model?.label}</dd>
                  {clipLine ? (
                    <>
                      <dt className="text-muted-foreground">Clip</dt>
                      <dd className="text-xs text-foreground">{clipLine}</dd>
                    </>
                  ) : null}
                  <dt className="text-muted-foreground">Jobs</dt>
                  <dd className="text-foreground">
                    {finalPrompts.length} prompt{finalPrompts.length === 1 ? "" : "s"} ×{" "}
                    {draft.outputs} output{draft.outputs === 1 ? "" : "s"} = {jobs}
                  </dd>
                  <dt className="text-muted-foreground">Cost</dt>
                  <dd className="text-foreground">{costLine}</dd>
                  <dt className="text-muted-foreground">Balance after</dt>
                  <dd className="font-mono tabular-nums text-foreground">
                    {balance !== undefined ? (balance - total).toLocaleString() : "…"}
                  </dd>
                </dl>
                <div>
                  <p className="mb-1 text-xs text-muted-foreground">
                    {finalPrompts.length > 1
                      ? `Prompt 1 of ${finalPrompts.length}, as sent`
                      : "Prompt as sent"}
                  </p>
                  <p
                    dir="auto"
                    className="max-h-32 overflow-y-auto whitespace-pre-wrap break-words rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
                  >
                    {finalPrompts[0]}
                  </p>
                </div>
                {changed && (
                  <p role="alert" className="text-warning">
                    Your quote changed. Close this dialog and review the new cost.
                  </p>
                )}
                <p>
                  {starterEnabled ? "Free outputs are used first. " : ""}If a job fails or you
                  cancel before it starts, the reservation is returned.
                </p>
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={submitMutation.isPending}>Not yet</AlertDialogCancel>
            <Button
              onClick={() => submitMutation.mutate()}
              disabled={submitMutation.isPending || short || account.isError || changed}
            >
              {submitMutation.isPending
                ? "Submitting…"
                : total === 0
                  ? "Generate for free"
                  : `Submit for ${creditLabel(total)}`}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <Dialog open={saveOpen} onOpenChange={setSaveOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Save this prompt</DialogTitle>
          </DialogHeader>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (title.trim()) saveMutation.mutate();
            }}
            className="space-y-4"
          >
            <div className="space-y-1.5">
              <Label htmlFor="prompt-title">Name</Label>
              <Input
                id="prompt-title"
                value={title}
                maxLength={80}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g. Rainy street, night"
                autoFocus
              />
            </div>
            <DialogFooter>
              <Button type="submit" disabled={!title.trim() || saveMutation.isPending}>
                {saveMutation.isPending ? "Saving…" : "Save"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </TooltipProvider>
  );
}
