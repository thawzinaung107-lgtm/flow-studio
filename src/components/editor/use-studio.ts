import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  analyzeEditorProjectFn,
  editorLlmExtractAssetsFn,
  editorLlmPolishSceneFn,
  generateEditorScenesFn,
  generateHarnessPlanFn,
  generateProjectBgmFn,
  generateProjectVoiceoverFn,
  getEditorProjectFn,
  regenerateEditorSceneFn,
  renderEditorProjectFn,
  saveEditorAssetsFn,
  saveEditorStoryboardFn,
  updateProjectAudioMixFn,
} from "@/lib/editor.functions";
import type { EditorAsset, Storyboard } from "@/lib/editor-storyboard";
import { musicSettings } from "@/lib/editor-audio";
import type { HarnessMode, Stage } from "./studio-types";
import { initialSetup, type Setup } from "./stage-setup";
import {
  applyText,
  audioDraft,
  voicePreferences,
  check,
  create,
  outline,
  upload,
  type Detail,
  selectedModelOffer,
} from "./studio-actions";
export const resumeKey = "flow:editor:active-render";
export const load = async (projectId: string) => {
  const p = await getEditorProjectFn({ data: { projectId } });
  if (!p) throw new Error("project");
  return p;
};
const active = (status: string) =>
  ["queued", "analyzing", "generating", "rendering"].includes(status);
