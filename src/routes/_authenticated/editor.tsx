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
import { WorkbenchHealthBar } from "@/components/editor/workbench-health-bar";
import { AssetBiblePanel } from "@/components/editor/asset-bible-panel";
import { ScriptBriefPanel } from "@/components/editor/script-brief-panel";
import { BeatCard } from "@/components/editor/beat-card";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { LoadingProgress } from "@/components/loading-progress";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  EDITOR_RATIOS,
  EDITOR_RATIO_IDS,
  EDITOR_STYLES,
  editorStyleLabel,
  AUDIO_MIME_EXT,
  IMAGE_MIME_EXT,
  MAX_BRAND_IMAGE_BYTES,
  MAX_REFERENCES,
  MAX_AUDIO_BYTES,
  MAX_AUDIO_SECONDS,
  type EditorRatioId,
  type EditorStyleId,
} from "@/lib/editor";
import {
  analyzeEditorProjectFn,
  confirmEditorUploadsFn,
  createEditorProjectFn,
  editorLlmExtractAssetsFn,
  editorLlmPlanScriptFn,
  editorLlmPolishSceneFn,
  generateEditorScenesFn,
  getEditorProjectFn,
  listEditorProjectsFn,
  renderEditorProjectFn,
  regenerateEditorSceneFn,
  saveEditorStoryboardFn,
  saveEditorAssetsFn,
} from "@/lib/editor.functions";
import type { EditorAsset, Storyboard } from "@/lib/editor-storyboard";
import { cn } from "@/lib/utils";
import { useProgressTick } from "@/hooks/use-progress-tick";
import { batchPercent } from "@/lib/progress";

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
  const m = Math.floor(Math.round(seconds) / 60);
  const s = Math.round(seconds) % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

const projectStatusLabel = (status: string) =>
  status === "done"
    ? "Done"
    : status === "failed"
      ? "Could not complete"
      : ["uploaded", "storyboard"].includes(status)
        ? "Ready"
        : "Loading";

const working = (status?: string) =>
  ["queued", "analyzing", "generating", "rendering"].includes(status ?? "");

type Panel = "setup" | "projects" | "storyboard";

interface Draft {
  id: string;
  revision: string;
  board?: Storyboard;
  assets?: EditorAsset[];
  scriptDraft?: string;
}

const selectClass =
  "h-9 w-full rounded-md border border-border bg-background px-2 text-sm text-foreground";

const BRAND_COLORS = ["#b8f229", "#7c3aed", "#0ea5e9", "#f59e0b", "#ef4444", "#10b981"];

function uploadWithProgress(
  url: string,
  file: File,
  onProgress: (loaded: number, total: number) => void,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open("PUT", url);
    request.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress(event.loaded, event.total);
    };
    request.onload = () => {
      if (request.status >= 200 && request.status < 300) resolve();
      else reject(new Error("upload_failed"));
    };
    request.onerror = () => reject(new Error("upload_failed"));
    request.onabort = () => reject(new Error("upload_aborted"));
    request.send(file);
  });
}

const PIPELINE_STEPS = ["Upload", "Analyze", "Scenes", "Render MP4"] as const;

function pipelineStep(status: string | undefined, hasStoryboard: boolean, scenesDone: boolean) {
  if (status === "failed") return hasStoryboard ? 3 : 1;
  if (status === "done") return 4;
  if (status === "rendering") return 4;
  if (status === "generating" || scenesDone) return 3;
  if (status === "storyboard" || hasStoryboard) return 2;
  if (status === "queued" || status === "analyzing") return 2;
  if (status === "uploaded") return 1;
  return 0;
}

