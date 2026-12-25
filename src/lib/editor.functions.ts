import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { EDITOR_RATIO_IDS, EDITOR_STYLE_IDS } from "./editor";
import {
  confirmEditorUploads,
  createEditorProject,
  editorAnalysisConfigured,
  listEditorProjects,
} from "./server/editor.server";

const uploadFile = z.object({
  name: z.string().min(1).max(200),
  mime: z.string().min(1).max(100),
  bytes: z.number().int().positive(),
});

const createSchema = z.object({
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
});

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
  }));
