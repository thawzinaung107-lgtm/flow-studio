import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { editorLlmActionFn, editorLlmMetadataFn } from "@/lib/vault.functions";

const mocks = vi.hoisted(() => ({ role: vi.fn(), rpc: vi.fn(), header: vi.fn(), send: vi.fn() }));
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: { rpc: mocks.rpc } }));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@tanstack/react-start/server", () => ({ setResponseHeader: mocks.header }));
vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    let parse = (value: unknown) => value;
    return {
      middleware() {
        return this;
      },
      inputValidator(fn: typeof parse) {
        parse = fn;
        return this;
      },
      handler(fn: (args: unknown) => unknown) {
        return async (arg?: { data: unknown }) =>
          fn({
            data: parse(arg?.data),
            context: { supabase: { rpc: mocks.role }, userId: "actor" },
          });
      },
    };
  },
}));

const settings = {
  enabled: true,
  baseUrl: "https://example.org/v1",
  model: "example-model",
  version: 3,
};
const key = "synthetic-key";
const save = { ...settings, action: "save" as const, key };
const meta = { ...settings, configured: true, updatedAt: null };
const vault = { data: { ...meta, secret: key } };
beforeEach(() => {
  vi.stubGlobal("fetch", mocks.send);
  mocks.role.mockResolvedValue({ data: true });
  mocks.rpc.mockResolvedValue(vault);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

it("requires a session admin and disables caching on both endpoints before any privileged access", async () => {
  mocks.role.mockResolvedValue({ data: false });
  await expect(editorLlmMetadataFn()).rejects.toThrow("Forbidden");
  await expect(editorLlmActionFn({ data: save })).rejects.toThrow("Forbidden");
  expect(mocks.role).toHaveBeenCalledWith("has_role", { _user_id: "actor", _role: "admin" });
  expect(mocks.header).toHaveBeenCalledTimes(2);
  expect(mocks.header).toHaveBeenCalledWith("Cache-Control", "private, no-store");
  expect(mocks.rpc).not.toHaveBeenCalled();
  expect(mocks.send).not.toHaveBeenCalled();
});

it("never returns the key, accepts no actor override, and requires a successful check before writing", async () => {
  expect(await editorLlmMetadataFn()).toEqual(meta);
  mocks.rpc.mockClear();
  const data = { ...save, actor: "different" };
  await expect(editorLlmActionFn({ data })).rejects.toThrow();
  expect(mocks.send).not.toHaveBeenCalled();
  mocks.send.mockResolvedValueOnce(new Response(key, { status: 401 }));
  expect(await editorLlmActionFn({ data: save })).toEqual({ ok: false, code: "auth" });
  expect(mocks.rpc).not.toHaveBeenCalled();
  mocks.send.mockResolvedValueOnce(Response.json({ data: [{ id: "demo" }] }));
  mocks.rpc.mockResolvedValueOnce({ data: { ok: true, secret: key } });
  expect(await editorLlmActionFn({ data: save })).toEqual({ ok: true });
  expect(mocks.rpc).toHaveBeenCalledWith("save_editor_llm_secret", {
    _actor: "actor",
    _secret: key,
    _base_url: settings.baseUrl,
    _enabled: true,
    _model: settings.model,
    _version: 3,
  });
});

it("never forwards the stored key to a client-supplied origin and keeps settings and removal versioned", async () => {
  const baseUrl = "https://other.example.org";
  const test = { action: "test" as const, version: 3, baseUrl };
  expect(await editorLlmActionFn({ data: test })).toEqual({ ok: false, code: "reenter_key" });
  expect(await editorLlmActionFn({ data: { action: "settings", ...settings, baseUrl } })).toEqual({
    ok: false,
    code: "reenter_key",
  });
  expect(mocks.send).not.toHaveBeenCalled();
  mocks.send.mockResolvedValueOnce(Response.json({ data: [{ id: "demo" }] }));
  expect(await editorLlmActionFn({ data: { ...test, baseUrl: settings.baseUrl } })).toEqual({
    ok: true,
  });
  mocks.rpc.mockResolvedValueOnce(vault).mockResolvedValueOnce({ data: { ok: true } });
  expect(
    await editorLlmActionFn({ data: { action: "settings", ...settings, enabled: false } }),
  ).toEqual({ ok: true });
  expect(mocks.rpc).toHaveBeenLastCalledWith("update_editor_llm_settings", {
    _actor: "actor",
    _version: 3,
    _base_url: settings.baseUrl,
    _model: settings.model,
    _enabled: false,
  });
  mocks.rpc.mockResolvedValueOnce({ data: { ok: false, code: "stale", secret: key } });
  expect(await editorLlmActionFn({ data: { action: "remove", version: 3 } })).toEqual({
    ok: false,
    code: "stale",
  });
  expect(mocks.rpc).toHaveBeenLastCalledWith("remove_editor_llm_secret", {
    _actor: "actor",
    _version: 3,
  });
});
