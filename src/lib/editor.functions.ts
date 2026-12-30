import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { EDITOR_RATIO_IDS, EDITOR_STYLE_IDS, MAX_AUDIO_SECONDS } from "./editor";
import {
  confirmEditorUploads,
  createEditorProject,
  generateGuardedHarnessPlan,
  editorAnalysisConfigured,
  listEditorProjects,
} from "./server/editor.server";
import {
  getEditorProject,
  saveEditorAssets,
  saveEditorStoryboard,
  startEditorAnalysis,
} from "./server/editor-analyze.server";
import { generateScenes, regenerateScene, startRender } from "./server/editor-generate.server";
import {
  editorLlmStatus,
  extractProjectAssetsWithLlm,
  planStoryboardFromScriptWithLlm,
  polishScenePromptWithLlm,
} from "./server/editor-llm.server";

const uploadFile = z.object({
  name: z.string().min(1).max(200),
  mime: z.string().min(1).max(100),
  bytes: z.number().int().positive(),
});

const createSchema = z
  .object({
    style: z.enum(EDITOR_STYLE_IDS),
    customStyle: z.string().trim().max(500).optional(),
    aspectRatio: z.enum(EDITOR_RATIO_IDS),
    brandColor: z
      .string()
      .regex(/^#[0-9a-fA-F]{6}$/)
      .optional(),
    audio: uploadFile.extend({ seconds: z.number().positive().max(3600).optional() }),
    logo: uploadFile.optional(),
    references: z.array(uploadFile).max(8).optional(),
  })
  .refine((input) => input.style !== "custom" || !!input.customStyle);

export const createEditorProjectFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => createSchema.parse(d))
  .handler(async ({ data, context }) => createEditorProject(context.userId, data));

export const confirmEditorUploadsFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ projectId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => confirmEditorUploads(context.userId, data.projectId));

export const listEditorProjectsFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => ({
    projects: await listEditorProjects(context.userId),
    analysisConfigured: editorAnalysisConfigured(),
    llm: await editorLlmStatus(),
  }));

export const analyzeEditorProjectFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ projectId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => startEditorAnalysis(context.userId, data.projectId));

export const getEditorProjectFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ projectId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const project = await getEditorProject(context.userId, data.projectId);
    return project ? { ...project, llm: await editorLlmStatus() } : project;
  });

const sceneSchema = z.object({
  start: z.number().min(0),
  end: z.number().min(0),
  narration: z.string().max(2000),
  visualPrompt: z.string().max(2000),
  onScreenText: z.string().max(200),
  motion: z.string().max(300),
  assetIds: z.array(z.string().max(200)).max(100).optional(),
});

const storyboardSchema = z.object({
  title: z.string().max(160),
  summary: z.string().max(1000),
  scenes: z.array(sceneSchema).min(1).max(60),
});

const assetsSchema = z
  .array(
    z
      .object({
        id: z.string().trim().min(1).max(200),
        kind: z.enum(["character", "location", "prop", "style"]),
        name: z.string().trim().min(1).max(120),
        description: z.string().max(2000),
        imageInputId: z.string().uuid().toLowerCase().nullish(),
      })
      .strict(),
  )
  .max(100)
  .refine((assets) => new Set(assets.map((a) => a.id)).size === assets.length);

const saveAssetsSchema = z.object({
  projectId: z.string().uuid(),
  revision: z.string().min(1).max(100),
  assets: assetsSchema,
  scriptDraft: z.string().max(20000).nullish(),
  storyboard: storyboardSchema.optional(),
});

export const saveEditorAssetsFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => saveAssetsSchema.parse(d))
  .handler(async ({ data, context }) => saveEditorAssets(context.userId, data));

export const editorLlmExtractAssetsFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z
      .object({
        transcript: z.string().max(120000).default(""),
        script: z.string().max(20000).default(""),
        style: z.string().max(500).default(""),
      })
      .parse(d),
  )
  .handler(async ({ data }) => extractProjectAssetsWithLlm(data));

