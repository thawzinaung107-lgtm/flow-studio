import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { muse2ApiActionFn, muse2ApiMetadataFn } from "@/lib/muse2api-admin.functions";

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

const settings = { enabled: true, baseUrl: "https://example.org/v1", version: 3 };
const key = "synthetic-key";
const meta = { ...settings, configured: true, updatedAt: null };
const vault = { data: { ...meta, secret: key } };
beforeEach(() => {
  mocks.role.mockResolvedValue({ data: true });
  mocks.rpc.mockImplementation((name: string) =>
    Promise.resolve(
      name === "get_muse2api_config"
        ? { data: meta }
        : name === "get_muse2api_key"
          ? vault
          : { data: { ok: true } },
    ),
  );
  mocks.send.mockResolvedValue(Response.json({ data: [{ id: "muse-image" }] }));
  vi.stubGlobal("fetch", mocks.send);
});
afterEach(() => {
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});
it("guards metadata and every action with an admin role before reading Vault or sending requests", async () => {
  mocks.role.mockResolvedValue({ data: false });
  await expect(muse2ApiMetadataFn()).rejects.toThrow("Forbidden");
  for (const data of [
    { action: "save", ...settings, key },
    { action: "settings", ...settings },
    { action: "test", baseUrl: settings.baseUrl, version: 3, key },
    { action: "remove", version: 3 },
  ])
    await expect(muse2ApiActionFn({ data })).rejects.toThrow("Forbidden");
  expect(mocks.rpc).not.toHaveBeenCalled();
  expect(mocks.send).not.toHaveBeenCalled();
});
it("whitelists metadata and prevents stale save/test before a provider probe", async () => {
  expect(await muse2ApiMetadataFn()).toEqual(meta);
  expect(mocks.header).toHaveBeenCalledWith("Cache-Control", "private, no-store");
  for (const action of ["save", "test"]) {
    const data =
      action === "save"
        ? { action, ...settings, version: 2, key }
        : { action, baseUrl: settings.baseUrl, version: 2, key };
    expect(await muse2ApiActionFn({ data })).toEqual({ ok: false, code: "stale" });
  }
  expect(mocks.send).not.toHaveBeenCalled();
});
it("tests and stores a new key, updates settings and delegates optimistic removal", async () => {
  expect(await muse2ApiActionFn({ data: { action: "save", ...settings, key } })).toEqual({
    ok: true,
  });
  expect(mocks.rpc).toHaveBeenLastCalledWith("save_muse2api_config", {
    _actor: "actor",
    _base_url: settings.baseUrl,
    _enabled: true,
    _version: 3,
    _secret: key,
  });
  expect(
    await muse2ApiActionFn({ data: { action: "settings", ...settings, enabled: false } }),
  ).toEqual({ ok: true });
  expect(mocks.rpc).toHaveBeenLastCalledWith("save_muse2api_config", {
    _actor: "actor",
    _base_url: settings.baseUrl,
    _enabled: false,
    _version: 3,
    _secret: null,
  });
  expect(await muse2ApiActionFn({ data: { action: "remove", version: 3 } })).toEqual({ ok: true });
  expect(mocks.rpc).toHaveBeenLastCalledWith("delete_muse2api_key", {
    _actor: "actor",
    _version: 3,
  });
});
it("never sends a saved key to a changed origin and requires key re-entry for settings", async () => {
  const baseUrl = "https://other.example.org/v1";
  expect(await muse2ApiActionFn({ data: { action: "test", baseUrl, version: 3 } })).toEqual({
    ok: false,
    code: "reenter_key",
  });
  expect(await muse2ApiActionFn({ data: { action: "settings", ...settings, baseUrl } })).toEqual({
    ok: false,
    code: "reenter_key",
  });
  expect(mocks.send).not.toHaveBeenCalled();
  expect(mocks.rpc).not.toHaveBeenCalledWith("save_muse2api_config", expect.anything());
});
