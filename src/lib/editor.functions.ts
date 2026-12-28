import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { EDITOR_RATIO_IDS, EDITOR_STYLE_IDS, MAX_AUDIO_SECONDS } from "./editor";
import {
  confirmEditorUploads,
  createEditorProject,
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
      .object({ projectId: z.string().uuid(), storyboard: storyboardSchema, revision: z.string() })
      .parse(d),
  )
  .handler(async ({ data, context }) =>
    saveEditorStoryboard(context.userId, data.projectId, data.storyboard, data.revision),
  );

export const generateEditorScenesFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z
      .object({
        projectId: z.string().uuid(),
        mode: z.enum(["image", "video"]),
        revision: z.string(),
        expected: z.number().int().nonnegative(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) =>
    generateScenes(context.userId, data.projectId, data.mode, data.revision, data.expected),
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
