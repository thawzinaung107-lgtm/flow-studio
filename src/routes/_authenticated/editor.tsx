import { createFileRoute } from "@tanstack/react-router";
import {
  AudioLines,
  Check,
  Clapperboard,
  Download,
  FileAudio,
  FolderOpen,
  ImagePlus,
  ListVideo,
  Palette,
  Plus,
  Sparkles,
  Trash2,
  Upload,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { RouteError } from "@/components/states";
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
  generateEditorScenesFn,
  getEditorProjectFn,
  listEditorProjectsFn,
  renderEditorProjectFn,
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

type Panel = "setup" | "projects" | "storyboard";

const selectClass =
  "h-9 w-full rounded-md border border-border bg-background px-2 text-sm text-foreground";

function Editor() {
  const [panel, setPanel] = useState<Panel>("setup");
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
  const [sceneMode, setSceneMode] = useState<"image" | "video">("image");
  const [generating, setGenerating] = useState(false);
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
      ["queued", "analyzing", "generating", "rendering"].includes(query.state.data?.status ?? "")
        ? 5000
        : false,
  });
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

  useEffect(() => {
    if (detail.data?.storyboard) setBoardDraft(detail.data.storyboard);
  }, [detail.data?.storyboard]);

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
      setPanel("projects");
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

  async function analyze(projectId: string) {
    setOpenProjectId(projectId);
    setPanel("storyboard");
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

  async function generate() {
    if (!openProjectId || generating) return;
    setGenerating(true);
    try {
      await saveBoard();
      const result = await generateEditorScenesFn({
        data: { projectId: openProjectId, mode: sceneMode },
      });
      if (!result.ok)
        throw new Error(
          result.code === "insufficient_credits" || result.needed
            ? `Not enough credits: need ${result.needed}, balance ${result.balance}.`
            : `Scene generation could not start (${result.code}).`,
        );
      toast.success(`Generating ${boardDraft?.scenes.length ?? ""} scenes · ${result.total} credits.`);
      await queryClient.invalidateQueries({ queryKey: ["editor-project", openProjectId] });
      await queryClient.invalidateQueries({ queryKey: ["editor-projects"] });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Scene generation failed.");
    } finally {
      setGenerating(false);
    }
  }

  async function render() {
    if (!openProjectId) return;
    try {
      const result = await renderEditorProjectFn({ data: { projectId: openProjectId } });
      if (!result.ok) throw new Error(result.code);
      toast.success("Rendering your video…");
      await queryClient.invalidateQueries({ queryKey: ["editor-project", openProjectId] });
    } catch {
      toast.error("Render could not start. Please try again.");
    }
  }

  const styleHint = EDITOR_STYLES.find((s) => s.id === style)?.hint;
  const projectCount = projects.data?.projects.length ?? 0;

  const navItems: { id: Panel; label: string; icon: typeof Plus; badge?: string }[] = [
    { id: "setup", label: "New project", icon: Plus },
    {
      id: "projects",
      label: "Projects",
      icon: FolderOpen,
      badge: projectCount ? String(projectCount) : undefined,
    },
    { id: "storyboard", label: "Storyboard", icon: ListVideo },
  ];

  return (
    <div className="mx-auto flex min-h-0 w-full max-w-6xl flex-1 flex-col md:flex-row">
      {/* Sidebar: section nav on desktop, compact tab row on mobile */}
      <aside className="shrink-0 border-b border-border px-3 py-2 md:w-52 md:border-b-0 md:border-r md:px-3 md:py-4">
        <h1 className="hidden items-center gap-2 px-2 text-sm font-semibold md:flex">
          <AudioLines className="size-4 text-primary" aria-hidden /> Audio Video Editor
        </h1>
        <nav aria-label="Editor sections" className="flex gap-1 md:mt-4 md:flex-col">
          {navItems.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setPanel(item.id)}
              className={cn(
                "flex items-center gap-2 rounded-md px-2.5 py-1.5 text-sm transition-colors",
                panel === item.id
                  ? "bg-secondary font-medium text-foreground"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              <item.icon className="size-4" aria-hidden />
              {item.label}
              {item.badge ? (
                <span className="ml-auto rounded-full bg-primary/15 px-1.5 text-xs text-primary">
                  {item.badge}
                </span>
              ) : null}
            </button>
          ))}
        </nav>
        <ol className="mt-6 hidden space-y-1.5 px-2 text-xs text-muted-foreground md:block">
          {[
            { label: "Voice-over", done: !!audio },
            { label: "Style & ratio", done: true },
            { label: "Brand kit", done: !!logo || references.length > 0 },
            { label: "Analysis", done: detail.data?.status === "storyboard" },
            { label: "Storyboard", done: !!boardDraft },
            { label: "Scenes & render", done: false },
          ].map((step) => (
            <li key={step.label} className="flex items-center gap-2">
              <span
                className={cn(
                  "flex size-4 items-center justify-center rounded-full border",
                  step.done
                    ? "border-primary bg-primary text-primary-foreground"
                    : "border-border",
                )}
              >
                {step.done ? <Check className="size-3" aria-hidden /> : null}
              </span>
              {step.label}
            </li>
          ))}
        </ol>
      </aside>

      <section className="flex min-h-0 flex-1 flex-col px-3 py-3 sm:px-5">
        {panel === "setup" ? (
          <div className="flex min-h-0 flex-1 flex-col">
            <div className="grid min-h-0 flex-1 content-start gap-4 overflow-y-auto pr-0.5">
              <div>
                <Label className="flex items-center gap-1.5 text-xs">
                  <FileAudio className="size-3.5" aria-hidden /> 1 · Voice-over
                </Label>
                <input
                  ref={audioInput}
                  type="file"
                  accept="audio/*"
                  className="hidden"
                  onChange={(e) => pickAudio(e.target.files?.[0])}
                />
                {audio ? (
                  <div className="mt-1.5 rounded-lg border border-border bg-card px-3 py-2">
                    <div className="flex items-center gap-2 text-sm">
                      <span className="min-w-0 flex-1 truncate font-medium">{audio.file.name}</span>
                      <span className="shrink-0 text-xs text-muted-foreground">
                        {formatDuration(audio.duration)} · {formatBytes(audio.file.size)}
                      </span>
                      <button
                        type="button"
                        aria-label="Remove voice-over"
                        onClick={() => {
                          URL.revokeObjectURL(audio.url);
                          setAudio(null);
                        }}
                        className="shrink-0 text-muted-foreground hover:text-foreground"
                      >
                        <Trash2 className="size-4" aria-hidden />
                      </button>
                    </div>
                    <audio controls src={audio.url} className="mt-2 h-9 w-full" />
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => audioInput.current?.click()}
                    className="mt-1.5 flex w-full items-center justify-center gap-2 rounded-lg border border-dashed border-border px-3 py-5 text-sm text-muted-foreground transition-colors hover:border-primary/50 hover:text-foreground"
                  >
                    <Upload className="size-4" aria-hidden /> Upload voice-over (max 20 min ·
                    100 MB)
                  </button>
                )}
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <Label htmlFor="editor-style" className="flex items-center gap-1.5 text-xs">
                    <Clapperboard className="size-3.5" aria-hidden /> 2 · Editing style
                  </Label>
                  <select
                    id="editor-style"
                    className={cn(selectClass, "mt-1.5")}
                    value={style}
                    onChange={(e) => setStyle(e.target.value as EditorStyleId)}
                  >
                    {EDITOR_STYLES.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.label}
                      </option>
                    ))}
                  </select>
                  {style === "custom" ? (
                    <Input
                      className="mt-2"
                      placeholder="Describe your style…"
                      value={customStyle}
                      onChange={(e) => setCustomStyle(e.target.value)}
                      maxLength={500}
                    />
                  ) : (
                    <p className="mt-1 text-xs text-muted-foreground">{styleHint}</p>
                  )}
                </div>
                <div>
                  <Label htmlFor="editor-ratio" className="text-xs">
                    Aspect ratio
                  </Label>
                  <select
                    id="editor-ratio"
                    className={cn(selectClass, "mt-1.5")}
                    value={ratio}
                    onChange={(e) => setRatio(e.target.value as EditorRatioId)}
                  >
                    {EDITOR_RATIOS.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.label} · {r.hint}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <Label className="flex items-center gap-1.5 text-xs">
                  <Palette className="size-3.5" aria-hidden /> 3 · Brand kit (optional)
                </Label>
                <input
                  ref={logoInput}
                  type="file"
                  accept="image/*"
                  className="hidden"
                  onChange={(e) => pickLogo(e.target.files?.[0])}
                />
                <input
                  ref={refsInput}
                  type="file"
                  accept="image/*"
                  multiple
                  className="hidden"
                  onChange={(e) => pickReferences(e.target.files)}
                />
                <div className="mt-1.5 flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => logoInput.current?.click()}
                    className="flex h-14 w-20 items-center justify-center overflow-hidden rounded-lg border border-dashed border-border text-xs text-muted-foreground hover:border-primary/50 hover:text-foreground"
                  >
                    {logo ? (
                      <img src={logo.url} alt="Logo" className="h-full w-full object-contain" />
                    ) : (
                      "Logo"
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => refsInput.current?.click()}
                    className="flex h-14 items-center gap-1.5 rounded-lg border border-dashed border-border px-3 text-xs text-muted-foreground hover:border-primary/50 hover:text-foreground"
                  >
                    <ImagePlus className="size-4" aria-hidden /> References ({references.length}/8)
                  </button>
                  {references.map((ref, i) => (
                    <span key={ref.url} className="relative">
                      <img
                        src={ref.url}
                        alt={`Reference ${i + 1}`}
                        className="h-14 w-14 rounded-lg border border-border object-cover"
                      />
                      <button
                        type="button"
                        aria-label={`Remove reference ${i + 1}`}
                        onClick={() => {
                          URL.revokeObjectURL(ref.url);
                          setReferences(references.filter((_, j) => j !== i));
                        }}
                        className="absolute -right-1 -top-1 rounded-full bg-background p-0.5 text-muted-foreground hover:text-foreground"
                      >
                        <Trash2 className="size-3" aria-hidden />
                      </button>
                    </span>
                  ))}
                  <label className="flex items-center gap-2 text-xs text-muted-foreground">
                    Brand colour
                    <input
                      type="color"
                      value={brandColor}
                      onChange={(e) => setBrandColor(e.target.value)}
                      className="h-8 w-10 cursor-pointer rounded border border-border bg-background"
                    />
                    <span className="font-mono uppercase">{brandColor}</span>
                  </label>
                </div>
              </div>
            </div>

            <div className="mt-3 flex shrink-0 items-center gap-3 border-t border-border pt-3">
              <p className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
                {audio
                  ? `${formatDuration(audio.duration)} · ${editorStyleLabel(style)} · ${ratio}${logo ? " · logo" : ""}${references.length ? ` · ${references.length} refs` : ""}`
                  : "Add a voice-over to start."}
              </p>
              <Button
                type="button"
                disabled={!audio || saving}
                onClick={() => void saveProject()}
                className="shrink-0"
              >
                <Upload className="size-4" aria-hidden />{" "}
                {saving ? "Uploading…" : "Save project & upload"}
              </Button>
            </div>
          </div>
        ) : null}

        {panel === "projects" ? (
          <div className="min-h-0 flex-1 overflow-y-auto">
            {projects.data?.projects.length ? (
              <ul className="grid content-start gap-2 sm:grid-cols-2">
                {projects.data.projects.map((project) => (
                  <li
                    key={project.id}
                    className="rounded-xl border border-border bg-card px-4 py-3"
                  >
                    <p className="truncate text-sm font-medium">{project.title}</p>
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      {editorStyleLabel(project.style)} · {project.aspectRatio}
                      {project.audioSeconds
                        ? ` · ${formatDuration(project.audioSeconds)}`
                        : ""} · {project.status}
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
                          onClick={() => {
                            setOpenProjectId(project.id);
                            setPanel("storyboard");
                          }}
                        >
                          <ListVideo className="size-4" aria-hidden /> Storyboard
                        </Button>
                      ) : null}
                      {project.status === "queued" || project.status === "analyzing" ? (
                        <span className="text-xs text-muted-foreground">
                          {project.status === "queued"
                            ? "Waiting for a worker slot…"
                            : "Analyzing…"}
                        </span>
                      ) : null}
                    </div>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-muted-foreground">
                No projects yet. Start with a voice-over in New project.
              </p>
            )}
          </div>
        ) : null}

        {panel === "storyboard" ? (
          <div className="flex min-h-0 flex-1 flex-col">
            {!openProjectId || !detail.data ? (
              <p className="text-sm text-muted-foreground">
                Pick a project and run Analyze — the storyboard will appear here.
              </p>
            ) : (
              <>
                <div className="flex shrink-0 items-center gap-3">
                  <h2 className="min-w-0 flex-1 truncate text-sm font-semibold">
                    {detail.data.title}
                    <span className="ml-2 font-normal text-muted-foreground">
                      {detail.data.status}
                    </span>
                  </h2>
                  {boardDraft ? (
                    <Button type="button" size="sm" onClick={() => void saveBoard()}>
                      <Check className="size-4" aria-hidden /> Save storyboard
                    </Button>
                  ) : null}
                </div>
                {boardDraft ? (
                  <div className="mt-3 flex shrink-0 flex-wrap items-center gap-2 rounded-lg border border-border bg-card px-3 py-2">
                    <select
                      aria-label="Scene type"
                      className="h-9 rounded-md border border-border bg-background px-2 text-sm"
                      value={sceneMode}
                      onChange={(e) => setSceneMode(e.target.value as "image" | "video")}
                    >
                      <option value="image">
                        Image + motion
                        {detail.data.quote?.image
                          ? ` · ${detail.data.quote.image.credits} credits`
                          : ""}
                      </option>
                      <option value="video">
                        AI video clips
                        {detail.data.quote?.video
                          ? ` · ${detail.data.quote.video.credits} credits`
                          : ""}
                      </option>
                    </select>
                    <Button
                      type="button"
                      size="sm"
                      disabled={generating || detail.data.status === "generating" || detail.data.status === "rendering"}
                      onClick={() => void generate()}
                    >
                      <Sparkles className="size-4" aria-hidden /> Generate scenes
                    </Button>
                    {detail.data.scenes ? (
                      <span className="text-xs text-muted-foreground">
                        Scenes {detail.data.scenes.done}/{detail.data.scenes.total} ready
                        {detail.data.scenes.failed
                          ? ` · ${detail.data.scenes.failed} failed`
                          : ""}
                      </span>
                    ) : null}
                    {detail.data.scenes?.ready && detail.data.status !== "done" ? (
                      <Button
                        type="button"
                        size="sm"
                        disabled={detail.data.status === "rendering"}
                        onClick={() => void render()}
                      >
                        {detail.data.status === "rendering" ? "Rendering…" : "Render MP4"}
                      </Button>
                    ) : null}
                    {detail.data.downloadUrl ? (
                      <Button type="button" size="sm" asChild>
                        <a href={detail.data.downloadUrl}>
                          <Download className="size-4" aria-hidden /> Download MP4
                        </a>
                      </Button>
                    ) : null}
                  </div>
                ) : null}
                {detail.data.status === "queued" || detail.data.status === "analyzing" ? (
                  <p className="mt-2 text-sm text-muted-foreground">
                    Transcribing with Whisper, then GPT-6.3 Astra builds the storyboard. This
                    page updates automatically.
                  </p>
                ) : null}
                {detail.data.status === "failed" ? (
                  <p className="mt-2 text-sm text-destructive">
                    {detail.data.errorMessage ?? "Analysis failed."}
                  </p>
                ) : null}
                {boardDraft ? (
                  <div className="mt-3 grid min-h-0 flex-1 content-start gap-3 overflow-y-auto pr-0.5">
                    {boardDraft.summary ? (
                      <p className="text-sm text-muted-foreground">{boardDraft.summary}</p>
                    ) : null}
                    {boardDraft.scenes.map((scene, i) => (
                      <div key={i} className="rounded-lg border border-border px-3 py-3">
                        <p className="text-xs font-medium text-muted-foreground">
                          Scene {i + 1} · {formatDuration(scene.start)}–
                          {formatDuration(scene.end)}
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
                  </div>
                ) : null}
              </>
            )}
          </div>
        ) : null}
      </section>
    </div>
  );
}
