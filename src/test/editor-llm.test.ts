import { expect, it } from "vitest";
import {
  editorLlmStatus,
  extractProjectAssetsWithLlm,
  planStoryboardFromScriptWithLlm,
  polishScenePromptWithLlm,
} from "@/lib/server/editor-llm.server";

it("keeps all AI Assist capabilities disabled until configured", async () => {
  expect(editorLlmStatus()).toEqual({
    configured: false,
    capabilities: { extractAssets: false, planFromScript: false, polishPrompt: false },
  });
  const unavailable = { ok: false, code: "llm_not_configured" };
  expect(await extractProjectAssetsWithLlm({})).toEqual(unavailable);
  expect(
    await planStoryboardFromScriptWithLlm({
      script: "",
      assets: [],
      aspectRatio: "9:16",
      style: "",
    }),
  ).toEqual(unavailable);
  expect(
    await polishScenePromptWithLlm({
      scene: { start: 0, end: 1, narration: "", visualPrompt: "", onScreenText: "", motion: "" },
      assets: [],
      style: "",
    }),
  ).toEqual(unavailable);
});
