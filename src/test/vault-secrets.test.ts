import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  providerMetadata,
  resolveProviderKey,
  saveProviderKey,
  removeProviderKey,
  testProviderKey,
  updateProviderSettings,
} from "@/lib/server/vault-secrets.server";
const rpc = vi.hoisted(() => vi.fn());
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: { rpc } }));
const key = "synthetic-vault-fixture";
const metadata = {
  configured: true,
  updatedAt: "2026-01-01T00:00:00Z",
  version: 2,
  enabled: true,
  lowBalance: 100,
  maxCost: 20,
  dailyLimit: null,
  spent: 30,
};
beforeEach(() => {
  rpc.mockReset();
});

describe("Vault boundary", () => {
  it("only resolves enabled secrets, never exposing extra fields in metadata", async () => {
    rpc.mockResolvedValue({ data: { ...metadata, secret: key, extra: key } });
    expect(await providerMetadata("topapi")).toEqual(metadata);
    expect(await resolveProviderKey("topapi")).toBe(key);
    expect(rpc).toHaveBeenCalledWith("get_provider_secret", { _provider: "topapi" });
    rpc.mockResolvedValueOnce({ data: { ...metadata, enabled: false, secret: key } });
    expect(await resolveProviderKey("topapi")).toBeNull();
    rpc.mockResolvedValueOnce({ data: { configured: false } });
    expect(await resolveProviderKey("topapi")).toBeNull();
  });
  it("reads the UTC reset from the RPC without caching spend or exposing the key", async () => {
    const limits = { ...metadata, dailyLimit: 50 };
    rpc.mockResolvedValueOnce({ data: { ...limits, secret: key } });
    rpc.mockResolvedValueOnce({ data: { ...limits, secret: key, spent: 0 } });
    expect(await providerMetadata("jcsdo")).toEqual(limits);
    expect(await providerMetadata("jcsdo")).toEqual({ ...limits, spent: 0 });
    expect(rpc).toHaveBeenLastCalledWith("get_provider_secret", { _provider: "jcsdo" });
  });
  it("requires an explicit enabled flag in provider metadata", async () => {
    rpc.mockResolvedValue({ data: { configured: true, secret: key } });
    expect((await providerMetadata("jcsdo")).enabled).toBe(false);
  });
  it("distinguishes Vault failures from missing keys and suppresses diagnostic text", async () => {
    rpc.mockRejectedValue(new Error(key));
    await expect(resolveProviderKey("jcsdo")).rejects.toThrow(/^vault_unavailable$/);
    expect(await saveProviderKey("actor", "jcsdo", key, 2)).toEqual({
      ok: false,
      code: "vault_unavailable",
    });
    rpc.mockResolvedValue({ error: { message: key } });
    await expect(providerMetadata("jcsdo")).rejects.toThrow(/^vault_unavailable$/);
  });
  it("passes actor and version to each mutation, returning only safe results", async () => {
    rpc.mockResolvedValue({ data: { ok: true, secret: key } });
    const args = { _actor: "actor", _provider: "topapi", _version: 2 };
    expect(await saveProviderKey("actor", "topapi", key, 2)).toEqual({ ok: true });
    expect(rpc).toHaveBeenCalledWith("save_provider_secret", { ...args, _secret: key });
    expect(await updateProviderSettings("actor", "topapi", 2, false, 10, null, 100)).toEqual({
      ok: true,
    });
    expect(rpc).toHaveBeenCalledWith("update_provider_settings", {
      ...args,
      _enabled: false,
      _low_balance: 10,
      _max_cost: null,
      _daily_limit: 100,
    });
    rpc.mockResolvedValueOnce({ data: { ok: false, code: "stale", detail: key } });
    expect(await removeProviderKey("actor", "topapi", 2)).toEqual({ ok: false, code: "stale" });
    expect(rpc).toHaveBeenCalledWith("remove_provider_secret", args);
  });
  it.each(["topapi", "jcsdo"] as const)("checks only the %s model catalogue", async (provider) => {
    const body =
      provider === "topapi"
        ? { image: { byService: { grok: {} } } }
        : { models: [{ id: "fixture" }] };
    const send = vi.fn(async () => new Response(JSON.stringify(body)));
    expect(await testProviderKey(provider, key, send)).toEqual({ ok: true });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(
      provider === "topapi"
        ? "https://topapi.tech/public/v1/models"
        : "https://api.jencastudio.com/v1/models",
      expect.objectContaining({
        method: "GET",
        redirect: "manual",
        headers: expect.objectContaining({ Authorization: `Bearer ${key}` }),
      }),
    );
    expect(
      await testProviderKey(provider, key, async () => new Response(key, { status: 401 })),
    ).toEqual({ ok: false, code: "auth" });
    expect(
      await testProviderKey(provider, key, async () => {
        throw new Error(key);
      }),
    ).toEqual({ ok: false, code: "network" });
    expect(rpc).not.toHaveBeenCalled();
  });
});
