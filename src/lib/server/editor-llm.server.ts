import type { EditorAsset, Storyboard, StoryboardScene } from "../editor-storyboard";

export interface EditorLlmStatus {
  configured: boolean;
  capabilities: { extractAssets: boolean; planFromScript: boolean; polishPrompt: boolean };
}

type Unavailable = { ok: false; code: "llm_not_configured" };

export function editorLlmStatus(): EditorLlmStatus {
  return {
    configured: false,
    capabilities: { extractAssets: false, planFromScript: false, polishPrompt: false },
  };
}

export async function extractProjectAssetsWithLlm(_input: {
  transcript?: string;
  script?: string;
  style?: string;
}): Promise<{ ok: true; assets: Omit<EditorAsset, "id">[] } | Unavailable> {
  return { ok: false, code: "llm_not_configured" };
}

export async function planStoryboardFromScriptWithLlm(_input: {
  script: string;
  assets: EditorAsset[];
  aspectRatio: string;
  style: string;
}): Promise<{ ok: true; storyboard: Storyboard } | Unavailable> {
  return { ok: false, code: "llm_not_configured" };
}

export async function polishScenePromptWithLlm(_input: {
  scene: StoryboardScene;
  assets: EditorAsset[];
  style: string;
}): Promise<{ ok: true; visualPrompt: string; motion?: string } | Unavailable> {
  return { ok: false, code: "llm_not_configured" };
}
