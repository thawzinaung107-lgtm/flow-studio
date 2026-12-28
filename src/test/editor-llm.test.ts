import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  editorLlmMetadata,
  editorLlmStatus,
  extractProjectAssetsWithLlm,
  planStoryboardFromScriptWithLlm,
  polishScenePromptWithLlm,
  resolveEditorLlmConfig,
  testEditorLlmConnection,
  validateLlmBaseUrl,
} from "@/lib/server/editor-llm.server";

const rpc = vi.hoisted(() => vi.fn());
const lookup = vi.hoisted(() => vi.fn());
vi.mock("node:dns", () => ({ lookup, default: { lookup } }));
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: { rpc } }));
const meta = {
  configured: true,
  enabled: true,
  baseUrl: "https://example.org/v1",
  model: "test-model",
  updatedAt: null,
  version: 3,
};
const key = "synthetic-secret";
const row = { ...meta, secret: key, extra: key };
const send = vi.fn<typeof fetch>();
const hero = {
  id: "hero",
  kind: "character" as const,
  name: "Nwe",
  description: "Pilot",
  imageInputId: "private-upload",
};
const scene = {
  start: 0,
  end: 4,
  visualPrompt: "Sky",
  narration: "မင်္ဂလာပါ",
  motion: "",
  onScreenText: "",
  assetIds: [hero.id],
};
const plan = { script: "A flight", assets: [hero], aspectRatio: "9:16", style: "film" };
const actions = [
  () => extractProjectAssetsWithLlm({ transcript: scene.narration }, send),
  () => planStoryboardFromScriptWithLlm(plan, send),
  () => polishScenePromptWithLlm({ scene, assets: [hero], style: "film" }, send),
];
const failure = { ok: false, code: "llm_unavailable" };
const disabled = {
  configured: false,
  capabilities: { extractAssets: false, planFromScript: false, polishPrompt: false },
};
const response = (value: unknown) =>
  Response.json({ choices: [{ message: { content: JSON.stringify(value) } }] });

beforeEach(() => {
  send.mockReset();
  rpc.mockReset().mockResolvedValue({ data: row });
});
afterEach(() => vi.useRealTimers());

it.each([
  "http://example.com",
  "https://localhost:8080",
  "https://a.localhost.",
  "https://127.0.0.1",
  "https://127.22.33.44",
  "https://2130706433",
  "https://169.254.169.254",
  "https://10.1.2.3",
  "https://172.16.0.3",
  "https://172.31.255.255",
  "https://192.168.2.3",
  "https://[::1]",
  "https://[::ffff:127.0.0.1]",
  "https://[fe90::1]",
  "https://[fc00::1]",
  "https://[fd00::1]",
  "https://me:pass@example.org",
  "https://@example.com",
  "https://example.org/?key=x",
  "https://example.org/#fragment",
])("blocks %s before sending a credential", async (url) => {
  expect(validateLlmBaseUrl(url)).toBeNull();
  expect(await testEditorLlmConnection(url, key, send)).toEqual({ ok: false, code: "invalid_url" });
  expect(send).not.toHaveBeenCalled();
});

it("normalizes public endpoints and checks only the model catalogue", async () => {
  for (const url of [
    "https://api.openai.com/v1",
    "https://8.8.8.8",
    "https://[2606:4700:4700::1111]",
    "https://example.org:8443/api",
  ])
    expect(validateLlmBaseUrl(url + "//")).toBe(url);
  send.mockResolvedValue(Response.json({ data: [{ id: "x" }] }));
  expect(await testEditorLlmConnection(meta.baseUrl, key, send)).toEqual({ ok: true });
  expect(send).toHaveBeenCalledWith(
    meta.baseUrl + "/models",
    expect.objectContaining({
      method: "GET",
      redirect: "manual",
      dispatcher: expect.anything(),
      headers: expect.objectContaining({ Authorization: `Bearer ${key}` }),
    }),
  );
});

it("refuses a hostname resolving to a private address in the Node fetch connector", async () => {
  lookup.mockImplementationOnce((_host, _options, callback) => {
    callback(null, [{ address: "10.1.2.3", family: 4 }]);
  });
  const result = await testEditorLlmConnection("https://llm.invalid/v1", key, fetch);
  expect(lookup).toHaveBeenCalledWith(
    "llm.invalid",
    expect.objectContaining({ all: true }),
    expect.any(Function),
  );
  expect(result).toEqual({ ok: false, code: "network" });
});

it("projects only whitelisted metadata to admins and booleans to customers", async () => {
  expect(await editorLlmMetadata()).toEqual(meta);
  expect(await resolveEditorLlmConfig()).toEqual({
    baseUrl: meta.baseUrl,
    model: meta.model,
    apiKey: key,
  });
  expect(await editorLlmStatus()).toEqual({
    configured: true,
    capabilities: { extractAssets: true, planFromScript: true, polishPrompt: true },
  });
  expect(rpc).toHaveBeenCalledWith("get_editor_llm_secret", {});
});

