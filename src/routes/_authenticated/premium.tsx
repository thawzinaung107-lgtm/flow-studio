import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, createFileRoute } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import {
  ArrowUpRight,
  CheckCircle2,
  LoaderCircle,
  Sparkles,
  Wallet,
  Settings2,
  ChevronDown,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { PremiumLibrary } from "@/components/premium-library";
import { PremiumSheet } from "@/components/premium-sheet";
import { PremiumTools } from "@/components/premium-tools";
import { useIsMobile } from "@/hooks/use-mobile";
import { finalPrompt, directionFor, type Direction } from "@/lib/premium-composer";
import { PremiumIcon } from "@/components/generation-icons";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/hooks/use-auth";
import { accountQuery } from "@/lib/queries";
import { removeVideoInputFn, uploadVideoInputFn } from "@/lib/studio.functions";
import {
  premiumAnimateFn,
  premiumCatalogFn,
  premiumMotionFn,
  premiumQuoteFn,
  premiumHistoryFn,
  premiumSubmitFn,
} from "@/lib/premium.functions";
import {
  MODELS,
  premiumCost,
  validPremium,
  type PremiumModel,
  type PremiumRequest,
} from "@/lib/premium-models";
import { MAX_PROMPT_CHARS, submitErrorMessage } from "@/lib/catalog";
import { INPUT_ACCEPT, MAX_INPUT_BYTES, UUID_RE } from "@/lib/video-inputs";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogCancel,
  AlertDialogAction,
} from "@/components/ui/alert-dialog";
import { RouteError } from "@/components/states";
import { StatusPill } from "@/components/states";
import { LoadingProgress } from "@/components/loading-progress";
import { useProgressTick } from "@/hooks/use-progress-tick";
import { estimateJobProgress } from "@/lib/progress";
import { JOB_STATUS_LABEL } from "@/lib/catalog";
import {
  ModelPicker,
  PrivateInputs,
  Setting,
  ModeName,
  type Reference,
} from "@/components/premium-controls";

export const Route = createFileRoute("/_authenticated/premium")({
  validateSearch: (search: Record<string, unknown>): { animate?: string } =>
    typeof search["animate"] === "string" && UUID_RE.test(search["animate"].toLowerCase())
      ? { animate: search["animate"].toLowerCase() }
      : {},
  component: PremiumPage,
  errorComponent: RouteError,
});

function defaults(model: PremiumModel) {
  return {
    model,
    mode: model.modes[0]!,
    duration: model.durations.includes(5) ? 5 : model.durations[0]!,
    resolution: model.resolutions.includes("720p") ? "720p" : model.resolutions[0]!,
    ratio: model.ratios[0]!,
  };
}

function PremiumPage() {
  const animate = Route.useSearch?.().animate;
  const { user } = useAuth();
  return <PremiumStudio key={`${user?.id}:${animate}`} animate={animate} owner={user?.id} />;
}