function initialStage(p: Detail | null): Stage {
  if (p?.status === "rendering" || p?.status === "done") return "export";
  if (p?.status === "generating" || p?.sceneItems?.some((i) => i.jobId)) return "produce";
  return p?.storyboard || (p && active(p.status)) ? "storyboard" : "setup";
}
export function useStudio(initial: Detail | null) {
  const client = useQueryClient();
  const [data, setData] = useState(initial);
  const [stage, setStage] = useState(() => initialStage(initial));
  const [drawer, show] = useState<"projects" | "assets" | "preview" | "audio" | null>(null);
  const [mode, changeMode] = useState<"image" | "video">(initial?.sceneMode ?? "image");
  const [selectedModelKey, selectModel] = useState<string | undefined>();
  const modelKey = selectedModelOffer(data?.quote?.[mode], selectedModelKey)?.modelKey;
  useEffect(() => {
    selectModel(modelKey);
  }, [modelKey]);
  function setMode(next: "image" | "video") {
    if (next !== mode) selectModel(undefined);
    changeMode(next);
  }
  function setModelKey(key: string) {
    selectModel(selectedModelOffer(data?.quote?.[mode], key)?.modelKey);
  }
  const [voice, setVoice] = useState<HarnessMode>(
    initial?.voiceoverMode ?? (initial ? "upload" : "ai"),
  );
  const [music, setMusic] = useState<HarnessMode>(initial?.bgmMode ?? (initial ? "off" : "ai"));
  const [setup, setSetup] = useState<Setup>(() => ({
    ...initialSetup,
    voiceId: initial?.voiceId ?? "",
    language: initial?.conceptLanguage ?? (initial?.languageCode === "my" ? "my" : "en"),
    spokenLanguage:
      initial?.followConcept === false ||
      (initial?.languageCode !== undefined && !["my", "en"].includes(initial.languageCode))
        ? (initial.languageCode ?? null)
        : null,
    voiceSettings: { ...initialSetup.voiceSettings, ...initial?.voiceSettings },
    mode: initial?.musicSettings?.mode ?? "simple",
    title: initial?.musicSettings?.title ?? "",
    tags: initial?.musicSettings?.tags ?? "",
    negativeTags: initial?.musicSettings?.negativeTags ?? "",
    lyrics: initial?.musicSettings?.lyrics ?? "",
    topic: initial?.topicPrompt ?? "",
    shots: initial?.storyboard?.scenes.map((s) => s.visualPrompt).join("\n") ?? "",
    script: initial?.scriptDraft ?? "",
    prompt: initial?.bgmPrompt ?? "",
    instrumental: initial?.instrumental ?? true,
    seconds: initial?.storyboard?.scenes.at(-1)?.end ?? 30,
  }));
  const [draft, board] = useState<Storyboard | null>(null);
  const [cast, assets] = useState<EditorAsset[] | null>(null);
  const [pending, setPending] = useState("");
  const lock = useRef(false);
  const [progress, percent] = useState<number | null>(null);
  const status = data?.status ?? "new";
  const working = active(status);
  const busy = !!pending || working;
  const dirty = !!(draft || cast);
  const project = {
    ...data,
    id: data?.id ?? "",
    title: data?.title ?? "New project",
    aspectRatio: data?.aspectRatio ?? setup.ratio,
    status,
    voiceoverMode: voice,
    bgmMode: music,
    bgmPrompt: setup.prompt,
    bgmVolumeDb: data?.bgmVolumeDb ?? setup.volume ?? (voice === "off" ? -4 : -22),
    assets: cast ?? data?.assets ?? [],
    storyboard: draft ?? data?.storyboard ?? null,
    audioUrl: data?.audioPath ?? null,
    bgmUrl: data?.bgmPath ?? null,
    logoEnabled: data?.logoOverlay ?? false,
  };
  const id = data?.id;
  useEffect(() => {
    if (!id) return;
    try {
      if (status === "rendering") sessionStorage.setItem(resumeKey, id);
      else if (sessionStorage.getItem(resumeKey) === id) sessionStorage.removeItem(resumeKey);
    } catch {
      /* storage disabled */
    }
  }, [id, status]);
  useEffect(() => {
    if (!id) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const next = await load(id);
        if (!stopped && !lock.current && !dirty) setData(next);
      } catch {
        /* Retry transient failures without replacing the last snapshot. */
      } finally {
        if (!stopped) timer = setTimeout(poll, working ? 2500 : 480000);
      }
    };
    timer = setTimeout(poll, working ? 2500 : 480000);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [id, working, dirty, status]);
  async function refresh(projectId: string) {
    const next = await load(projectId);
    setData(next);
    void client.invalidateQueries({ queryKey: ["editor-projects"] });
    return next;
  }
  function run(task: () => Promise<void>, label = "Saving") {
    if (lock.current || working) return;
    lock.current = true;
    setPending(label);
    void task()
      .catch(() => {
        toast.error("Could not complete that action. Check your project and try again.");
        if (id) void refresh(id).catch(() => {});
      })
      .finally(() => {
        lock.current = false;
        percent(null);
        setPending("");
      });
  }
  async function ensure(audio?: File) {
    if (data) return data;
    if (voice === "upload" && !audio) throw new Error("audio");
    const newId = await create(setup, voice, music, percent, audio);
    return refresh(newId);
  }
  type Mix = Partial<
    Pick<
      Detail,
      "bgmVolumeDb" | "subtitles" | "logoOverlay" | "brandColor" | "voiceoverMode" | "bgmMode"
    >
  >;
  async function persist(p: Detail, patch: Mix = {}) {
    const result = await updateProjectAudioMixFn({
      data: {
        projectId: p.id,
        revision: p.revision,
        voiceoverMode: voice,
        bgmMode: music,
        bgmVolumeDb: project.bgmVolumeDb,
        topicPrompt: setup.topic,
        targetSeconds: !p.storyboard && voice === "off" ? setup.seconds : undefined,
        ...audioDraft(setup),
        ...patch,
        brandColor: patch.brandColor ?? undefined,
      },
    });
    check(result);
    return { ...p, revision: result.revision };
  }
  function mix(patch: Mix) {
    run(async () => {
      const p = await ensure();
      await persist(p, patch);
      await refresh(p.id);
    });
  }
  function modes(v: HarnessMode, b: HarnessMode) {
    if (!data) {
      setVoice(v);
      setMusic(b);
      return;
    }
    run(async () => {
      await persist(data, {
        voiceoverMode: v,
        bgmMode: b,
        bgmVolumeDb: v === voice ? data.bgmVolumeDb : v === "off" ? -4 : -22,
      });
      await refresh(data.id);
      setVoice(v);
      setMusic(b);
    });
  }
  function edit(patch: Partial<Setup>) {
    setSetup((s) => ({ ...s, ...patch }));
  }
  function plan() {
    run(async () => {
      const r = await generateHarnessPlanFn({
        data: {
          topic: setup.topic,
          language: setup.language,
          targetSeconds: setup.seconds,
          style: data?.style ?? setup.style,
          voiceoverMode: voice,
          bgmMode: music,
        },
      });
      check(r);
      const next = outline(r);
      board(next);
      edit({
        script: r.script ?? "",
        shots: next.scenes.map((s) => s.visualPrompt).join("\n"),
        prompt: r.bgmPrompt?.slice(0, 300) ?? "",
      });
    }, "Planning");
  }
  function file(kind: "voice-over" | "bgm" | "logo", f: File) {
    run(async () => {
      const firstVoice = kind === "voice-over" && !data;
      const p = await ensure(firstVoice ? f : undefined);
      if (!firstVoice) await upload(p, kind, f, percent);
      else await persist(p);
      if (kind === "bgm") setMusic("upload");
      await refresh(p.id);
    }, "Uploading");
  }
  function speak() {
    if (!setup.script.trim()) {
      toast.error("Add a script in Setup first.");
      return;
    }
    run(async () => {
      const p = await ensure();
      check(
        await generateProjectVoiceoverFn({
          data: {
            projectId: p.id,
            script: setup.script,
            ...voicePreferences(setup),
          },
        }),
      );
      await refresh(p.id);
    }, "Generating voiceover");
  }
  function score() {
    run(async () => {
      const options = musicSettings(setup.instrumental, setup);
      const prompt = setup.prompt.trim() || options.tags?.trim() || "Gentle background music";
      const p = await ensure();
      check(
        await generateProjectBgmFn({
          data: { projectId: p.id, prompt, instrumental: setup.instrumental, ...options },
        }),
      );
      if (!setup.prompt.trim()) edit({ prompt });
      await refresh(p.id);
    }, "Generating music");
  }
  async function save(p: Detail, next: Storyboard | null, saveAssets: boolean) {
    let revision = p.revision;
    const projectId = p.id;
    if (saveAssets) {
      const r = await saveEditorAssetsFn({
        data: { projectId, revision, assets: project.assets, scriptDraft: setup.script || null },
      });
      check(r);
      revision = r.revision;
    }
    if (next) {
      check(
        await saveEditorStoryboardFn({
          data: { projectId, revision, storyboard: next, studio: true },
        }),
      );
    }
    await refresh(projectId);
    if (next) {
      board(null);
      edit({
        shots: next.scenes.map((s) => s.visualPrompt).join("\n"),
        seconds: next.scenes.at(-1)?.end ?? setup.seconds,
      });
    }
    if (saveAssets) assets(null);
  }
  function next() {
    if (voice === "upload" && !data?.audioPath) {
      toast.error("Choose a voiceover file first.");
      return;
    }
    run(async () => {
      const p = await persist(await ensure());
      const existing = project.storyboard;
      const nextBoard =
        draft || setup.shots || (setup.script !== data?.scriptDraft && !!setup.script)
          ? applyText(existing, setup, voice === "off")
          : existing;
      if (nextBoard) {
        await save(p, nextBoard === data?.storyboard ? null : nextBoard, true);
      } else {
        if (voice === "ai" && !p.audioPath) {
          await refresh(p.id);
          toast.error("Generate a plan or a voiceover first.");
          return;
        }
        check(await analyzeEditorProjectFn({ data: { projectId: p.id } }));
        await refresh(p.id);
      }
      setStage("storyboard");
    });
  }
  function extract() {
    run(async () => {
      const r = await editorLlmExtractAssetsFn({
        data: {
          script:
            setup.script ||
            setup.shots ||
            project.storyboard?.scenes
              .map((s) => s.visualPrompt)
              .join("\n")
              .slice(0, 20000) ||
            setup.topic,
          transcript:
            data?.transcript?.segments
              .map((s) => s.text)
              .join(" ")
              .slice(0, 120000) ?? "",
          style: data?.style ?? setup.style,
        },
      });
      check(r);
      assets(
        [...project.assets, ...r.assets.map((a) => ({ ...a, id: crypto.randomUUID() }))].slice(
          0,
          100,
        ),
      );
      show("assets");
    }, "Extracting cast");
  }
  function polish(i: number) {
    const b = project.storyboard;
    const scene = b?.scenes[i];
    if (!b || !scene) return;
    run(async () => {
      const r = await editorLlmPolishSceneFn({
        data: { scene, assets: project.assets, style: data?.style ?? setup.style },
      });
      check(r);
      board({
        ...b,
        scenes: b.scenes.map((s, n) =>
          n === i ? { ...s, visualPrompt: r.visualPrompt, motion: r.motion ?? s.motion } : s,
        ),
      });
    }, "Polishing scene");
  }
  function saveBoard() {
    run(async () => {
      await save(await ensure(), project.storyboard, !!cast);
    });
  }
  function approve() {
    const offer = selectedModelOffer(data?.quote?.[mode], modelKey);
    if (!data || !offer || dirty || !project.storyboard) {
      toast.error("Save your storyboard and review the current estimate first.");
      return;
    }
    run(async () => {
      check(
        await generateEditorScenesFn({
          data: {
            projectId: data.id,
            revision: data.revision,
            expected: offer.credits,
            mode,
            ...(offer.modelKey ? { modelKey: offer.modelKey } : {}),
          },
        }),
      );
      setStage("produce");
      await refresh(data.id);
    }, "Starting production");
  }
  function regenerate(sceneIndex: number) {
    const modeOffer = data?.sceneMode ? data.quote?.[data.sceneMode] : null;
    // Regeneration stays on the production model, never the storyboard selector.
    // Old quote mocks/responses have only the top-level price.
    const offer = modeOffer?.models
      ? modeOffer.models.find((model) => model.modelKey === data?.sceneModelKey)
      : modeOffer;
    if (!data || !offer || dirty) {
      toast.error("Save edits and check scene availability first.");
      return;
    }
    if (!window.confirm(`Regenerate scene ${sceneIndex + 1} for ${offer.singleCredits} credits?`))
      return;
    run(async () => {
      check(
        await regenerateEditorSceneFn({
          data: {
            projectId: data.id,
            revision: data.revision,
            sceneIndex,
            expected: offer.singleCredits,
          },
        }),
      );
      await refresh(data.id);
    }, "Regenerating scene");
  }
  function render() {
    if (!data?.scenes?.ready || dirty) {
      toast.error("Save edits and finish producing all scenes first.");
      return;
    }
    if ((voice !== "off" && !data.audioPath) || (music !== "off" && !data.bgmPath)) {
      toast.error("Finish the active audio tracks or switch them off before rendering.");
      show("audio");
      return;
    }
    run(async () => {
      check(await renderEditorProjectFn({ data: { projectId: data.id, revision: data.revision } }));
      setData({ ...data, status: "rendering", renderProgress: null });
      await refresh(data.id);
    }, "Rendering");
  }
  const overlays = {
    project,
    busy,
    onSubtitles: (subtitles: boolean) => mix({ subtitles }),
    onLogo: (logoOverlay: boolean) => mix({ logoOverlay }),
    onBrandColor: (brandColor: string) => mix({ brandColor }),
    onLogoUpload: (f: File) => file("logo", f),
  };
  const primary = {
    setup: next,
    storyboard: dirty ? saveBoard : approve,
    produce: () => setStage("export"),
    export: render,
  }[stage];
  const label = {
    setup: "Next: Storyboard →",
    storyboard: dirty ? "Save Storyboard" : "Approve & Produce →",
    produce: "Continue to Export →",
    export: "Render 1080p MP4",
  }[stage];
  return {
    data,
    stage,
    setStage: (target: Stage) => {
      if (target === "storyboard" && stage === "setup" && !working) {
        next();
        return;
      }
      if (target === "setup" && project.storyboard)
        edit({ shots: project.storyboard.scenes.map((s) => s.visualPrompt).join("\n") });
      setStage(target);
    },
    drawer,
    show,
    mode,
    setMode,
    modelKey,
    setModelKey,
    setup,
    edit,
    project,
    voice,
    music,
    modes,
    board: (next: Storyboard) => {
      board(next);
      edit({ shots: next.scenes.map((s) => s.visualPrompt).join("\n") });
    },
    assets,
    dirty,
    busy,
    pending,
    progress,
    plan,
    next,
    file,
    speak,
    score,
    polish,
    extract,
    saveBoard,
    approve,
    regenerate,
    render,
    overlays,
    primary,
    label,
    volume: (bgmVolumeDb: number) => (data ? mix({ bgmVolumeDb }) : edit({ volume: bgmVolumeDb })),
    saveCast: () =>
      run(async () => {
        await save(await ensure(), null, true);
        show(null);
      }),
  };
}