it("fails closed on missing migration, malformed configuration, disabled or missing key", async () => {
  rpc.mockRejectedValue(new Error(key));
  expect(await editorLlmStatus()).toEqual(disabled);
  await expect(editorLlmMetadata()).rejects.toThrow(/^vault_unavailable$/);
  for (const data of [
    null,
    { ...row, configured: false, secret: null },
    { ...row, enabled: false },
    { ...row, model: " " },
    { ...row, baseUrl: "https://127.0.0.1" },
  ]) {
    rpc.mockResolvedValue({ data });
    expect(await editorLlmStatus()).toEqual(disabled);
    for (const run of actions)
      expect(await run()).toEqual({ ok: false, code: "llm_not_configured" });
  }
  expect(send).not.toHaveBeenCalled();
});

it("extracts bounded assets without accepting uploaded image IDs or model-supplied IDs", async () => {
  send.mockResolvedValue(
    response({
      assets: [
        { kind: "other" },
        ...Array.from({ length: 18 }, (_, i) => ({ ...hero, name: ` Nwe${i}\0 ` })),
      ],
    }),
  );
  const result = await extractProjectAssetsWithLlm({ transcript: scene.narration }, send);
  expect(result.ok && result.assets).toHaveLength(15);
  expect(result.ok && result.assets[0]).toEqual({
    kind: "character",
    name: "Nwe0",
    description: "Pilot",
  });
  expect(send).toHaveBeenCalledWith(
    meta.baseUrl + "/chat/completions",
    expect.objectContaining({
      method: "POST",
      redirect: "manual",
      headers: expect.objectContaining({ Authorization: `Bearer ${key}` }),
    }),
  );
  expect(JSON.parse(String(send.mock.calls[0]?.[1]?.body))).toMatchObject({
    model: meta.model,
    response_format: { type: "json_object" },
  });
});

it("anchors the plan to existing beats, filters invented tags and never sends upload IDs", async () => {
  const board = {
    title: "Sky",
    summary: "Flight",
    scenes: [{ ...scene, assetIds: [hero.id, "fake", hero.id] }],
  };
  send.mockImplementation(async () => response(board));
  expect(
    await planStoryboardFromScriptWithLlm({ ...plan, timings: [{ start: 0, end: 8 }] }, send),
  ).toEqual({ ok: true, storyboard: { ...board, scenes: [{ ...scene, end: 8 }] } });
  expect(await planStoryboardFromScriptWithLlm({ ...plan, timings: [scene, scene] }, send)).toEqual(
    failure,
  );
  expect(
    await planStoryboardFromScriptWithLlm({ ...plan, durationSeconds: 7 }, send),
  ).toMatchObject({ ok: true, storyboard: { scenes: [{ start: 0, end: 7 }] } });
  expect(send.mock.calls[0]?.[1]?.body).not.toContain(hero.imageInputId);
});

it("polishes using only tagged assets and project styles and keeps Burmese text", async () => {
  send.mockResolvedValue(
    response({ visualPrompt: " မင်္ဂလာပါ Sky ", motion: " Pan ", other: key }),
  );
  const assets = [
    hero,
    { ...hero, id: "style", kind: "style" as const, name: "Noir" },
    { ...hero, id: "other", name: "Unused" },
  ];
  expect(await polishScenePromptWithLlm({ scene, assets, style: "film" }, send)).toEqual({
    ok: true,
    visualPrompt: "မင်္ဂလာပါ Sky",
    motion: "Pan",
  });
  const body = String(send.mock.calls[0]?.[1]?.body);
  expect(body).toContain("Nwe");
  expect(body).toContain("Noir");
  expect(body).not.toMatch(/Unused|private-upload|synthetic-secret/);
});

it.each([401, 500, 302, 200])(
  "maps HTTP %i with a diagnostic or invalid envelope to a safe failure",
  async (status) => {
    send.mockImplementation(async () => new Response(key, { status }));
    for (const run of actions) expect(await run()).toEqual(failure);
    expect(send).toHaveBeenCalledTimes(3);
  },
);

it("rejects invalid model JSON, schema errors, credential echoes and network errors for all tasks", async () => {
  for (const run of actions) {
    send
      .mockResolvedValueOnce(Response.json({ choices: [{ message: { content: "not JSON" } }] }))
      .mockResolvedValueOnce(
        response({ assets: [{ kind: "invalid" }], scenes: [], visualPrompt: " " }),
      )
      .mockResolvedValueOnce(
        response({
          assets: [{ ...hero, name: key }],
          scenes: [{ ...scene, visualPrompt: key }],
          visualPrompt: key,
        }),
      )
      .mockRejectedValueOnce(new Error(key));
    for (let i = 0; i < 4; i++) expect(await run()).toEqual(failure);
  }
});

it("aborts the model check at 10s and the chat request at 30s", async () => {
  vi.useFakeTimers();
  send.mockImplementation(
    (_, init) =>
      new Promise((_, reject) =>
        init?.signal?.addEventListener("abort", () => reject(new Error(key))),
      ),
  );
  const check = testEditorLlmConnection(meta.baseUrl, key, send);
  const chat = actions[0]!();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(await check).toEqual({ ok: false, code: "timeout" });
  expect(send.mock.calls[1]?.[1]?.signal?.aborted).toBe(false);
  await vi.advanceTimersByTimeAsync(20_000);
  expect(await chat).toEqual(failure);
});