const renderResumeKey = "flow:editor:active-render";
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
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);
  const [openProjectId, setOpenProjectId] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [action, setAction] = useState<
    "save" | "generate" | "render" | "analyze" | "reference" | "assist" | null
  >(null);
  const [mode, setMode] = useState<"image" | "video" | null>(null);
  const [confirmation, setConfirmation] = useState<
    | { kind: "switch"; projectId: string }
    | { kind: "upload" }
    | { kind: "reload" }
    | { kind: "regenerate-all" }
    | null
  >(null);
  const queryClient = useQueryClient();
  const projects = useQuery({
    queryKey: ["editor-projects"],
    queryFn: () => listEditorProjectsFn(),
    refetchInterval: (query) =>
      query.state.data?.projects.some((p) => working(p.status)) ? 5000 : false,
  });
  const detail = useQuery({
    queryKey: ["editor-project", openProjectId],
    queryFn: () => getEditorProjectFn({ data: { projectId: openProjectId as string } }),
    enabled: openProjectId !== null,
    refetchInterval: (query) =>
      query.state.data?.status === "rendering"
        ? 3000
        : working(query.state.data?.status) ||
            query.state.data?.scenes?.active ||
            query.state.data?.scenes?.review
          ? 5000
          : false,
  });
  const audioInput = useRef<HTMLInputElement>(null);
  const logoInput = useRef<HTMLInputElement>(null);
  const refsInput = useRef<HTMLInputElement>(null);

  const urls = useRef(new Set<string>());
  useEffect(() => {
    const active = urls.current;
    return () => {
      active.forEach((url) => URL.revokeObjectURL(url));
      active.clear();
    };
  }, []);
  function preview(file: File) {
    const url = URL.createObjectURL(file);
    urls.current.add(url);
    return { file, url };
  }
  function release(url: string) {
    urls.current.delete(url);
    URL.revokeObjectURL(url);
  }
  const data = detail.data;
  const dirty = !!draft && draft.id === openProjectId;
  const boardDraft = (dirty && draft.board) || data?.storyboard;
  const assets = (dirty && draft.assets) || data?.assets || [];
  const scriptDraft = (dirty ? draft.scriptDraft : undefined) ?? data?.scriptDraft ?? "";
  const capabilities = data?.llm?.configured ? data.llm.capabilities : undefined;
  const activeSceneCount =
    data?.sceneItems?.filter((item) =>
      ["queued", "dispatching", "running", "needs_review"].includes(item.status ?? ""),
    ).length ?? 0;
  const progressNowMs = useProgressTick(activeSceneCount > 0);
  const sceneMode =
    mode ??
    (data?.sceneMode === "video" || (!data?.sceneMode && !data?.quote?.image && data?.quote?.video)
      ? "video"
      : "image");
  const offer = data?.quote?.[sceneMode];
  const regenerationOffer = data?.quote?.[data.sceneMode ?? sceneMode];
  const locked =
    saving ||
    !!action ||
    (dirty && draft.revision !== data?.revision) ||
    working(data?.status) ||
    !!data?.scenes?.active ||
    !!data?.scenes?.review;
  const validAudio =
    !!audio?.duration &&
    Number.isFinite(audio.duration) &&
    audio.duration > 0 &&
    audio.duration <= MAX_AUDIO_SECONDS;
  const canUpload =
    validAudio && (style !== "custom" || !!customStyle.trim()) && !saving && !action;

  function editDraft(changes: Partial<Pick<Draft, "board" | "assets" | "scriptDraft">>) {
    if (!data || locked) return;
    setDraft({ ...(dirty ? draft : { id: data.id, revision: data.revision }), ...changes });
  }
  function editAssets(next: EditorAsset[]) {
    const removed = assets.find((asset) => !next.some((a) => a.id === asset.id));
    if (removed && boardDraft?.scenes.some((scene) => scene.assetIds?.includes(removed.id))) {
      const scenes = boardDraft.scenes.map((scene) => ({
        ...scene,
        assetIds: scene.assetIds?.filter((id) => id !== removed.id),
      }));
      editDraft({ assets: next, board: { ...boardDraft, scenes } });
    } else editDraft({ assets: next });
  }

  async function assist(kind: "extract" | "plan" | "polish", index = 0) {
    if (!data || locked || !capabilities) return;
    const style = data.style;
    const namedAssets = assets.filter((item) => item.name.trim());
    setAction("assist");
    try {
      if (kind === "extract") {
        const transcript = (
          data.transcript?.segments.map((s) => s.text).join("\n") ||
          boardDraft?.scenes.map((s) => s.narration).join("\n") ||
          ""
        ).slice(0, 120000);
        if (!transcript.trim() && !scriptDraft.trim())
          return void toast.error("Add a script or analyze your voice-over first.");
        if (assets.length >= 100) return void toast.error("The Asset Bible is full.");
        const result = await editorLlmExtractAssetsFn({
          data: { transcript, script: scriptDraft, style },
        });
        if (!result.ok) throw new Error(result.code);
        const identity = (a: Pick<EditorAsset, "name" | "kind">) =>
          `${a.kind}:${a.name.normalize().trim().toLowerCase()}`;
        const seen = new Set(assets.map(identity));
        const next = [...assets];
        for (const item of result.assets) {
          if (next.length === 100) break;
          const name = identity(item);
          if (seen.has(name)) continue;
          seen.add(name);
          next.push({ ...item, id: crypto.randomUUID() });
        }
        if (next.length === assets.length) return void toast.info("No new assets found.");
        editDraft({ assets: next });
        toast.success("Review the new assets before saving.");
      } else if (kind === "plan") {
        const aspectRatio = EDITOR_RATIO_IDS.find((id) => id === data.aspectRatio);
        if (!aspectRatio || (!boardDraft && !data.audioSeconds))
          return void toast.error("Analyze your voice-over before planning scenes.");
        const result = await editorLlmPlanScriptFn({
          data: {
            script: scriptDraft,
            assets: namedAssets,
            aspectRatio,
            style,
            durationSeconds: data.audioSeconds ?? undefined,
            timings: boardDraft?.scenes.map(({ start, end }) => ({ start, end })),
          },
        });
        if (!result.ok) throw new Error(result.code);
        editDraft({ board: result.storyboard });
        toast.success("Review the new scenes before saving.");
      } else {
        const scene = boardDraft?.scenes[index];
        if (!boardDraft || !scene) return;
        const result = await editorLlmPolishSceneFn({
          data: { scene, assets: namedAssets, style },
        });
        if (!result.ok) throw new Error(result.code);
        const scenes = boardDraft.scenes.map((beat, i) =>
          i === index
            ? { ...beat, visualPrompt: result.visualPrompt, motion: result.motion ?? beat.motion }
            : beat,
        );
        editDraft({ board: { ...boardDraft, scenes } });
      }
    } catch {
      toast.error("AI Assist is unavailable. Please try again later.");
    } finally {
      setAction(null);
    }
  }
  const checkedResume = useRef(false);
  useEffect(() => {
    if (checkedResume.current || !projects.data) return;
    checkedResume.current = true;
    if (panel !== "setup" || openProjectId || audio || saving) return;
    try {
      const id = sessionStorage.getItem(renderResumeKey);
      if (
        id &&
        projects.data.projects.some(
          (p) => p.id === id && ["rendering", "failed", "done"].includes(p.status),
        )
      ) {
        setOpenProjectId(id);
        setPanel("storyboard");
      }
    } catch {
      /* Storage may be disabled. */
    }
  }, [projects.data, panel, openProjectId, audio, saving]);
  useEffect(() => {
    if (!data) return;
    try {
      if (data.status === "rendering" || action === "render")
        sessionStorage.setItem(renderResumeKey, data.id);
      else if (sessionStorage.getItem(renderResumeKey) === data.id)
        sessionStorage.removeItem(renderResumeKey);
    } catch {
      /* Rendering doesn't require browser storage. */
    }
  }, [data, action]);
  function commitOpenProject(id: string) {
    setDraft(null);
    setMode(null);
    setOpenProjectId(id);
    setPanel("storyboard");
  }
  function openProject(id: string) {
    if (action || saving) return false;
    if (id !== openProjectId) {
      if (dirty) {
        setConfirmation({ kind: "switch", projectId: id });
        return false;
      }
      commitOpenProject(id);
    }
    setPanel("storyboard");
    return true;
  }
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = true;
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const progressKey = data?.scenes
    ? [data.id, data.status, data.scenes.done, data.scenes.active, data.scenes.failed].join(":")
    : null;
  useEffect(() => {
    if (!progressKey) return;
    for (const key of ["jobs", "account", "editor-projects"])
      void queryClient.invalidateQueries({ queryKey: [key] });
  }, [progressKey, queryClient]);

  function pickAudio(file: File | undefined) {
    if (!file) return;
    if (!Object.hasOwn(AUDIO_MIME_EXT, file.type) || !file.size || file.size > MAX_AUDIO_BYTES) {
      toast.error("Choose an MP3, WAV, M4A, WebM or OGG file up to 100 MB.");
      return;
    }
    if (audio) release(audio.url);
    const { url } = preview(file);
    const probe = new Audio();
    probe.preload = "metadata";
    probe.onloadedmetadata = () => {
      if (!urls.current.has(url)) return;
      const duration = probe.duration;
      if (!Number.isFinite(duration) || duration <= 0 || duration > MAX_AUDIO_SECONDS) {
        toast.error("Choose a playable voice-over up to 20 minutes long.");
        release(url);
        setAudio(null);
        return;
      }
      setAudio({ file, url, duration });
    };
    probe.onerror = () => {
      if (!urls.current.has(url)) return;
      release(url);
      setAudio(null);
      toast.error("This audio file cannot be read. Please try another recording.");
    };
    setAudio({ file, url, duration: null });
    probe.src = url;
  }

  function validImage(file: File) {
    if (Object.hasOwn(IMAGE_MIME_EXT, file.type) && file.size && file.size <= MAX_BRAND_IMAGE_BYTES)
      return true;
    toast.error("Choose a PNG, JPEG or WebP up to 10 MB.");
    return false;
  }
  function pickLogo(file: File | undefined) {
    if (!file || !validImage(file)) return;
    if (logo) release(logo.url);
    setLogo(preview(file));
  }

  function pickReferences(files: FileList | null) {
    if (!files?.length) return;
    const room = MAX_REFERENCES - references.length;
    if (files.length > room) toast.error("You can add up to 8 references.");
    const next = Array.from(files).slice(0, room).filter(validImage).map(preview);
    setReferences([...references, ...next]);
  }

  async function saveProject(uploadConfirmation = false) {
    if (!audio || !canUpload) return;
    if (dirty && !uploadConfirmation) {
      setConfirmation({ kind: "upload" });
      return;
    }
    setSaving(true);
    setUploadProgress(0);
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
      const uploadTotal = created.uploads.reduce((sum, upload) => {
        const files = {
          audio: [audio.file],
          logo: logo ? [logo.file] : [],
          reference: references.map((r) => r.file),
        };
        return sum + (files[upload.kind][upload.index]?.size ?? 0);
      }, 0);
      let uploadLoaded = 0;
      for (const upload of created.uploads) {
        const file = files[upload.kind][upload.index];
        if (!file) throw new Error("upload_incomplete");
        const start = uploadLoaded;
        await uploadWithProgress(upload.url, file, (loaded) => {
          setUploadProgress(uploadTotal ? Math.round(((start + loaded) / uploadTotal) * 100) : 0);
        });
        uploadLoaded += file.size;
      }
      setUploadProgress(100);
      const uploadResult = await confirmEditorUploadsFn({ data: { projectId: created.projectId } });
      if (!uploadResult.ok) throw new Error(uploadResult.code);
      toast.success("Project saved. Your voice-over is uploaded.");
      setDraft(null);
      setMode(null);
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
      setUploadProgress(null);
    }
  }

  async function analyze(projectId: string) {
    if (dirty && projectId === openProjectId) {
      setPanel("storyboard");
      toast.error("Save your changes before starting analysis.");
      return;
    }
    if (!openProject(projectId)) return;
    setAction("analyze");
    try {
      const result = await analyzeEditorProjectFn({ data: { projectId } });
      if (!result.ok) throw new Error(result.code);
      toast.success(
        result.status === "queued"
          ? "Analysis queued."
          : "Analysis started. Transcribing your voice-over…",
      );
      await queryClient.invalidateQueries({ queryKey: ["editor-projects"] });
      await queryClient.invalidateQueries({ queryKey: ["editor-project", projectId] });
    } catch {
      toast.error("Analysis could not start. Please try again.");
    } finally {
      setAction(null);
    }
  }

  async function runAction(
    kind: "save" | "generate" | "render" | "regenerate",
    confirmed = false,
    index?: number,
  ) {
    if (!data || locked || (!boardDraft && kind !== "save")) return;
    const projectId = data.id;
    if (assets.some((asset) => !asset.name.trim())) {
      toast.error("Give each asset a name before saving.");
      return;
    }
    if (kind === "generate" || kind === "regenerate") {
      if (!boardDraft || (kind === "generate" ? !offer : !regenerationOffer)) return;
      if (
        boardDraft.scenes.some((scene) => !scene.visualPrompt.trim() && !scene.narration.trim())
      ) {
        toast.error("Each scene needs a prompt or narration.");
        return;
      }
      if (
        kind === "generate" &&
        data.scenes?.done &&
        offer?.count === boardDraft.scenes.length &&
        !confirmed &&
        (setConfirmation({ kind: "regenerate-all" }), true)
      ) {
        return;
      }
    }
    setAction(kind === "regenerate" ? "generate" : kind);
    const key = ["editor-project", projectId];
    try {
      let revision = data.revision;
      if (dirty) {
        const saved =
          draft.assets || draft.scriptDraft !== undefined
            ? await saveEditorAssetsFn({
                data: {
                  projectId,
                  assets,
                  scriptDraft: scriptDraft || null,
                  revision: draft.revision,
                  ...(draft.board ? { storyboard: draft.board } : {}),
                },
              })
            : await saveEditorStoryboardFn({
                data: { projectId, storyboard: draft.board!, revision: draft.revision },
              });
        if (!saved.ok) {
          toast.error(
            "code" in saved && saved.code === "bad_images"
              ? "A reference image is unavailable. Replace or remove it and save again."
              : "The project changed. Your edits were kept. Reload before continuing.",
          );
          return;
        }
        revision = saved.revision;
        queryClient.setQueryData(key, {
          ...data,
          storyboard: boardDraft,
          assets,
          scriptDraft,
          revision,
          status: draft.board ? "storyboard" : data.status,
        });
        setDraft(null);
      }
      if (kind === "save") toast.success("Changes saved.");
      if (kind === "regenerate" && regenerationOffer && index !== undefined) {
        const result = await regenerateEditorSceneFn({
          data: {
            projectId,
            sceneIndex: index,
            revision,
            expected: regenerationOffer.singleCredits,
          },
        });
        if (!result.ok) {
          toast.error(
            result.code === "insufficient_credits"
              ? `Not enough credits: need ${result.needed}, balance ${result.balance}.`
              : result.code === "quote_changed"
                ? "The scene price changed. Review the updated quote."
                : "This scene could not be regenerated. Review the project status.",
          );
          return;
        }
        toast.success(`Regenerating scene ${index + 1} · ${result.total} credits.`);
      }
      if (kind === "generate" && offer) {
        const result = await generateEditorScenesFn({
          data: { projectId, mode: sceneMode, revision, expected: offer.credits },
        });
        if (!result.ok) {
          toast.error(
            result.code === "insufficient_credits"
              ? `Not enough credits: need ${result.needed}, balance ${result.balance}.`
              : result.code === "quote_changed"
                ? "The price changed. Review the updated quote."
                : "Generation could not start. Review the project and try again.",
          );
          return;
        }
        toast.success(`Generating ${result.count} scenes · ${result.total} credits.`);
      }
      if (kind === "render") {
        const result = await renderEditorProjectFn({ data: { projectId, revision } });
        if (!result.ok) {
          toast.error(
            result.code === "not_configured"
              ? "Rendering is not configured. Contact your administrator."
              : "Render could not start. Check scene status.",
          );
          return;
        }
        toast.success("Rendering your video…");
      }
    } catch {
      toast.error("Could not complete the request. Check project status before retrying.");
    } finally {
      await Promise.all(
        [key, ["editor-projects"]].map((queryKey) => queryClient.invalidateQueries({ queryKey })),
      );
      setAction(null);
    }
  }

  function confirmCurrentAction() {
    const pending = confirmation;
    setConfirmation(null);
    if (!pending) return;
    if (pending.kind === "switch") {
      commitOpenProject(pending.projectId);
    } else if (pending.kind === "upload") {
      void saveProject(true);
    } else if (pending.kind === "reload") {
      setDraft(null);
    } else {
      void runAction("generate", true);
    }
  }

  const styleHint = EDITOR_STYLES.find((s) => s.id === style)?.hint;
  const projectCount = projects.data?.projects.length ?? 0;

  const navItems: { id: Panel; label: string; icon: typeof Plus; badge?: string | undefined }[] = [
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
    <div className="mx-auto flex min-h-0 w-full max-w-7xl flex-1 flex-col md:flex-row">
      {/* Sidebar: section nav on desktop, compact tab row on mobile */}
      <aside className="shrink-0 border-b border-border px-3 py-2 md:w-52 md:border-b-0 md:border-r md:px-3 md:py-4">
        <h1 className="hidden items-center gap-2 px-2 text-sm font-semibold md:flex">
          <AudioLines className="size-4 text-primary" aria-hidden /> Audio Video Editor
        </h1>
        <nav
          aria-label="Editor sections"
          className="grid grid-cols-3 gap-1 md:mt-4 md:flex md:flex-col"
        >
          {navItems.map((item) => (
            <button
              key={item.id}
              type="button"
              aria-current={panel === item.id ? "page" : undefined}
              onClick={() => setPanel(item.id)}
              className={cn(
                "flex min-w-0 items-center justify-center gap-1 rounded-md px-1 py-2 text-xs transition-colors md:justify-start md:gap-2 md:px-2.5 md:text-sm",
                panel === item.id
                  ? "bg-secondary font-medium text-foreground"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              <item.icon className="hidden size-4 sm:block" aria-hidden />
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
            { label: "Voice-over", done: panel === "setup" ? validAudio : !!data },
            {
              label: "Style & ratio",
              done: panel === "setup" ? style !== "custom" || !!customStyle.trim() : !!data,
            },
            {
              label: "Brand kit",
              done:
                panel === "setup"
                  ? !!logo || references.length > 0
                  : !!data?.hasLogo || !!data?.referenceUrls?.length,
            },
            { label: "Analysis", done: panel !== "setup" && !!data?.storyboard },
            { label: "Storyboard", done: panel !== "setup" && !!boardDraft && !dirty },
            { label: "Scenes & render", done: panel !== "setup" && data?.status === "done" },
          ].map((step) => (
            <li key={step.label} className="flex items-center gap-2">
              <span
                className={cn(
                  "flex size-4 items-center justify-center rounded-full border",
                  step.done ? "border-primary bg-primary text-primary-foreground" : "border-border",
                )}
              >
                {step.done ? <Check className="size-3" aria-hidden /> : null}
              </span>
              {step.label}
            </li>
          ))}
        </ol>
      </aside>

      <section className="flex min-h-0 min-w-0 flex-1 flex-col px-3 py-3 sm:px-5">
        {panel === "setup" ? (
          <div className="flex min-h-0 flex-1 flex-col">
            <fieldset
              disabled={saving}
              className="grid min-h-0 min-w-0 flex-1 grid-cols-1 content-start gap-4 overflow-y-auto pr-0.5"
            >
              <div>
                <Label className="flex items-center gap-1.5 text-xs">
                  <FileAudio className="size-3.5" aria-hidden /> 1 · Voice-over
                </Label>
                <input
                  ref={audioInput}
                  type="file"
                  accept={Object.keys(AUDIO_MIME_EXT).join(",")}
                  className="hidden"
                  onChange={(e) => {
                    pickAudio(e.target.files?.[0]);
                    e.target.value = "";
                  }}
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
                          release(audio.url);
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
                    <Upload className="size-4" aria-hidden /> Upload voice-over (max 20 min · 100
                    MB)
                  </button>
                )}
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <Label htmlFor="editor-style" className="flex items-center gap-1.5 text-xs">
                    <Clapperboard className="size-3.5" aria-hidden /> 2 · Editing style
                  </Label>
                  <Select value={style} onValueChange={(value) => setStyle(value as EditorStyleId)}>
                    <SelectTrigger id="editor-style" className={cn(selectClass, "mt-1.5")}>
                      <SelectValue placeholder="Choose a style" />
                    </SelectTrigger>
                    <SelectContent>
                      {EDITOR_STYLES.map((s) => (
                        <SelectItem key={s.id} value={s.id}>
                          {s.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  {style === "custom" ? (
                    <Input
                      aria-label="Custom style"
                      placeholder="Describe your style…"
                      value={customStyle}
                      onChange={(e) => setCustomStyle(e.target.value)}
                      maxLength={500}
                      dir="auto"
                      className="mt-2 leading-loose"
                    />
                  ) : (
                    <p className="mt-1 text-xs text-muted-foreground">{styleHint}</p>
                  )}
                </div>
                <div>
                  <Label htmlFor="editor-ratio" className="text-xs">
                    Aspect ratio
                  </Label>
                  <Select value={ratio} onValueChange={(value) => setRatio(value as EditorRatioId)}>
                    <SelectTrigger id="editor-ratio" className={cn(selectClass, "mt-1.5")}>
                      <SelectValue placeholder="Choose an aspect ratio" />
                    </SelectTrigger>
                    <SelectContent>
                      {EDITOR_RATIOS.map((r) => (
                        <SelectItem key={r.id} value={r.id}>
                          {r.label} · {r.hint}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>

              <div>
                <Label className="flex items-center gap-1.5 text-xs">
                  <Palette className="size-3.5" aria-hidden /> 3 · Brand kit (optional)
                </Label>
                <input
                  ref={logoInput}
                  type="file"
                  accept={Object.keys(IMAGE_MIME_EXT).join(",")}
                  className="hidden"
                  onChange={(e) => {
                    pickLogo(e.target.files?.[0]);
                    e.target.value = "";
                  }}
                />
                <input
                  ref={refsInput}
                  type="file"
                  accept={Object.keys(IMAGE_MIME_EXT).join(",")}
                  multiple
                  className="hidden"
                  onChange={(e) => {
                    pickReferences(e.target.files);
                    e.target.value = "";
                  }}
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
                  {logo && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label="Remove logo"
                      onClick={() => {
                        release(logo.url);
                        setLogo(null);
                      }}
                    >
                      <Trash2 />
                    </Button>
                  )}
                  <button
                    type="button"
                    disabled={references.length >= MAX_REFERENCES}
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
                          release(ref.url);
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
                  <div className="flex flex-wrap gap-1" aria-label="Brand colour presets">
                    {BRAND_COLORS.map((color) => (
                      <button
                        key={color}
                        type="button"
                        aria-label={`Use brand colour ${color}`}
                        aria-pressed={brandColor.toLowerCase() === color}
                        onClick={() => setBrandColor(color)}
                        className={cn(
                          "size-6 rounded-full border-2 border-background ring-1 ring-border",
                          brandColor.toLowerCase() === color && "ring-2 ring-primary",
                        )}
                        style={{ backgroundColor: color }}
                      />
                    ))}
                  </div>
                </div>
                <p className="mt-2 text-xs text-muted-foreground">
                  The logo appears on the video. Brand colour highlights on-screen text. References
                  are for storyboard review only.
                </p>
              </div>
            </fieldset>

            <div className="mt-3 flex shrink-0 items-center gap-3 border-t border-border pt-3">
              <p className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
                {audio
                  ? `${formatDuration(audio.duration)} · ${editorStyleLabel(style)} · ${ratio}${logo ? " · logo" : ""}${references.length ? ` · ${references.length} refs` : ""}`
                  : "Add a voice-over to start."}
              </p>
              <Button
                type="button"
                disabled={!canUpload}
                onClick={() => void saveProject()}
                className="shrink-0"
              >
                <Upload className="size-4" aria-hidden />{" "}
                {saving ? "Uploading…" : "Save project & upload"}
              </Button>
            </div>
            {uploadProgress !== null ? (
              <LoadingProgress
                value={uploadProgress}
                label="Uploading files"
                size="sm"
                className="mt-2"
              />
            ) : null}
          </div>
        ) : null}

        {panel === "projects" ? (
          <div className="min-h-0 flex-1 overflow-y-auto">
            {projects.isPending ? (
              <p role="status">Loading projects…</p>
            ) : projects.isError ? (
              <Button variant="outline" onClick={() => void projects.refetch()}>
                Could not load projects · Retry
              </Button>
            ) : projects.data?.projects.length ? (
              <ul className="grid grid-cols-1 content-start gap-2 sm:grid-cols-2">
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
                        : ""} · {projectStatusLabel(project.status)}
                    </p>
                    <div className="mt-2 flex flex-wrap gap-2">
                      {project.status === "uploaded" && projects.data.analysisConfigured ? (
                        <Button
                          type="button"
                          size="sm"
                          disabled={!!action || saving || !projects.data.analysisConfigured}
                          onClick={() => void analyze(project.id)}
                        >
                          <Sparkles className="size-4" aria-hidden /> Analyze
                        </Button>
                      ) : null}
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={!!action || saving}
                        onClick={() => openProject(project.id)}
                      >
                        <ListVideo className="size-4" aria-hidden />
                        {project.status === "done"
                          ? "View & download"
                          : project.status === "storyboard"
                            ? "Storyboard"
                            : working(project.status)
                              ? "View progress"
                              : "Open project"}
                      </Button>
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
            {!openProjectId ? (
              <div className="space-y-3 text-sm text-muted-foreground">
                <p>Choose a project to view or edit its storyboard.</p>
                <Button variant="outline" onClick={() => setPanel("projects")}>
                  View projects
                </Button>
              </div>
            ) : detail.isPending ? (
              <p role="status">Loading project…</p>
            ) : !detail.data ? (
              <Button variant="outline" onClick={() => void detail.refetch()}>
                Project unavailable · Retry
              </Button>
            ) : (
              <div
                key={detail.data.id}
                className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto"
              >
                <WorkbenchHealthBar
                  title={detail.data.title}
                  ready={detail.data.scenes?.done ?? 0}
                  total={boardDraft?.scenes.length ?? 0}
                  refunded={
                    detail.data.sceneItems?.filter((item) => item.status === "failed").length ?? 0
                  }
                  canceled={
                    detail.data.sceneItems?.filter(
                      (item) => item.status === "canceled" || item.status === "cancelled",
                    ).length ?? 0
                  }
                  loading={(detail.data.scenes?.active ?? 0) + (detail.data.scenes?.review ?? 0)}
                  startingRender={action === "render"}
                  renderProgress={detail.data.renderProgress ?? null}
                  status={detail.data.status}
                  createdAt={detail.data.createdAt}
                  updatedAt={detail.data.updatedAt}
                  locked={locked || dirty}
                  completed={detail.data.status === "done"}
                  onRender={() => void runAction("render")}
                >
                  <span role="status" className="hidden text-xs text-muted-foreground sm:inline">
                    {action === "assist"
                      ? "AI Assist is working…"
                      : dirty
                        ? "Unsaved edits"
                        : projectStatusLabel(detail.data.status)}
                  </span>
                  {(boardDraft || dirty) && (
                    <Button
                      size="sm"
                      disabled={locked || !dirty}
                      onClick={() => void runAction("save")}
                    >
                      <Check aria-hidden />
                      {action === "save" ? "Saving…" : "Save changes"}
                    </Button>
                  )}
                </WorkbenchHealthBar>
                <div className="shrink-0 rounded-lg border border-border bg-card px-3 py-2">
                  <ol className="grid grid-cols-4 gap-1 sm:gap-2" aria-label="Editor progress">
                    {PIPELINE_STEPS.map((step, index) => {
                      const current = pipelineStep(
                        data!.status,
                        !!data!.storyboard,
                        !!data!.scenes?.ready,
                      );
                      const complete = current > index + 1 || (current === 4 && index === 3);
                      const active = current === index + 1;
                      return (
                        <li key={step} className="min-w-0 text-center text-[10px] sm:text-xs">
                          <div
                            className={cn(
                              "mx-auto mb-1 flex size-6 items-center justify-center rounded-full border text-[11px]",
                              complete || active
                                ? "border-primary bg-primary text-primary-foreground"
                                : "border-border text-muted-foreground",
                            )}
                          >
                            {complete ? <Check className="size-3" aria-hidden /> : index + 1}
                          </div>
                          <span
                            className={cn(
                              "block truncate",
                              active && "font-medium text-foreground",
                            )}
                          >
                            {step}
                          </span>
                        </li>
                      );
                    })}
                  </ol>
                  {data!.status === "generating" && data!.scenes ? (
                    <LoadingProgress
                      value={batchPercent(data!.scenes.done, data!.scenes.total)}
                      label="Generating scenes"
                      className="mt-2"
                    />
                  ) : null}
                </div>
                {!boardDraft &&
                  ["uploaded", "failed"].includes(detail.data.status) &&
                  (projects.data?.analysisConfigured ? (
                    <Button
                      className="self-start"
                      disabled={locked || dirty}
                      onClick={() => void analyze(detail.data!.id)}
                    >
                      {action === "analyze"
                        ? "Starting…"
                        : detail.data.status === "failed"
                          ? "Retry analysis"
                          : "Analyze"}
                    </Button>
                  ) : (
                    <p className="text-sm text-muted-foreground">
                      Analysis is currently unavailable.
                    </p>
                  ))}
                {dirty && draft.revision !== detail.data.revision && (
                  <div role="alert" className="text-sm text-muted-foreground">
                    This project changed. Copy any edits you want to keep before reloading.
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => setConfirmation({ kind: "reload" })}
                    >
                      Reload storyboard
                    </Button>
                  </div>
                )}
                {detail.data.status === "failed" && (
                  <p className="text-sm text-destructive">
                    {detail.data.errorMessage ===
                    "Insufficient credits. Top up and retry missing scenes."
                      ? detail.data.errorMessage
                      : "Could not complete. Please try again."}
                  </p>
                )}
                <Tabs defaultValue="Scenes" className="space-y-3">
                  <TabsList aria-label="Workbench" className="grid w-full grid-cols-4 lg:hidden">
                    {(["Scenes", "Assets", "Script", "Render"] as const).map((tab) => (
                      <TabsTrigger key={tab} value={tab} className="px-1 text-xs">
                        {tab}
                      </TabsTrigger>
                    ))}
                  </TabsList>
                  <TabsContent
                    value="Render"
                    forceMount
                    className="data-[state=inactive]:hidden lg:data-[state=inactive]:block"
                  >
                    {boardDraft ? (
                      <div className="flex shrink-0 flex-wrap items-center gap-2 rounded-lg border border-border bg-card px-3 py-2">
                        <Button
                          className="lg:hidden"
                          size="sm"
                          variant={detail.data.status === "done" ? "outline" : "default"}
                          disabled={locked || dirty || !detail.data.scenes?.ready}
                          onClick={() => void runAction("render")}
                        >
                          {detail.data.status === "rendering" || action === "render"
                            ? "Rendering…"
                            : detail.data.status === "done"
                              ? "Re-render MP4"
                              : detail.data.status === "failed" && detail.data.scenes?.ready
                                ? "Retry Render MP4"
                                : "Render MP4"}
                        </Button>
                        {detail.data.downloadUrl && (
                          <Button size="sm" asChild>
                            <a href={detail.data.downloadUrl}>
                              <Download aria-hidden />
                              {detail.data.status === "done" && !dirty && action !== "render"
                                ? "Download MP4"
                                : "Previous MP4"}
                            </a>
                          </Button>
                        )}
                        {detail.data.quote && (
                          <>
                            <Select
                              value={sceneMode}
                              onValueChange={(value) => setMode(value as "image" | "video")}
                              disabled={locked}
                            >
                              <SelectTrigger aria-label="Scene type" className="h-9 max-w-full">
                                <SelectValue placeholder="Scene type" />
                              </SelectTrigger>
                              <SelectContent>
                                {(["image", "video"] as const).map((kind) => {
                                  const q = data?.quote?.[kind];
                                  return (
                                    <SelectItem key={kind} value={kind} disabled={!q}>
                                      {kind === "image" ? "Image + motion" : "AI video clips"} ·{" "}
                                      {q ? q.credits + " credits" : "Unavailable"}
                                    </SelectItem>
                                  );
                                })}
                              </SelectContent>
                            </Select>
                            <Button
                              size="sm"
                              variant={detail.data.scenes?.ready ? "outline" : "default"}
                              disabled={!offer || locked}
                              onClick={() => void runAction("generate")}
                            >
                              <Sparkles aria-hidden />
                              {action === "generate"
                                ? "Starting…"
                                : detail.data.scenes?.ready
                                  ? "Regenerate scenes"
                                  : offer && offer.count < boardDraft.scenes.length
                                    ? "Generate missing scenes"
                                    : "Generate scenes"}
                            </Button>
                          </>
                        )}
                        {!locked && !offer && (
                          <Button variant="outline" size="sm" onClick={() => void detail.refetch()}>
                            Refresh scene pricing
                          </Button>
                        )}
                        {detail.data.scenes?.done ? (
                          <p className="w-full text-xs text-muted-foreground">
                            Rendering reuses existing visuals. Regenerate beats to apply new prompts
                            or assets.
                          </p>
                        ) : null}
                      </div>
                    ) : (
                      <p className="text-sm text-muted-foreground lg:hidden">
                        Analyze your voice-over before generating scenes.
                      </p>
                    )}
                  </TabsContent>
                  <div className="grid min-w-0 gap-3 lg:grid-cols-[minmax(16rem,32%)_minmax(0,1fr)] lg:gap-5">
                    <div className="min-w-0 space-y-3">
                      <TabsContent
                        value="Assets"
                        forceMount
                        className="m-0 data-[state=inactive]:hidden lg:data-[state=inactive]:block"
                      >
                        <AssetBiblePanel
                          assets={assets}
                          onChange={editAssets}
                          locked={locked}
                          onUploading={(busy) => setAction(busy ? "reference" : null)}
                          canExtract={!!capabilities?.extractAssets}
                          onExtract={() => void assist("extract")}
                        />
                      </TabsContent>
                      <TabsContent
                        value="Script"
                        forceMount
                        className="m-0 data-[state=inactive]:hidden lg:data-[state=inactive]:block"
                      >
                        <ScriptBriefPanel
                          value={scriptDraft}
                          locked={locked}
                          canPlan={!!capabilities?.planFromScript}
                          onPlan={() => void assist("plan")}
                          onChange={(scriptDraft) => editDraft({ scriptDraft })}
                        />
                      </TabsContent>
                    </div>
                    <TabsContent
                      value="Scenes"
                      forceMount
                      className="m-0 min-w-0 data-[state=inactive]:hidden lg:data-[state=inactive]:block"
                    >
                      {boardDraft ? (
                        <fieldset
                          disabled={locked}
                          className="grid min-w-0 shrink-0 grid-cols-1 content-start gap-3 pr-0.5"
                        >
                          {detail.data.referenceUrls?.length ? (
                            <details className="text-sm">
                              <summary className="cursor-pointer">
                                Brand references ({detail.data.referenceUrls.length})
                              </summary>
                              <div className="mt-2 flex flex-wrap gap-2">
                                {detail.data.referenceUrls.map((url, i) => (
                                  <a key={i} href={url} target="_blank" rel="noreferrer">
                                    <img
                                      className="size-16 rounded-md object-contain"
                                      src={url}
                                      loading="lazy"
                                      alt={`Reference ${i + 1}`}
                                    />
                                  </a>
                                ))}
                              </div>
                            </details>
                          ) : null}
                          {boardDraft.summary ? (
                            <p dir="auto" className="text-sm leading-loose text-muted-foreground">
                              {boardDraft.summary}
                            </p>
                          ) : null}
                          {boardDraft.scenes.map((scene, i) => (
                            <BeatCard
                              key={i}
                              index={i}
                              scene={scene}
                              item={data?.sceneItems?.[i]}
                              assets={assets}
                              locked={locked}
                              canPolish={!!capabilities?.polishPrompt}
                              onPolish={() => void assist("polish", i)}
                              credits={
                                data?.sceneItems?.[i]?.jobId || data?.sceneMode
                                  ? regenerationOffer?.singleCredits
                                  : undefined
                              }
                              onRegenerate={() => void runAction("regenerate", false, i)}
                              nowMs={progressNowMs}
                              onChange={(changed) =>
                                editDraft({
                                  board: {
                                    ...boardDraft,
                                    scenes: boardDraft.scenes.map((current, j) =>
                                      i === j ? changed : current,
                                    ),
                                  },
                                })
                              }
                            />
                          ))}
                        </fieldset>
                      ) : (
                        <p className="text-sm text-muted-foreground">
                          Your beats will appear here after analysis.
                        </p>
                      )}
                    </TabsContent>
                  </div>
                </Tabs>
              </div>
            )}
          </div>
        ) : null}
      </section>
      <AlertDialog
        open={confirmation !== null}
        onOpenChange={(open) => !open && setConfirmation(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {confirmation?.kind === "reload"
                ? "Reload the latest storyboard?"
                : confirmation?.kind === "regenerate-all"
                  ? "Regenerate all scenes?"
                  : "Discard unsaved edits?"}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {confirmation?.kind === "regenerate-all"
                ? `This replaces the current scenes and reserves ${offer?.credits ?? 0} credits.`
                : "Your unsaved beats, assets and script edits will be discarded."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={confirmCurrentAction}>
              {confirmation?.kind === "regenerate-all" ? "Regenerate" : "Continue"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
