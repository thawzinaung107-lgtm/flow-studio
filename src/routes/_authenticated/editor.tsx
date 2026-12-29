import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { RouteError } from "@/components/states";
import { listEditorProjectsFn, getEditorProjectFn, createHarnessProjectFn, generateHarnessPlanFn, generateProjectVoiceoverFn, generateProjectBgmFn, updateProjectAudioMixFn, renderEditorProjectFn } from "@/lib/editor.functions";
import { StudioTopBar } from "@/components/editor/studio-top-bar";
import { ProjectsDrawer } from "@/components/editor/projects-drawer";
import { AssetBibleDrawer } from "@/components/editor/asset-bible-drawer";
import { AudioMixDrawer } from "@/components/editor/audio-mix-drawer";
import { PreviewDrawer } from "@/components/editor/preview-drawer";
import { StageSetup } from "@/components/editor/stage-setup";
import { StageStoryboard } from "@/components/editor/stage-storyboard";
import { StageProduce } from "@/components/editor/stage-produce";
import { StageExport } from "@/components/editor/stage-export";
import { MobileActionBar } from "@/components/editor/mobile-action-bar";
import { LegacyEditor } from "@/components/editor/legacy-editor";
import type { HarnessMode, HarnessProject, Stage } from "@/components/editor/studio-types";
import { EDITOR_STYLE_IDS } from "@/lib/editor";

export const Route = createFileRoute("/_authenticated/editor")({ head: () => ({ meta: [{ title: "Core Harness Studio · Scene Flow" }, { name: "robots", content: "noindex" }] }), errorComponent: RouteError, component: Editor });
function Editor() {
  const [legacy, setLegacy] = useState(false);
  const [stage, setStage] = useState<Stage>("setup");
  const [projectId, setProjectId] = useState<string | null>(null);
  const [projectsOpen, setProjectsOpen] = useState(false);
  const [assetsOpen, setAssetsOpen] = useState(false);
  const [audioOpen, setAudioOpen] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [voiceoverMode, setVoiceoverMode] = useState<HarnessMode>("ai");
  const [bgmMode, setBgmMode] = useState<HarnessMode>("ai");
  const [volume, setVolume] = useState(-22);
  const queryClient = useQueryClient();
  const projects = useQuery({ queryKey: ["editor-projects"], queryFn: () => listEditorProjectsFn() });
  const detail = useQuery({ queryKey: ["editor-project", projectId], queryFn: () => getEditorProjectFn({ data: { projectId: projectId as string } }), enabled: !!projectId, refetchInterval: projectId ? 3000 : false });
  const project = detail.data as HarnessProject | null | undefined;
  const harness = typeof window !== "undefined" && new URLSearchParams(window.location.search).get("harness") === "1";
  if (!harness || legacy) return <LegacyEditor />;
  const refresh = async () => { await queryClient.invalidateQueries({ queryKey: ["editor-project", projectId] }); await queryClient.invalidateQueries({ queryKey: ["editor-projects"] }); };
  const safeError = () => toast.error("That action could not be completed. Please try again.");
  async function createProject() { try { const result = await createHarnessProjectFn({ data: { style: EDITOR_STYLE_IDS[0], aspectRatio: "9:16", voiceoverMode, bgmMode } }); if (!result.ok) throw new Error("create"); setProjectId(result.projectId); setStage("setup"); await refresh(); setProjectsOpen(false); } catch { safeError(); } }
  async function plan(topic: string) {
    if (!topic.trim()) {
      toast.error("Add a topic first.");
      return;
    }
    try {
      const result = await generateHarnessPlanFn({ data: { topic, language: "en", targetSeconds: 30, style: "professional motion", voiceoverMode, bgmMode } });
      if (!result.ok) throw new Error("plan");
      if (!projectId) await createProject();
      await refresh();
      setStage("storyboard");
    } catch { safeError(); }
  }
  async function updateModes(nextVoice = voiceoverMode, nextBgm = bgmMode) { setVoiceoverMode(nextVoice); setBgmMode(nextBgm); if (!projectId) return; try { const result = await updateProjectAudioMixFn({ data: { projectId, voiceoverMode: nextVoice, bgmMode: nextBgm, bgmVolumeDb: volume } }); if (!result.ok) throw new Error("mix"); await refresh(); } catch { safeError(); } }
  async function render() { if (!projectId || !project?.revision) return; try { const result = await renderEditorProjectFn({ data: { projectId, revision: project.revision } }); if (!result.ok) throw new Error("render"); await refresh(); } catch { safeError(); } }
  const current: HarnessProject = project ?? { id: projectId ?? "", title: "New project", status: "uploaded", voiceoverMode, bgmMode, aspectRatio: "9:16", assets: [], storyboard: null, sceneItems: [] };
  const next = () => setStage(stage === "setup" ? "storyboard" : stage === "storyboard" ? "produce" : "export");
  return <div className="min-h-screen bg-[#0b0d10] pb-16 text-[#f3f5f7]"><StudioTopBar stage={stage} onStage={setStage} onProjects={() => setProjectsOpen(true)} onAssets={() => setAssetsOpen(true)} onNext={next} /><main>{stage === "setup" && <StageSetup project={current} voiceoverMode={voiceoverMode} bgmMode={bgmMode} onVoiceover={m => void updateModes(m, bgmMode)} onBgm={m => void updateModes(voiceoverMode, m)} onPlan={topic => void plan(topic)} onNext={next} />}{stage === "storyboard" && <StageStoryboard project={current} onExtract={() => setAssetsOpen(true)} onApprove={() => setStage("produce")} onPolish={() => toast.info("Scene polishing is ready after a saved plan.")} />}{stage === "produce" && <StageProduce project={current} onAssets={() => setAssetsOpen(true)} onAudio={() => setAudioOpen(true)} onPreview={() => setPreviewOpen(true)} onNext={() => setStage("export")} />}{stage === "export" && <StageExport project={current} onRender={() => void render()} />}</main><ProjectsDrawer open={projectsOpen} projects={(projects.data?.projects ?? []) as unknown as HarnessProject[]} activeId={projectId ?? undefined} onClose={() => setProjectsOpen(false)} onOpen={id => { setProjectId(id); setProjectsOpen(false); setStage("storyboard"); }} onNew={() => void createProject()} /><AssetBibleDrawer open={assetsOpen} assets={current.assets ?? []} onClose={() => setAssetsOpen(false)} /><AudioMixDrawer open={audioOpen} voiceoverMode={voiceoverMode} bgmMode={bgmMode} volume={volume} onClose={() => setAudioOpen(false)} onVolume={v => { setVolume(v); void updateModes(voiceoverMode, bgmMode); }} /><PreviewDrawer open={previewOpen} project={current} onClose={() => setPreviewOpen(false)} /><MobileActionBar onPreview={() => setPreviewOpen(true)} onPrimary={next} label={stage === "export" ? "Render 1080p MP4" : `Next: ${stage === "setup" ? "Storyboard" : stage === "storyboard" ? "Produce" : "Export"}`} /></div>;
}
