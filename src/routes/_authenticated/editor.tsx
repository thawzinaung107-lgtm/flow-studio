import { createFileRoute } from "@tanstack/react-router";
import {
  AudioLines,
  Check,
  Clapperboard,
  Download,
  FileAudio,
  ImagePlus,
  ListVideo,
  MonitorPlay,
  Palette,
  Sparkles,
  Trash2,
  Upload,
  Wand2,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { PageHeader, RouteError } from "@/components/states";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  EDITOR_RATIOS,
  EDITOR_STYLES,
  editorStyleLabel,
  MAX_AUDIO_BYTES,
  MAX_AUDIO_SECONDS,
  type EditorRatioId,
  type EditorStyleId,
} from "@/lib/editor";
import {
  analyzeEditorProjectFn,
  confirmEditorUploadsFn,
  createEditorProjectFn,
  getEditorProjectFn,
  listEditorProjectsFn,
  saveEditorStoryboardFn,
} from "@/lib/editor.functions";
import type { Storyboard } from "@/lib/editor-storyboard";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_authenticated/editor")({
  head: () => ({
    meta: [
      { title: "Audio Video Editor · Scene Flow" },
      {
        name: "description",
        content:
          "Turn a voice-over into a finished video: AI analysis, storyboard, generated scenes, motion graphics and subtitles.",
      },
      { name: "robots", content: "noindex" },
    ],
  }),
  errorComponent: RouteError,
  component: Editor,
});