function PremiumStudio({
  animate,
  owner,
}: {
  animate: string | undefined;
  owner: string | undefined;
}) {
  const qc = useQueryClient();
  const catalogFn = useServerFn(premiumCatalogFn);
  const submitFn = useServerFn(premiumSubmitFn);
  const uploadFn = useServerFn(uploadVideoInputFn);
  const removeFn = useServerFn(removeVideoInputFn);
  const catalog = useQuery({
    queryKey: ["premium-catalog"],
    queryFn: () => catalogFn(),
    staleTime: 30_000,
  });
  const account = useQuery({ ...accountQuery, enabled: !!owner });
  const [settings, setSettings] = useState(() => {
    const initial = defaults(MODELS.find((m) => m.key === (animate ? "lite" : "seedance"))!);
    return animate ? { ...initial, mode: "i2v" } : initial;
  });
  const { model, mode, duration, resolution, ratio } = settings;
  const mobile = useIsMobile();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const showControls = mobile ? settingsOpen : !collapsed;
  const [library, setLibrary] = useState<{ frame: number | undefined } | null>(null);
  const [direction, setDirection] = useState<Direction>({});
  const [historyOpen, setHistoryOpen] = useState(false);
  const history = useQuery({
    queryKey: ["premium-history", owner],
    enabled: historyOpen && !!owner,
    queryFn: () => premiumHistoryFn(),
  });
  const hasActiveHistory = !!history.data?.some((row) =>
    ["queued", "dispatching", "running", "needs_review"].includes(row.status),
  );
  const historyNowMs = useProgressTick(hasActiveHistory);
  const [prompt, setPrompt] = useState("");
  const preview = finalPrompt(prompt, direction, model.kind);
  const tooLong = preview.length > MAX_PROMPT_CHARS;
  const [uploads, setUploads] = useState<Reference[]>([]);
  const [motion, setMotion] = useState<{ id: string; name: string }>();
  const [attachSource, setAttachSource] = useState(!!animate);
  const source = useQuery({
    queryKey: ["premium-animate", owner, animate],
    enabled: !!owner && attachSource && !!animate,
    queryFn: () => premiumAnimateFn({ data: { jobId: animate! } }),
    retry: false,
    staleTime: Infinity,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const images: Reference[] =
    attachSource && source.data ? [{ ...source.data, name: "Library image" }] : uploads;
  const [error, setError] = useState("");
  const [queued, setQueued] = useState("");
  const [confirmation, setConfirmation] = useState<{
    request: PremiumRequest;
    total: number;
  } | null>(null);
  const pending = useRef<{ signature: string; key: string } | null>(null);
  const urls = useRef(new Set<string>());
  useEffect(() => {
    const current = urls.current;
    return () => {
      current.forEach((url) => URL.revokeObjectURL(url));
      current.clear();
    };
  }, []);

  const limit =
    mode === "startend"
      ? 2
      : ["i2i", "r2v"].includes(mode)
        ? model.maxRefs
        : ["motion", "i2v"].includes(mode)
          ? 1
          : 0;
  function discard(item: Reference) {
    if (urls.current.delete(item.url)) URL.revokeObjectURL(item.url);
    void removeFn({ data: { id: item.id } }).catch(() => {});
  }
  function clearInputs(submitted = false) {
    if (!submitted) images.forEach(discard);
    else {
      urls.current.forEach((url) => URL.revokeObjectURL(url));
      urls.current.clear();
    }
    setAttachSource(false);
    setUploads([]);
    setMotion(undefined);
    setError("");
  }
  function changeModel(next: PremiumModel) {
    if (next.key === model.key) return;
    clearInputs();
    setSettings(defaults(next));
    setDirection(directionFor(direction, next.kind));
  }
  function add(item: Reference, frame?: number) {
    setUploads((prev) => {
      if (mode !== "startend") return [...prev, item];
      const slot = frame ?? (prev.some((i) => i.frame === 0) ? 1 : 0);
      return [...prev, { ...item, frame: slot }].sort((a, b) => a.frame! - b.frame!);
    });
  }
  function move(from: number, to: number) {
    if (from === to || from < 0 || to < 0 || from >= uploads.length || to >= uploads.length) return;
    setUploads((prev) => {
      const next = [...prev];
      next.splice(to, 0, next.splice(from, 1)[0]!);
      return mode === "startend" ? next.map((item, frame) => ({ ...item, frame })) : next;
    });
  }
  const copy = useMutation({
    mutationFn: async ({ ids, frame }: { ids: string[]; frame: number | undefined }) => {
      if (
        !limit ||
        ids.length > limit - images.length ||
        new Set(ids).size !== ids.length ||
        ids.some((id) => images.some((i) => i.jobId === id))
      )
        throw new Error("Invalid selection");
      for (const jobId of ids) {
        const item = await premiumAnimateFn({ data: { jobId } });
        add({ ...item, jobId, name: "Library image" }, frame);
      }
    },
    onMutate: () => {
      setError("");
      setAttachSource(false);
    },
    onError: () => setError("Could not add a Library image. Check the selection and try again."),
    retry: false,
  });
  const upload = useMutation({
    mutationFn: async ({
      files,
      isMotion,
      frame,
    }: {
      files: File[];
      isMotion: boolean;
      frame: number | undefined;
    }) => {
      if (
        !isMotion &&
        (files.length > limit - images.length || (frame !== undefined && files.length !== 1))
      )
        throw new Error(`Choose up to ${limit - images.length} more images.`);
      for (const file of files) {
        if (
          isMotion
            ? file.type !== "video/mp4" || file.size > 20 * 1024 * 1024
            : !INPUT_ACCEPT.split(",").includes(file.type) || file.size > MAX_INPUT_BYTES
        )
          throw new Error(
            isMotion
              ? "Choose an MP4 video up to 20 MB."
              : "Choose a JPG, PNG or WebP image up to 8 MB.",
          );
        const data = new FormData();
        data.append("file", file);
        if (isMotion) {
          const { id } = await premiumMotionFn({ data }).catch(() => {
            throw new Error("Could not upload the motion video. Check the MP4 and try again.");
          });
          setMotion({ id, name: file.name });
        } else {
          const result = await uploadFn({ data }).catch(() => null);
          if (!result?.ok)
            throw new Error("Could not upload the image. Check the file and try again.");
          const url = URL.createObjectURL(file);
          urls.current.add(url);
          add({ id: result.id, url, name: file.name }, frame);
        }
      }
    },
    onMutate: () => setError(""),
    onError: (e) => setError(e.message),
    retry: false,
  });
  const request: PremiumRequest = {
    model: model.key,
    prompt: preview,
    duration,
    resolution,
    ratio,
    mode,
    images: images.map((i) => i.id),
    ...(motion ? { motionId: motion.id } : {}),
  };
  const cost = catalog.data && !catalog.isError ? premiumCost(request, catalog.data.prices) : null;
  const balance = account.isError ? undefined : account.data?.balance;
  function refresh() {
    void catalog.refetch();
    void account.refetch();
  }
  function reject(code: string) {
    setError(submitErrorMessage(code));
    refresh();
  }
  const quote = useMutation({
    mutationFn: (input: PremiumRequest) => premiumQuoteFn({ data: input }),
    retry: false,
    onMutate: () => {
      setError("");
      setQueued("");
    },
    onSuccess: (result, input) => {
      if (!result.ok) return reject(result.code);
      if (result.total !== cost) return reject("quote_changed");
      setConfirmation({ request: input, total: result.total });
    },
    onError: () => setError("Could not verify the price. Try again before submitting."),
  });
  const submit = useMutation({
    mutationFn: (data: PremiumRequest & { expectedTotal: number; batchKey: string }) =>
      submitFn({ data }),
    retry: false,
    onSuccess: (result) => {
      if (!result.ok) return reject(result.code);
      pending.current = null;
      setQueued(`Premium ${model.kind} queued.`);
      setPrompt("");
      clearInputs(true);
      void qc.invalidateQueries({ predicate: (q) => q.queryKey[0] !== "premium-animate" });
    },
    onError: () =>
      setError(
        "Submission unconfirmed. Check Queue first, or retry here without changing settings.",
      ),
  });
  const busy =
    copy.isPending ||
    upload.isPending ||
    quote.isPending ||
    submit.isPending ||
    (attachSource && source.isFetching);
  const unavailable = catalog.data?.available && !catalog.data.available.includes(model.key);
  const canSubmit =
    !!owner &&
    !busy &&
    !catalog.isError &&
    !account.isError &&
    !!catalog.data?.ready &&
    !unavailable &&
    cost !== null &&
    balance !== undefined &&
    balance >= cost &&
    !tooLong &&
    !!request.prompt &&
    validPremium(request);
  const matches =
    confirmation &&
    confirmation.total === cost &&
    JSON.stringify(confirmation.request) === JSON.stringify(request);
  function confirm() {
    if (!confirmation || !matches || !canSubmit) return;
    const data = { ...confirmation.request, expectedTotal: confirmation.total };
    const signature = JSON.stringify(data);
    if (pending.current?.signature !== signature)
      pending.current = { signature, key: crypto.randomUUID() };
    submit.mutate({ ...data, batchKey: pending.current.key });
  }
  const status =
    catalog.isError && account.isError
      ? "Could not load Premium pricing and your wallet balance."
      : catalog.isError
        ? "Could not load Premium pricing."
        : account.isError
          ? "Could not load your wallet balance."
          : catalog.isPending || account.isPending
            ? "Loading prices and wallet…"
            : !catalog.data.ready
              ? "Premium generation is currently unavailable."
              : unavailable
                ? "This model is currently unavailable. Choose another model."
                : cost === null
                  ? "This option is not priced yet. Choose another model or resolution."
                  : tooLong
                    ? "Shorten your prompt or remove direction to stay within 4,000 characters."
                    : !request.prompt
                      ? "Add a prompt to continue."
                      : !validPremium(request)
                        ? mode === "motion"
                          ? "Add one image and one motion video."
                          : mode === "startend"
                            ? "Add both the start and end frames."
                            : "Add a reference image to continue."
                        : "";
  const output = [
    model.kind === "video" ? `${duration}s` : null,
    resolution === "auto" ? null : resolution,
    ratio === "auto" ? null : ratio,
  ]
    .filter(Boolean)
    .join(" · ");
  function changeMode(next: string) {
    if (next === mode) return;
    clearInputs();
    setSettings({ ...settings, mode: next });
  }
  const controls = (
    <div className="min-w-0 space-y-5">
      <ModelPicker
        model={model}
        choose={changeModel}
        available={catalog.data?.available}
        busy={busy}
      />
      <div className="grid grid-cols-2 gap-3 border-t border-white/10 pt-5">
        <Setting label="Creation mode" value={mode} options={model.modes} change={changeMode} />
        {ratio !== "auto" && (
          <Setting
            label="Aspect ratio"
            value={ratio}
            options={model.ratios}
            change={(ratio) => setSettings({ ...settings, ratio })}
          />
        )}
        {model.kind === "video" && (
          <Setting
            label="Duration"
            value={duration}
            options={model.durations}
            change={(value) => setSettings({ ...settings, duration: Number(value) })}
          />
        )}
        {resolution !== "auto" && (
          <Setting
            label="Resolution"
            value={resolution}
            options={model.resolutions}
            change={(resolution) => setSettings({ ...settings, resolution })}
          />
        )}
      </div>
    </div>
  );
  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-6 text-stone-100 sm:px-6 sm:py-10 [--ring:var(--color-amber-200)]">
      <header className="mb-6 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="flex items-center gap-2.5 text-3xl font-semibold tracking-tight">
            <PremiumIcon className="size-6" />
            Premium Studio
          </h1>
          <p className="mt-2 text-sm text-stone-300">
            Create images and videos. Review the exact price before you pay.
          </p>
        </div>
        <div className="flex items-center gap-2 rounded-full border border-amber-200/20 bg-amber-200/5 px-4 py-2 text-sm">
          <Wallet className="size-4 text-amber-200" aria-hidden />
          Wallet balance{" "}
          <strong className="tabular-nums text-amber-200">
            {balance?.toLocaleString() ?? (account.isPending ? "Loading…" : "Unavailable")}
          </strong>
        </div>
      </header>
      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_19rem]">
        <fieldset
          disabled={busy}
          aria-label="Premium settings"
          className="min-w-0 space-y-6 rounded-2xl border border-white/10 bg-stone-900 bg-[radial-gradient(ellipse_at_top_left,rgba(246,193,94,.07),transparent_55%)] p-4 sm:p-6"
        >
          <button
            type="button"
            onClick={() => (mobile ? setSettingsOpen(true) : setCollapsed(!collapsed))}
            aria-expanded={showControls}
            className="focus-ring flex min-h-12 w-full items-center gap-3 rounded-xl border border-white/10 bg-black/25 px-3 py-2 text-left"
          >
            <Settings2 aria-hidden className="size-5 shrink-0 text-amber-200" />
            <span className="min-w-0 flex-1 text-sm">
              <span className="block font-semibold">Settings · {model.label}</span>
              <span className="block text-xs leading-5 text-stone-300">
                <ModeName value={mode} /> {output && " · " + output}
              </span>
            </span>
            {mobile && cost !== null && (
              <span className="text-xs font-semibold tabular-nums text-amber-200">
                {cost} credits
              </span>
            )}
            <ChevronDown aria-hidden className={showControls ? "size-4 rotate-180" : "size-4"} />
          </button>
          {mobile
            ? settingsOpen && (
                <PremiumSheet
                  title="Generation settings"
                  description="Choose a model and its supported options."
                  close={() => setSettingsOpen(false)}
                >
                  {controls}
                  <Button
                    className="sticky bottom-0 h-12 w-full bg-amber-200 text-black hover:bg-amber-100"
                    onClick={() => setSettingsOpen(false)}
                  >
                    Done{cost !== null && ` · ${cost.toLocaleString()} credits`}
                  </Button>
                </PremiumSheet>
              )
            : !collapsed && controls}
          {!showControls && model.modes.length > 1 && (
            <div role="group" aria-label="Quick creation mode" className="flex flex-wrap gap-2">
              {model.modes.map((option) => (
                <button
                  key={option}
                  type="button"
                  aria-pressed={option === mode}
                  onClick={() => changeMode(option)}
                  className="focus-ring min-h-10 rounded-full border border-white/15 px-3 text-xs text-stone-300 aria-pressed:border-amber-200 aria-pressed:bg-amber-200/10 aria-pressed:text-amber-100"
                >
                  <ModeName value={option} />
                </button>
              ))}
            </div>
          )}
          {attachSource && source.isFetching ? (
            <p role="status">Preparing your Library image…</p>
          ) : (
            <>
              {attachSource && source.isError && (
                <p role="alert" className="text-sm text-amber-200">
                  Could not load this Library image. Upload an image instead or{" "}
                  <button className="focus-ring underline" onClick={() => void source.refetch()}>
                    retry
                  </button>
                  .
                </p>
              )}
              {limit > 0 && (
                <PrivateInputs
                  images={images}
                  limit={limit}
                  mode={mode}
                  motionName={motion?.name}
                  busy={busy}
                  library={(frame) => setLibrary({ frame })}
                  move={move}
                  upload={(files, isMotion, frame) => {
                    if (!isMotion && images.length >= limit) {
                      setError("Remove a reference before adding another image.");
                      return;
                    }
                    setAttachSource(false);
                    upload.mutate({ files, isMotion, frame });
                  }}
                  remove={(item) => {
                    if (attachSource) setAttachSource(false);
                    discard(item);
                    setUploads((prev) => prev.filter((i) => i.id !== item.id));
                    setError("");
                  }}
                  removeMotion={() => setMotion(undefined)}
                />
              )}
            </>
          )}
          {library && owner && (
            <PremiumLibrary
              owner={owner}
              remaining={library.frame === undefined ? limit - images.length : 1}
              exclude={images.flatMap((i) => (i.jobId ? [i.jobId] : []))}
              close={() => setLibrary(null)}
              choose={(ids) => {
                setLibrary(null);
                copy.mutate({ ids, frame: library.frame });
              }}
            />
          )}
          {copy.isPending && (
            <p role="status" className="text-sm text-amber-200">
              Adding Library images…
            </p>
          )}
          {upload.isPending && (
            <p role="status" className="text-sm text-amber-200">
              Uploading privately…
            </p>
          )}
          <div>
            <div className="mb-2 flex items-center justify-between">
              <label htmlFor="premium-prompt" className="text-sm font-medium">
                Your prompt
              </label>
              <span className="text-xs tabular-nums text-stone-400">
                {preview.length}/{MAX_PROMPT_CHARS}
              </span>
            </div>
            <Textarea
              id="premium-prompt"
              dir="auto"
              aria-invalid={tooLong}
              className="min-h-32 resize-y rounded-xl bg-black/25 p-3"
              placeholder={
                model.kind === "video"
                  ? "Describe the scene, camera movement and lighting…"
                  : "Describe your subject, composition and style…"
              }
              maxLength={MAX_PROMPT_CHARS}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
            />
            {owner && (
              <PremiumTools
                owner={owner}
                settings={settings}
                available={catalog.data?.available}
                prompt={prompt}
                preview={preview}
                direction={direction}
                setDirection={setDirection}
                hasMedia={!!images.length || !!motion}
                replace={(text, dir) => {
                  setPrompt(text);
                  setDirection(dir);
                  setQueued("");
                  setError("");
                }}
                apply={(next, dir) => {
                  if (next.model.key !== model.key || next.mode !== mode) clearInputs();
                  setSettings(next);
                  setDirection(dir);
                  setQueued("");
                  setError("");
                }}
              />
            )}
            <button
              type="button"
              aria-expanded={historyOpen}
              className="focus-ring min-h-11 text-sm text-amber-200"
              onClick={() => setHistoryOpen(!historyOpen)}
            >
              {historyOpen ? "Hide history" : "Reuse a recent prompt"}
            </button>
            {historyOpen &&
              (history.isError ? (
                <p role="alert">Unable to load recent prompts.</p>
              ) : history.isPending ? (
                <p role="status">Loading prompts…</p>
              ) : !history.data.length ? (
                <p>No Premium prompts yet.</p>
              ) : (
                <ul className="max-h-56 overflow-y-auto divide-y divide-white/10">
                  {history.data.map((row) => (
                    <li key={row.id}>
                      <button
                        type="button"
                        className="focus-ring block min-h-11 w-full py-2 text-left text-sm"
                        onClick={() => {
                          setPrompt(row.prompt);
                          setDirection({});
                          setHistoryOpen(false);
                          setQueued("");
                        }}
                      >
                        <span className="flex items-center gap-2 text-amber-200">
                          <span className="min-w-0 flex-1 truncate">{row.label}</span>
                          {["queued", "dispatching", "running", "needs_review"].includes(
                            row.status,
                          ) ? (
                            <StatusPill
                              status={row.status}
                              label={`Loading · ${estimateJobProgress({
                                status: row.status,
                                kind: row.kind === "video" ? "video" : "image",
                                createdAt: row.created_at,
                                updatedAt: row.updated_at,
                                nowMs: historyNowMs,
                              })}%`}
                            />
                          ) : (
                            <span className="shrink-0 text-xs text-stone-300">
                              {JOB_STATUS_LABEL[row.status] ?? "Loading"}
                            </span>
                          )}
                        </span>
                        <span className="line-clamp-2 break-words">{row.prompt}</span>
                        {["queued", "dispatching", "running", "needs_review"].includes(
                          row.status,
                        ) ? (
                          <LoadingProgress
                            value={estimateJobProgress({
                              status: row.status,
                              kind: row.kind === "video" ? "video" : "image",
                              createdAt: row.created_at,
                              updatedAt: row.updated_at,
                              nowMs: historyNowMs,
                            })}
                            size="sm"
                            className="mt-1"
                          />
                        ) : null}
                      </button>
                    </li>
                  ))}
                </ul>
              ))}
          </div>
        </fieldset>
        <aside className="min-w-0 space-y-4 rounded-2xl border border-amber-200/20 bg-gradient-to-b from-[#27231b] to-stone-900 p-5 text-sm lg:sticky lg:top-20">
          <h2 className="text-lg font-semibold">Generation summary</h2>
          <dl className="space-y-3">
            {[
              ["Model", model.label],
              ["Mode", <ModeName key="mode" value={mode} />],
              ["Output", output],
            ].map(([label, value]) => (
              <div className="flex justify-between gap-4" key={String(label)}>
                <dt className="text-stone-300">{label}</dt>
                <dd className="text-right">{value}</dd>
              </div>
            ))}
            <div className="flex items-center justify-between border-t border-white/10 pt-4">
              <dt>Wallet cost</dt>
              <dd aria-live="polite" className="text-lg font-semibold tabular-nums text-amber-200">
                {cost !== null
                  ? `${cost.toLocaleString()} credits`
                  : catalog.isPending
                    ? "Loading…"
                    : catalog.isError || !catalog.data?.ready || unavailable
                      ? "Unavailable"
                      : "Not priced"}
              </dd>
            </div>
          </dl>
          {status && (
            <p role="status" className="text-stone-300">
              {status}
            </p>
          )}
          {catalog.isError && (
            <Button
              variant="outline"
              disabled={catalog.isFetching}
              onClick={() => void catalog.refetch()}
            >
              Retry pricing
            </Button>
          )}
          {account.isError && (
            <Button
              variant="outline"
              disabled={account.isFetching}
              onClick={() => void account.refetch()}
            >
              Retry wallet
            </Button>
          )}
          {cost !== null && balance !== undefined && balance < cost && (
            <Link to="/credits" className="focus-ring block text-amber-200 underline">
              Insufficient credits · Get credits
            </Link>
          )}
          {error && (
            <p role="alert" className="text-rose-200">
              {error}
            </p>
          )}
          {queued && (
            <p role="status" className="flex gap-2 text-emerald-200">
              <CheckCircle2 aria-hidden className="size-5" />
              {queued}
            </p>
          )}
          <Button
            className="h-12 w-full rounded-xl bg-amber-200 font-semibold text-stone-950 hover:bg-amber-100"
            disabled={!canSubmit}
            onClick={() => quote.mutate(request)}
          >
            {busy ? (
              <>
                <LoaderCircle aria-hidden className="motion-safe:animate-spin" />
                {quote.isPending
                  ? "Checking price…"
                  : submit.isPending
                    ? "Submitting…"
                    : upload.isPending
                      ? "Uploading…"
                      : "Preparing…"}
              </>
            ) : (
              <>
                <Sparkles aria-hidden />
                Generate {model.kind}
              </>
            )}
          </Button>
          <p className="text-center text-xs text-stone-300">
            Wallet credits only · No free generations
          </p>
          <div className="flex justify-between border-t border-white/10 pt-2 text-amber-200">
            <Link className="focus-ring flex items-center gap-1 py-3 hover:underline" to="/queue">
              Queue <ArrowUpRight aria-hidden className="size-4" />
            </Link>
            <Link className="focus-ring flex items-center gap-1 py-3 hover:underline" to="/library">
              Library <ArrowUpRight aria-hidden className="size-4" />
            </Link>
          </div>
        </aside>
      </div>
      <AlertDialog
        open={!!confirmation}
        onOpenChange={(open) => {
          if (!open) setConfirmation(null);
        }}
      >
        <AlertDialogContent className="max-h-[90dvh] overflow-y-auto border-amber-200/25 bg-stone-900">
          <AlertDialogHeader>
            <AlertDialogTitle>Confirm Premium {model.kind}</AlertDialogTitle>
            <AlertDialogDescription className="text-stone-300">
              {matches && canSubmit
                ? `Reserve ${confirmation.total} credits for one ${model.label} ${model.kind} (${output})? Your prompt and attached media will be sent securely.`
                : "Price or availability changed. Close and review your settings."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {confirmation && (
            <div className="space-y-1 rounded-lg bg-black/25 p-3 text-sm">
              <p className="font-medium text-amber-200">Final prompt</p>
              <p dir="auto" className="max-h-[22dvh] overflow-auto whitespace-pre-wrap break-words">
                {confirmation.request.prompt}
              </p>
            </div>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-amber-200 text-stone-950 hover:bg-amber-100"
              disabled={!matches || !canSubmit}
              onClick={confirm}
            >
              Confirm {confirmation?.total} credits
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
