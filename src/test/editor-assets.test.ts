import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  editorLlmExtractAssetsFn,
  editorLlmPlanScriptFn,
  editorLlmPolishSceneFn,
  saveEditorAssetsFn,
} from "@/lib/editor.functions";

// Execute the real validator and handler with a fixed authenticated caller.
vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    let parse = (value: unknown) => value;
    return {
      middleware() {
        return this;
      },
      inputValidator(validator: typeof parse) {
        parse = validator;
        return this;
      },
      handler(fn: (args: unknown) => unknown) {
        return async ({ data }: { data: unknown }) =>
          fn({ data: parse(data), context: { userId: "owner" } });
      },
    };
  },
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/lib/server/editor-generate.server", () => ({ sceneProgress: async () => null }));
const db = vi.hoisted(() => ({
  from: vi.fn(),
  select: vi.fn(),
  update: vi.fn(),
  eq: vi.fn(),
  in: vi.fn(),
  maybeSingle: vi.fn(),
}));
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: db }));
const projectId = crypto.randomUUID();
const revision = "2026-12-28T00:00:00Z";
const asset = {
  id: "hero",
  kind: "character" as const,
  name: "Nwe",
  description: "Pilot",
  imageInputId: crypto.randomUUID(),
};
const input = { projectId, revision, assets: [asset], scriptDraft: "မင်္ဂလာပါ" };
const project = { id: projectId, updated_at: revision, user_id: "owner", status: "storyboard" };
beforeEach(() => {
  for (const step of [db.from, db.select, db.update, db.eq]) step.mockReturnValue(db);
  db.maybeSingle
    .mockResolvedValueOnce({ data: project })
    .mockResolvedValue({ data: { updated_at: "next" } });
  db.in.mockResolvedValue({ data: [{ id: asset.imageInputId }] });
});
afterEach(() => {
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

it("validates the asset list, reference IDs and script before reading the project", async () => {
  for (const invalid of [
    { assets: [{ ...asset, imageInputId: "https://example.org/1.jpg" }] },
    { assets: [{ ...asset, kind: "other" }] },
    { assets: [{ ...asset, name: "  " }] },
    { assets: [asset, asset] },
    { scriptDraft: "x".repeat(20001) },
  ]) {
    await expect(
      saveEditorAssetsFn({ data: { ...input, ...invalid } as typeof input }),
    ).rejects.toThrow();
  }
  expect(db.from).not.toHaveBeenCalled();
});

it("checks distinct private uploads against the caller and writes a single guarded revision", async () => {
  const assets = [asset, { ...asset, id: "other" }, { ...asset, id: "text", imageInputId: null }];
  expect(await saveEditorAssetsFn({ data: { ...input, assets } })).toEqual({
    ok: true,
    revision: "next",
  });
  expect(db.from).toHaveBeenCalledWith("video_inputs");
  expect(db.eq).toHaveBeenNthCalledWith(3, "user_id", "owner");
  expect(db.in).toHaveBeenCalledWith("id", [asset.imageInputId]);
  expect(db.update).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ assets, script_draft: input.scriptDraft }),
  );
  expect(db.eq).toHaveBeenCalledWith("updated_at", revision);
});

it("blocks a mixed set of owned and foreign uploads", async () => {
  const assets = [asset, { ...asset, id: "other", imageInputId: crypto.randomUUID() }];
  expect(await saveEditorAssetsFn({ data: { ...input, assets } })).toEqual({
    ok: false,
    code: "bad_images",
  });
  expect(db.update).not.toHaveBeenCalled();
});

it("rejects a stale revision and reports an update race without retrying", async () => {
  db.maybeSingle
    .mockReset()
    .mockResolvedValueOnce({ data: project })
    .mockResolvedValueOnce({ data: project })
    .mockResolvedValue({ data: null });
  const changed = { ok: false, code: "project_changed" };
  expect(await saveEditorAssetsFn({ data: { ...input, revision: "old" } })).toEqual(changed);
  expect(db.update).not.toHaveBeenCalled();
  expect(await saveEditorAssetsFn({ data: input })).toEqual(changed);
  expect(db.update).toHaveBeenCalledOnce();
});

it("accepts a first script board only when it covers the audio and locks subsequent beat timing", async () => {
  const beat = {
    start: 0,
    end: 4,
    narration: "",
    motion: "",
    visualPrompt: "Sky",
    onScreenText: "",
  };
  const storyboard = { title: "", summary: "", scenes: [beat] };
  const uploaded = { ...project, audio_seconds: 4, status: "uploaded", storyboard: null };
  db.maybeSingle
    .mockReset()
    .mockResolvedValueOnce({ data: uploaded })
    .mockResolvedValueOnce({ data: { updated_at: "rev2" } });
  expect(await saveEditorAssetsFn({ data: { ...input, storyboard } })).toEqual({
    ok: true,
    revision: "rev2",
  });
  for (const row of [
    { ...uploaded, audio_seconds: 5 },
    { ...uploaded, scene_mode: "video" },
    { ...project, storyboard: { ...storyboard, scenes: [{ ...beat, end: 1 }] } },
  ]) {
    db.maybeSingle.mockResolvedValueOnce({ data: row });
    expect(await saveEditorAssetsFn({ data: { ...input, storyboard } })).toEqual({
      ok: false,
      code: "project_changed",
    });
  }
  expect(db.update).toHaveBeenCalledOnce();
});

it("keeps the three assistance actions offline if Vault is unavailable", async () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  const unavailable = { ok: false, code: "llm_not_configured" };
  const scene = { start: 0, end: 1, narration: "", motion: "", visualPrompt: "", onScreenText: "" };
  expect(
    await editorLlmExtractAssetsFn({ data: { script: "Film", transcript: "", style: "" } }),
  ).toEqual(unavailable);
  expect(
    await editorLlmPlanScriptFn({
      data: { script: "Film", assets: [], style: "", aspectRatio: "9:16" },
    }),
  ).toEqual(unavailable);
  expect(await editorLlmPolishSceneFn({ data: { scene, assets: [], style: "" } })).toEqual(
    unavailable,
  );
  expect(fetch).not.toHaveBeenCalled();
});
