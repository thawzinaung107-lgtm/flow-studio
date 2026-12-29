import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { RouteError } from "@/components/states";
import { accountQuery } from "@/lib/queries";
import { listEditorProjectsFn } from "@/lib/editor.functions";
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
import { load, resumeKey, useStudio } from "@/components/editor/use-studio";
import type { Detail } from "@/components/editor/studio-actions";

export const Route = createFileRoute("/_authenticated/editor")({
  head: () => ({
    meta: [{ title: "Core Harness Studio · Scene Flow" }, { name: "robots", content: "noindex" }],
  }),
  errorComponent: RouteError,
  component: Editor,
});
function Editor() {
  const [classic, setClassic] = useState(false);
  const [selection, select] = useState({ id: "", key: 0 });
  useEffect(() => {
    try {
      const id = sessionStorage.getItem(resumeKey);
      if (id) select({ id, key: 1 });
    } catch {
      /* Storage is optional. */
    }
  }, []);
  const detail = useQuery({
    queryKey: ["studio-open", selection.id, selection.key],
    queryFn: () => load(selection.id),
    enabled: !!selection.id,
    retry: 1,
    gcTime: 0,
  });
  if (classic)
    return (
      <>
        <button className="m-2 text-xs" onClick={() => setClassic(false)}>
          Back to Studio
        </button>
        <LegacyEditor />
      </>
    );
  if (selection.id && !detail.data)
    return (
      <main className="p-4">
        {detail.isError ? (
          <button onClick={() => select({ id: "", key: selection.key + 1 })}>
            Could not open project. Return to Studio
          </button>
        ) : (
          "Opening project…"
        )}
      </main>
    );
  return (
    <Studio
      key={selection.key}
      initial={detail.data ?? null}
      open={(id) => select({ id, key: selection.key + 1 })}
      classic={() => setClassic(true)}
    />
  );
}
function Studio({
  initial,
  open,
  classic,
}: {
  initial: Detail | null;
  open: (id: string) => void;
  classic: () => void;
}) {
  const s = useStudio(initial);
  const { project, stage, show, busy, primary, label } = s;
  const projects = useQuery({
    queryKey: ["editor-projects"],
    queryFn: () => listEditorProjectsFn(),
  });
  const account = useQuery(accountQuery);
  const caps = (s.data?.llm ?? projects.data?.llm)?.capabilities;
  const close = () => show(null);
  const cast = () => show("assets");
  const preview = () => show("preview");
  const leave = (action: () => void) => {
    if (!s.pending && (!s.dirty || window.confirm("Discard unsaved changes?"))) action();
  };
  const extract = caps?.extractAssets ? s.extract : undefined;
  const disabled =
    busy ||
    (stage === "storyboard" && !s.dirty && !s.data?.quote?.[s.mode]) ||
    (stage === "export" && !s.data?.scenes?.ready);
  return (
    <div className="min-h-dvh bg-[#0b0d10] pb-20 text-[#f3f5f7] md:pb-0">
      <StudioTopBar
        stage={stage}
        onStage={s.setStage}
        onProjects={() => show("projects")}
        onAssets={cast}
        credits={account.data?.balance}
        onNext={primary}
        label={label}
        disabled={disabled}
      />
      {s.pending && (
        <div role="status" className="sticky top-12 z-30 bg-[#11141a] px-4 py-2 text-sm">
          {s.pending}…{" "}
          {s.progress !== null && (
            <>
              <progress aria-label="Upload progress" max={100} value={s.progress} /> {s.progress}%
            </>
          )}
        </div>
      )}
      <main>
        {stage === "setup" && (
          <fieldset disabled={busy} className="min-w-0">
            <StageSetup
              project={project}
              value={s.setup}
              onEdit={s.edit}
              voiceoverMode={s.voice}
              bgmMode={s.music}
              onVoiceover={(v) => s.modes(v, s.music)}
              onBgm={(b) => s.modes(s.voice, b)}
              onModes={s.modes}
              onPlan={s.plan}
              onNext={s.next}
              onVoiceoverGenerate={s.speak}
              onVoiceoverUpload={(f) => s.file("voice-over", f)}
              onBgmGenerate={s.score}
              onBgmUpload={(f) => s.file("bgm", f)}
            />
          </fieldset>
        )}
        {stage === "storyboard" &&
          (project.storyboard ? (
            <StageStoryboard
              project={project}
              mode={s.mode}
              onMode={s.setMode}
              onBoard={s.board}
              onAssets={cast}
              onSave={s.saveBoard}
              onApprove={s.approve}
              locked={busy}
              dirty={s.dirty}
              onExtract={extract}
              onPolish={caps?.polishPrompt ? s.polish : undefined}
            />
          ) : (
            <p role="status" className="p-4">
              {busy
                ? "Analyzing your project…"
                : project.status === "failed"
                  ? "Analysis failed. Return to Setup to try again."
                  : "Create a plan or analyze your audio in Setup first."}
            </p>
          ))}
        {stage === "produce" && (
          <StageProduce
            project={project}
            busy={busy}
            onAssets={cast}
            onAudio={() => show("audio")}
            onPreview={preview}
            onRegenerate={s.regenerate}
            onGenerateBgm={() => s.score()}
            onNext={() => s.setStage("export")}
          />
        )}
        {stage === "export" && (
          <StageExport
            {...s.overlays}
            startingRender={s.pending === "Rendering"}
            onRender={s.render}
            onMix={s.volume}
          />
        )}
      </main>
      <ProjectsDrawer
        open={s.drawer === "projects"}
        projects={projects.data?.projects ?? []}
        activeId={project.id}
        onClose={close}
        onNew={() => leave(() => open(""))}
        onClassic={() => leave(classic)}
        onOpen={(id) => leave(() => open(id))}
      />
      <AssetBibleDrawer
        open={s.drawer === "assets"}
        assets={project.assets}
        onClose={close}
        onChange={s.assets}
        onSave={s.saveCast}
        onExtract={extract}
        locked={busy}
      />
      <AudioMixDrawer
        key={project.id}
        open={s.drawer === "audio"}
        project={project}
        busy={busy}
        onClose={close}
        onVolume={s.volume}
        onRegenerateVoice={s.speak}
        onRegenerateBgm={s.score}
        onBgmUpload={(f) => s.file("bgm", f)}
        onSubtitles={s.overlays.onSubtitles}
      />
      <PreviewDrawer {...s.overlays} open={s.drawer === "preview"} onClose={close} />
      <MobileActionBar onPreview={preview} onPrimary={primary} label={label} disabled={disabled} />
    </div>
  );
}