export const editorLlmPlanScriptFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z
      .object({
        script: z.string().trim().min(1).max(20000),
        assets: assetsSchema,
        aspectRatio: z.enum(EDITOR_RATIO_IDS),
        style: z.string().max(500),
        durationSeconds: z.number().positive().max(MAX_AUDIO_SECONDS).optional(),
        timings: z
          .array(sceneSchema.pick({ start: true, end: true }))
          .min(1)
          .max(60)
          .optional(),
      })
      .parse(d),
  )
  .handler(async ({ data }) => planStoryboardFromScriptWithLlm(data));

export const editorLlmPolishSceneFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z
      .object({
        scene: sceneSchema,
        assets: assetsSchema,
        style: z.string().max(500),
      })
      .parse(d),
  )
  .handler(async ({ data }) => polishScenePromptWithLlm(data));

export const saveEditorStoryboardFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z
      .object({
        projectId: z.string().uuid(),
        storyboard: storyboardSchema,
        revision: z.string(),
        studio: z.boolean().optional(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) =>
    saveEditorStoryboard(
      context.userId,
      data.projectId,
      data.storyboard,
      data.revision,
      data.studio,
    ),
  );

export const generateEditorScenesFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z
      .object({
        projectId: z.string().uuid(),
        mode: z.enum(["image", "video"]),
        modelKey: z.string().min(1).max(200).optional(),
        revision: z.string(),
        expected: z.number().int().nonnegative(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) =>
    generateScenes(
      context.userId,
      data.projectId,
      data.mode,
      data.revision,
      data.expected,
      data.modelKey,
    ),
  );

export const regenerateEditorSceneFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z
      .object({
        projectId: z.string().uuid(),
        sceneIndex: z.number().int().min(0).max(59),
        revision: z.string(),
        expected: z.number().int().nonnegative(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) =>
    regenerateScene(context.userId, data.projectId, data.sceneIndex, data.revision, data.expected),
  );

export const renderEditorProjectFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ projectId: z.string().uuid(), revision: z.string() }).parse(d))
  .handler(async ({ data, context }) => startRender(context.userId, data.projectId, data.revision));

const harnessMode = z.enum(["ai", "upload", "off"]);
const harnessCreateSchema = z
  .object({
    style: z.enum(EDITOR_STYLE_IDS),
    customStyle: z.string().trim().max(500).optional(),
    aspectRatio: z.enum(EDITOR_RATIO_IDS),
    brandColor: z
      .string()
      .regex(/^#[0-9a-fA-F]{6}$/)
      .optional(),
    voiceoverMode: harnessMode,
    bgmMode: harnessMode,
    topicPrompt: z.string().max(2000).optional(),
    bgmPrompt: z.string().max(300).optional(),
    audio: uploadFile.extend({ seconds: z.number().positive().max(3600).optional() }).optional(),
    logo: uploadFile.optional(),
    references: z.array(uploadFile).max(8).optional(),
  })
  .refine((x) => x.style !== "custom" || !!x.customStyle)
  .refine((x) => x.voiceoverMode !== "upload" || !!x.audio);
export const createHarnessProjectFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => harnessCreateSchema.parse(d))
  .handler(async ({ data, context }) => {
    const { createHarnessProject } = await import("./server/editor.server");
    return createHarnessProject(context.userId, data);
  });
export const generateHarnessPlanFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z
      .object({
        topic: z.string().max(2000),
        language: z.enum(["my", "en"]),
        targetSeconds: z.number(),
        style: z.string().max(500),
        tone: z.string().max(500).optional(),
        voiceoverMode: harnessMode,
        bgmMode: harnessMode,
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => generateGuardedHarnessPlan(context.userId, data));
export const generateProjectBgmFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z
      .object({
        projectId: z.string().uuid(),
        prompt: z.string().trim().min(1).max(3000),
        instrumental: z.boolean().optional(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { generateProjectBgm } = await import("./server/music-router.server");
    return generateProjectBgm(context.userId, data.projectId, data.prompt, data.instrumental);
  });
export const uploadProjectBgmFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ projectId: z.string().uuid(), file: uploadFile }).parse(d))
  .handler(async ({ data, context }) => {
    const { uploadProjectBgm } = await import("./server/editor.server");
    return uploadProjectBgm(context.userId, data.projectId, data.file);
  });
export const confirmProjectBgmUploadFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z
      .object({
        projectId: z.string().uuid(),
        bytes: z.number().int().positive(),
        mime: z.string().default("audio/mpeg"),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { confirmProjectBgmUpload } = await import("./server/editor.server");
    return confirmProjectBgmUpload(context.userId, data.projectId, data.bytes, data.mime);
  });
export const studioUploadFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z
      .object({
        projectId: z.string().uuid(),
        kind: z.enum(["logo", "voice-over"]),
        file: uploadFile,
        confirm: z.boolean(),
        revision: z.string(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { studioUpload } = await import("./server/editor.server");
    return studioUpload(context.userId, data);
  });
export const updateProjectAudioMixFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z
      .object({
        projectId: z.string().uuid(),
        revision: z.string().optional(),
        voiceoverMode: harnessMode,
        bgmMode: harnessMode,
        bgmVolumeDb: z.number().min(-36).max(0),
        bgmPrompt: z.string().max(300).nullable().optional(),
        topicPrompt: z.string().max(2000).optional(),
        targetSeconds: z.number().min(10).max(300).optional(),
        subtitles: z.boolean().optional(),
        logoOverlay: z.boolean().optional(),
        instrumental: z.boolean().optional(),
        brandColor: z
          .string()
          .regex(/^#[0-9a-fA-F]{6}$/)
          .optional(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { loadProject, changeProject } = await import("./server/editor-project.server");
    const project = await loadProject(context.userId, data.projectId);
    if (
      !project ||
      (data.revision && project.updated_at !== data.revision) ||
      !["storyboard", "done", "uploaded", "failed"].includes(project.status)
    )
      return { ok: false as const, code: "project_changed" };
    const updated = await changeProject(project, {
      voiceover_mode: data.voiceoverMode,
      bgm_mode: data.bgmMode,
      ...(data.targetSeconds && !project.audio_path && !project.storyboard
        ? { audio_seconds: data.targetSeconds }
        : {}),
      bgm_volume_db: data.bgmVolumeDb,
      bgm_prompt: data.bgmPrompt ?? project.bgm_prompt,
      topic_prompt: data.topicPrompt ?? project.topic_prompt,
      brand_color: data.brandColor ?? project.brand_color,
      harness_meta: {
        ...project.harness_meta,
        subtitles: data.subtitles ?? project.harness_meta?.["subtitles"],
        logoOverlay: data.logoOverlay ?? project.harness_meta?.["logoOverlay"],
        instrumental: data.instrumental ?? project.harness_meta?.["instrumental"],
      },
    });
    return updated
      ? { ok: true as const, revision: updated.updated_at }
      : { ok: false as const, code: "project_changed" };
  });
export const listEditorVoicesFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ search: z.string().trim().max(120).optional() }).parse(d ?? {}))
  .handler(async ({ data }) => {
    const { listEditorVoices } = await import("./server/editor.server");
    return listEditorVoices(data.search);
  });
export const generateProjectVoiceoverFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z
      .object({
        projectId: z.string().uuid(),
        script: z.string().trim().min(1).max(20000),
        voiceId: z.string().trim().min(1).max(200).optional(),
        languageCode: z.enum(["my", "en"]).optional(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { generateProjectVoiceover } = await import("./server/editor.server");
    return generateProjectVoiceover(
      context.userId,
      data.projectId,
      data.script,
      data.voiceId,
      data.languageCode,
    );
  });