function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatDuration(seconds: number | null) {
  if (seconds === null || !Number.isFinite(seconds)) return "…";
  const m = Math.floor(seconds / 60);
  const s = Math.round(seconds % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

function Editor() {
  const [audio, setAudio] = useState<{ file: File; url: string; duration: number | null } | null>(
    null,
  );
  const [style, setStyle] = useState<EditorStyleId>("professional-motion");
  const [customStyle, setCustomStyle] = useState("");
  const [ratio, setRatio] = useState<EditorRatioId>("9:16");
  const [logo, setLogo] = useState<{ file: File; url: string } | null>(null);
  const [references, setReferences] = useState<{ file: File; url: string }[]>([]);
  const [brandColor, setBrandColor] = useState("#7c3aed");
  const [saving, setSaving] = useState(false);
  const [openProjectId, setOpenProjectId] = useState<string | null>(null);
  const [boardDraft, setBoardDraft] = useState<Storyboard | null>(null);
  const queryClient = useQueryClient();
  const projects = useQuery({
    queryKey: ["editor-projects"],
    queryFn: () => listEditorProjectsFn(),
    refetchInterval: (query) =>
      query.state.data?.projects.some((p) => p.status === "queued" || p.status === "analyzing")
        ? 5000
        : false,
  });
  const detail = useQuery({
    queryKey: ["editor-project", openProjectId],
    queryFn: () => getEditorProjectFn({ data: { projectId: openProjectId as string } }),
    enabled: openProjectId !== null,
    refetchInterval: (query) =>
      query.state.data?.status === "queued" || query.state.data?.status === "analyzing"
        ? 5000
        : false,
  });

  useEffect(() => {
    if (detail.data?.storyboard) setBoardDraft(detail.data.storyboard);
  }, [detail.data?.storyboard]);

  async function analyze(projectId: string) {
    setOpenProjectId(projectId);
    try {
      const result = await analyzeEditorProjectFn({ data: { projectId } });
      if (!result.ok) throw new Error(result.code);
      toast.success(
        result.status === "queued"
          ? "Queued — analysis starts when a worker slot frees up."
          : "Analysis started. Transcribing your voice-over…",
      );
      await queryClient.invalidateQueries({ queryKey: ["editor-projects"] });
      await queryClient.invalidateQueries({ queryKey: ["editor-project", projectId] });
    } catch {
      toast.error("Analysis could not start. Please try again.");
    }
  }

  async function saveBoard() {
    if (!openProjectId || !boardDraft) return;
    try {
      await saveEditorStoryboardFn({ data: { projectId: openProjectId, storyboard: boardDraft } });
      toast.success("Storyboard saved.");
      await queryClient.invalidateQueries({ queryKey: ["editor-project", openProjectId] });
    } catch {
      toast.error("The storyboard could not be saved.");
    }
  }
  const audioInput = useRef<HTMLInputElement>(null);
  const logoInput = useRef<HTMLInputElement>(null);
  const refsInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    return () => {
      if (audio) URL.revokeObjectURL(audio.url);
      if (logo) URL.revokeObjectURL(logo.url);
      references.forEach((r) => URL.revokeObjectURL(r.url));
    };
    // Revoke only on unmount; replacements revoke below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const steps = useMemo(
    () =>
      [
        { icon: FileAudio, label: "Upload voice-over", state: audio ? "done" : "current" },
        { icon: Clapperboard, label: "Choose editing style", state: audio ? "done" : "next" },
        {
          icon: Palette,
          label: "Brand kit & references",
          state: logo || references.length ? "done" : "next",
        },
        { icon: AudioLines, label: "AI audio analysis", state: "soon" },
        { icon: ListVideo, label: "Storyboard & timeline", state: "soon" },
        { icon: Sparkles, label: "Generate scenes", state: "soon" },
        { icon: Wand2, label: "Motion graphics & subtitles", state: "soon" },
        { icon: MonitorPlay, label: "Render & quality check", state: "soon" },
        { icon: Download, label: "Download MP4", state: "soon" },
      ] as const,
    [audio, logo, references.length],
  );

  function pickAudio(file: File | undefined) {
    if (!file) return;
    if (file.size > MAX_AUDIO_BYTES) {
      toast.error("Audio is over 100 MB. Please use a smaller file.");
      return;
    }
    if (audio) URL.revokeObjectURL(audio.url);
    const url = URL.createObjectURL(file);
    const probe = new Audio();
    probe.preload = "metadata";
    probe.onloadedmetadata = () => {
      const duration = probe.duration;
      setAudio((current) => (current?.url === url ? { ...current, duration } : current));
      if (duration > MAX_AUDIO_SECONDS)
        toast.error("Audio is longer than 20 minutes. It will need splitting before analysis.");
    };
    probe.src = url;
    setAudio({ file, url, duration: null });
  }

  function pickLogo(file: File | undefined) {
    if (!file) return;
    if (logo) URL.revokeObjectURL(logo.url);
    setLogo({ file, url: URL.createObjectURL(file) });
  }

  function pickReferences(files: FileList | null) {
    if (!files?.length) return;
    const next = Array.from(files)
      .slice(0, 8)
      .map((file) => ({ file, url: URL.createObjectURL(file) }));
    setReferences((current) => [...current, ...next].slice(0, 8));
  }

  async function saveProject() {
    if (!audio || saving) return;
    setSaving(true);
    try {
      const created = await createEditorProjectFn({
        data: {
          style,
          customStyle: style === "custom" ? customStyle : undefined,
          aspectRatio: ratio,
          brandColor,
          audio: {
            name: audio.file.name,
            mime: audio.file.type,
            bytes: audio.file.size,
            seconds: audio.duration ?? undefined,
          },
          logo: logo
            ? { name: logo.file.name, mime: logo.file.type, bytes: logo.file.size }
            : undefined,
          references: references.map((r) => ({
            name: r.file.name,
            mime: r.file.type,
            bytes: r.file.size,
          })),
        },
      });
      if (!created.ok) throw new Error(created.code);
      const files = {
        audio: [audio.file],
        logo: logo ? [logo.file] : [],
        reference: references.map((r) => r.file),
      };
      for (const upload of created.uploads) {
        const file = files[upload.kind][upload.index];
        if (!file) throw new Error("upload_incomplete");
        const res = await fetch(upload.url, { method: "PUT", body: file });
        if (!res.ok) throw new Error("upload_failed");
      }
      const confirmed = await confirmEditorUploadsFn({ data: { projectId: created.projectId } });
      if (!confirmed.ok) throw new Error(confirmed.code);
      toast.success("Project saved. Your voice-over is uploaded.");
      setOpenProjectId(created.projectId);
      await queryClient.invalidateQueries({ queryKey: ["editor-projects"] });
      document
        .getElementById("editor-projects")
        ?.scrollIntoView({ behavior: "smooth", block: "start" });
    } catch (error) {
      const code = error instanceof Error ? error.message : "";
      toast.error(
        code === "unsupported_type"
          ? "That file type is not supported."
          : code === "audio_too_long"
            ? "Audio is longer than 20 minutes."
            : code === "too_large"
              ? "A file is too large."
              : "The project could not be saved. Please try again.",
      );
    } finally {
      setSaving(false);
    }
  }

  const styleLabel = editorStyleLabel(style);

  return (
    <>
      <PageHeader
        title="Audio Video Editor"
        lead="Upload a voice-over, pick a style, and turn it into a finished video with AI analysis, storyboard, generated scenes, motion graphics and subtitles."
      />

      <ol
        className="mb-6 grid grid-cols-3 gap-2 sm:grid-cols-5 lg:grid-cols-9"
        aria-label="Editor workflow"
      >
        {steps.map((step, i) => (
          <li
            key={step.label}
            className={cn(
              "rounded-xl border px-2.5 py-2.5 text-center",
              step.state === "done" && "border-primary/40 bg-primary/10 text-foreground",
              step.state === "current" && "border-primary bg-card text-foreground",
              step.state === "next" && "border-border bg-card text-muted-foreground",
              step.state === "soon" &&
                "border-dashed border-border bg-card/50 text-muted-foreground",
            )}
          >
            <span className="mx-auto mb-1 grid size-7 place-items-center rounded-full bg-secondary text-primary">
              {step.state === "done" ? (
                <Check className="size-4" aria-hidden />
              ) : (
                <step.icon className="size-4" aria-hidden />
              )}
            </span>
            <span className="block text-[11px] font-medium leading-tight">
              {i + 1}. {step.label}
            </span>
          </li>
        ))}
      </ol>

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="space-y-5">
          <section
            className="rounded-2xl border border-border bg-card p-4 sm:p-5"
            aria-labelledby="editor-audio"
          >
            <h2 id="editor-audio" className="text-base font-semibold">
              1 · Voice-over
            </h2>
            <p className="mt-1 text-sm text-muted-foreground">
              MP3, WAV, M4A, WebM or OGG · up to 20 minutes · up to 100 MB.
            </p>
            <input
              ref={audioInput}
              type="file"
              accept=".mp3,.wav,.m4a,.webm,.ogg,audio/*"
              className="sr-only"
              aria-label="Upload voice-over audio"
              onChange={(e) => pickAudio(e.target.files?.[0])}
            />
            {audio ? (
              <div className="mt-4 space-y-3 rounded-xl border border-border bg-background p-3">
                <div className="flex items-center gap-3">
                  <span className="grid size-10 shrink-0 place-items-center rounded-full bg-secondary text-primary">
                    <FileAudio className="size-5" aria-hidden />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium">{audio.file.name}</p>
                    <p className="text-xs text-muted-foreground">
                      {formatDuration(audio.duration)} · {formatBytes(audio.file.size)}
                    </p>
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label="Remove audio"
                    onClick={() => {
                      URL.revokeObjectURL(audio.url);
                      setAudio(null);
                    }}
                  >
                    <Trash2 className="size-4" aria-hidden />
                  </Button>
                </div>
                <audio controls src={audio.url} className="w-full" />
              </div>
            ) : (
              <button
                type="button"
                onClick={() => audioInput.current?.click()}
                className="focus-ring mt-4 flex w-full flex-col items-center rounded-xl border border-dashed border-border px-6 py-10 text-center transition-colors hover:border-primary/50"
              >
                <Upload className="mb-2 size-6 text-primary" aria-hidden />
                <span className="text-sm font-medium">Upload your voice-over</span>
                <span className="mt-1 text-xs text-muted-foreground">
                  Narration, dialogue, podcast or music
                </span>
              </button>
            )}
          </section>

          <section
            className="rounded-2xl border border-border bg-card p-4 sm:p-5"
            aria-labelledby="editor-style"
          >
            <h2 id="editor-style" className="text-base font-semibold">
              2 · Editing style
            </h2>
            <div
              className="mt-3 grid gap-2 sm:grid-cols-2"
              role="radiogroup"
              aria-label="Editing style"
            >
              {EDITOR_STYLES.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  role="radio"
                  aria-checked={style === item.id}
                  onClick={() => setStyle(item.id)}
                  className={cn(
                    "focus-ring rounded-xl border px-3 py-2.5 text-left transition-colors",
                    style === item.id
                      ? "border-primary bg-primary/10"
                      : "border-border bg-background hover:border-primary/40",
                  )}
                >
                  <span className="block text-sm font-medium">{item.label}</span>
                  <span className="mt-0.5 block text-xs text-muted-foreground">{item.hint}</span>
                </button>
              ))}
            </div>
            {style === "custom" ? (
              <div className="mt-3">
                <Label htmlFor="custom-style">Describe your style</Label>
                <Input
                  id="custom-style"
                  value={customStyle}
                  onChange={(e) => setCustomStyle(e.target.value)}
                  placeholder="e.g. Warm Burmese documentary with gold titles"
                  className="mt-1.5"
                />
              </div>
            ) : null}
            <div className="mt-4">
              <Label>Aspect ratio</Label>
              <div
                className="mt-1.5 flex flex-wrap gap-2"
                role="radiogroup"
                aria-label="Aspect ratio"
              >
                {EDITOR_RATIOS.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    role="radio"
                    aria-checked={ratio === item.id}
                    onClick={() => setRatio(item.id)}
                    className={cn(
                      "focus-ring rounded-full border px-3.5 py-1.5 text-sm transition-colors",
                      ratio === item.id
                        ? "border-primary bg-primary/10 font-medium"
                        : "border-border bg-background text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {item.label}{" "}
                    <span className="text-xs text-muted-foreground">· {item.hint}</span>
                  </button>
                ))}
              </div>
            </div>
          </section>

          <section
            className="rounded-2xl border border-border bg-card p-4 sm:p-5"
            aria-labelledby="editor-brand"
          >
            <h2 id="editor-brand" className="text-base font-semibold">
              3 · Brand kit & references{" "}
              <span className="text-sm font-normal text-muted-foreground">(optional)</span>
            </h2>
            <div className="mt-3 grid gap-3 sm:grid-cols-3">
              <div>
                <Label>Logo</Label>
                <input
                  ref={logoInput}
                  type="file"
                  accept="image/*"
                  className="sr-only"
                  aria-label="Upload brand logo"
                  onChange={(e) => pickLogo(e.target.files?.[0])}
                />
                <button
                  type="button"
                  onClick={() => logoInput.current?.click()}
                  className="focus-ring mt-1.5 flex h-24 w-full flex-col items-center justify-center rounded-xl border border-dashed border-border px-3 text-center hover:border-primary/50"
                >
                  {logo ? (
                    <img
                      src={logo.url}
                      alt="Brand logo preview"
                      className="max-h-16 object-contain"
                    />
                  ) : (
                    <>
                      <ImagePlus className="mb-1 size-5 text-primary" aria-hidden />
                      <span className="text-xs text-muted-foreground">Upload logo</span>
                    </>
                  )}
                </button>
              </div>
              <div>
                <Label>Reference images</Label>
                <input
                  ref={refsInput}
                  type="file"
                  accept="image/*"
                  multiple
                  className="sr-only"
                  aria-label="Upload reference images"
                  onChange={(e) => pickReferences(e.target.files)}
                />
                <button
                  type="button"
                  onClick={() => refsInput.current?.click()}
                  className="focus-ring mt-1.5 flex h-24 w-full flex-col items-center justify-center rounded-xl border border-dashed border-border px-3 text-center hover:border-primary/50"
                >
                  <ImagePlus className="mb-1 size-5 text-primary" aria-hidden />
                  <span className="text-xs text-muted-foreground">
                    {references.length
                      ? `${references.length} added · add more`
                      : "Product, character or style refs"}
                  </span>
                </button>
              </div>
              <div>
                <Label htmlFor="brand-color">Brand colour</Label>
                <div className="mt-1.5 flex h-24 items-center gap-3 rounded-xl border border-border bg-background px-3">
                  <input
                    id="brand-color"
                    type="color"
                    value={brandColor}
                    onChange={(e) => setBrandColor(e.target.value)}
                    className="size-10 shrink-0 cursor-pointer rounded-md border border-border bg-transparent"
                  />
                  <span className="font-mono text-sm uppercase">{brandColor}</span>
                </div>
              </div>
            </div>
            {references.length ? (
              <ul className="mt-3 flex flex-wrap gap-2" aria-label="Reference image previews">
                {references.map((ref, i) => (
                  <li key={ref.url} className="relative">
                    <img
                      src={ref.url}
                      alt={`Reference ${i + 1}`}
                      className="size-16 rounded-lg border border-border object-cover"
                    />
                    <button
                      type="button"
                      aria-label={`Remove reference ${i + 1}`}
                      onClick={() => {
                        URL.revokeObjectURL(ref.url);
                        setReferences((c) => c.filter((r) => r.url !== ref.url));
                      }}
                      className="focus-ring absolute -right-1.5 -top-1.5 grid size-5 place-items-center rounded-full bg-background text-muted-foreground shadow"
                    >
                      <Trash2 className="size-3" aria-hidden />
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
          </section>
        </div>

        <aside
          className="h-fit rounded-2xl border border-border bg-card p-4 sm:p-5 lg:sticky lg:top-20"
          aria-labelledby="editor-summary"
        >
          <h2 id="editor-summary" className="text-base font-semibold">
            Project summary
          </h2>
          <dl className="mt-3 space-y-2.5 text-sm">
            <div className="flex justify-between gap-3">
              <dt className="text-muted-foreground">Voice-over</dt>
              <dd className="min-w-0 truncate font-medium">
                {audio ? `${formatDuration(audio.duration)} · ${audio.file.name}` : "Not added"}
              </dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-muted-foreground">Style</dt>
              <dd className="text-right font-medium">
                {style === "custom" && customStyle ? customStyle : styleLabel}
              </dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-muted-foreground">Aspect ratio</dt>
              <dd className="font-medium">{ratio}</dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-muted-foreground">Brand kit</dt>
              <dd className="font-medium">
                {logo ? "Logo" : "No logo"}
                {references.length ? ` · ${references.length} refs` : ""}
              </dd>
            </div>
          </dl>
          <Button
            type="button"
            disabled={!audio || saving}
            onClick={() => void saveProject()}
            className="mt-5 w-full"
          >
            <Upload className="size-4" aria-hidden />{" "}
            {saving ? "Uploading…" : "Save project & upload"}
          </Button>
          <p className="mt-2 text-center text-xs text-muted-foreground">
            {projects.data && !projects.data.analysisConfigured
              ? "Next: connect GPT-6.3 Astra analysis, then storyboard, scenes and MP4 render."
              : "Next: GPT-6.3 Astra analysis, storyboard review, scenes and MP4 render."}
          </p>
        </aside>
      </div>

      {projects.data?.projects.length ? (
        <section className="mt-6" aria-labelledby="editor-projects">
          <h2 id="editor-projects" className="text-base font-semibold">
            Your projects
          </h2>
          <ul className="mt-3 grid gap-2 sm:grid-cols-2">
            {projects.data.projects.map((project) => (
              <li key={project.id} className="rounded-xl border border-border bg-card px-4 py-3">
                <p className="truncate text-sm font-medium">{project.title}</p>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {editorStyleLabel(project.style)} · {project.aspectRatio}
                  {project.audioSeconds ? ` · ${formatDuration(project.audioSeconds)}` : ""} ·{" "}
                  {project.status}
                </p>
                <div className="mt-2 flex gap-2">
                  {project.status === "uploaded" || project.status === "failed" ? (
                    <Button type="button" size="sm" onClick={() => void analyze(project.id)}>
                      <Sparkles className="size-4" aria-hidden /> Analyze
                    </Button>
                  ) : null}
                  {project.status === "storyboard" ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => setOpenProjectId(project.id)}
                    >
                      <ListVideo className="size-4" aria-hidden /> Storyboard
                    </Button>
                  ) : null}
                  {project.status === "queued" || project.status === "analyzing" ? (
                    <span className="text-xs text-muted-foreground">
                      {project.status === "queued" ? "Waiting for a worker slot…" : "Analyzing…"}
                    </span>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {openProjectId && detail.data ? (
        <section className="mt-6 rounded-xl border border-border bg-card px-4 py-4" aria-labelledby="editor-storyboard">
          <h2 id="editor-storyboard" className="text-base font-semibold">
            {detail.data.title} — {detail.data.status}
          </h2>
          {detail.data.status === "queued" || detail.data.status === "analyzing" ? (
            <p className="mt-2 text-sm text-muted-foreground">
              Transcribing with Whisper, then GPT-6.3 Astra builds the storyboard. This page
              updates automatically.
            </p>
          ) : null}
          {detail.data.status === "failed" ? (
            <p className="mt-2 text-sm text-destructive">
              {detail.data.errorMessage ?? "Analysis failed."}
            </p>
          ) : null}
          {boardDraft ? (
            <div className="mt-3 grid gap-3">
              {boardDraft.summary ? (
                <p className="text-sm text-muted-foreground">{boardDraft.summary}</p>
              ) : null}
              {boardDraft.scenes.map((scene, i) => (
                <div key={i} className="rounded-lg border border-border px-3 py-3">
                  <p className="text-xs font-medium text-muted-foreground">
                    Scene {i + 1} · {formatDuration(scene.start)}–{formatDuration(scene.end)}
                  </p>
                  <Label className="mt-2 block text-xs">Narration</Label>
                  <textarea
                    className="mt-1 w-full rounded-md border border-border bg-background px-2 py-1.5 text-sm"
                    rows={2}
                    value={scene.narration}
                    onChange={(e) =>
                      setBoardDraft({
                        ...boardDraft,
                        scenes: boardDraft.scenes.map((sc, j) =>
                          j === i ? { ...sc, narration: e.target.value } : sc,
                        ),
                      })
                    }
                  />
                  <Label className="mt-2 block text-xs">Visual prompt</Label>
                  <textarea
                    className="mt-1 w-full rounded-md border border-border bg-background px-2 py-1.5 text-sm"
                    rows={2}
                    value={scene.visualPrompt}
                    onChange={(e) =>
                      setBoardDraft({
                        ...boardDraft,
                        scenes: boardDraft.scenes.map((sc, j) =>
                          j === i ? { ...sc, visualPrompt: e.target.value } : sc,
                        ),
                      })
                    }
                  />
                  <div className="mt-2 grid gap-2 sm:grid-cols-2">
                    <div>
                      <Label className="block text-xs">On-screen text</Label>
                      <Input
                        value={scene.onScreenText}
                        onChange={(e) =>
                          setBoardDraft({
                            ...boardDraft,
                            scenes: boardDraft.scenes.map((sc, j) =>
                              j === i ? { ...sc, onScreenText: e.target.value } : sc,
                            ),
                          })
                        }
                      />
                    </div>
                    <div>
                      <Label className="block text-xs">Motion</Label>
                      <Input
                        value={scene.motion}
                        onChange={(e) =>
                          setBoardDraft({
                            ...boardDraft,
                            scenes: boardDraft.scenes.map((sc, j) =>
                              j === i ? { ...sc, motion: e.target.value } : sc,
                            ),
                          })
                        }
                      />
                    </div>
                  </div>
                </div>
              ))}
              <Button type="button" onClick={() => void saveBoard()} className="w-full sm:w-auto">
                <Check className="size-4" aria-hidden /> Save storyboard
              </Button>
            </div>
          ) : null}
        </section>
      ) : null}
    </>
  );
}
