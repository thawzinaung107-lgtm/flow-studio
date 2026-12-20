import { describe, expect, it, vi } from "vitest";
import {
  heldKeyStatus,
  unavailableKeyAction,
  TOPAPI_MODELS_URL,
  verifyKey,
} from "@/lib/server/provider-keys.server";
const KEY = "synthetic-fixture-key-0001";
const catalogue = { image: { byService: { grok: {} } }, video: { byService: { veo: {} } } };

describe("Dashboard keys held for Vault", () => {
  it("always disables management, without claiming dashboard credentials are known", () => {
    for (const env of [true, false]) {
      const status = heldKeyStatus(env);
      expect(status).toEqual({
        source: env ? "env" : "missing",
        dashboardStored: false,
        envPresent: env,
        canStore: false,
        changedAt: null,
        inFlight: 0,
      });
      expect(JSON.stringify(status)).not.toContain(KEY);
    }
    expect(unavailableKeyAction()).toEqual({ ok: false, code: "vault_unavailable" });
  });
});

describe("Future catalogue verification, synthetic fixtures only", () => {
  it("makes one fixed GET with no redirect or generation body", async () => {
    const fetchImpl = vi.fn(
      async (_url: string, _init?: RequestInit) => new Response(JSON.stringify(catalogue)),
    );
    expect(await verifyKey(fetchImpl, KEY, 50)).toEqual({ ok: true });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url).toBe(TOPAPI_MODELS_URL);
    expect(url).toBe("https://topapi.tech/public/v1/models");
    expect(init?.method).toBe("GET");
    expect(init?.redirect).toBe("manual");
    expect(init?.body).toBeUndefined();
    expect(new Headers(init?.headers).get("Authorization")).toBe(`Bearer ${KEY}`);
  });
  it.each([
    [401, "auth"],
    [403, "auth"],
    [429, "provider_rate_limited"],
    [302, "provider_error"],
    [500, "provider_error"],
  ])("sanitizes HTTP %i", async (status, code) => {
    const r = await verifyKey(
      async () =>
        new Response(JSON.stringify({ error: `echo ${KEY}` }), { status: Number(status) }),
      KEY,
      50,
    );
    expect(r).toMatchObject({ ok: false, code });
    expect(JSON.stringify(r)).not.toContain(KEY);
  });
  it.each([
    "<html>hi</html>",
    "{}",
    '{"data":[]}',
    '"ok"',
    '{"error":"nope"}',
    '{"image":{}}',
    '{"models":[{}]}',
  ])("refuses malformed catalogue %s", async (text) => {
    expect(await verifyKey(async () => new Response(text), KEY, 50)).toEqual({
      ok: false,
      code: "malformed",
    });
  });
  it("accepts plausible model catalogue shapes", async () => {
    for (const body of [
      catalogue,
      { data: catalogue },
      { data: [{ id: "model", object: "model" }] },
      { models: [{ id: "model" }] },
    ]) {
      expect(await verifyKey(async () => new Response(JSON.stringify(body)), KEY, 50)).toEqual({
        ok: true,
      });
    }
  });
  it("sanitizes network failures and times out", async () => {
    expect(
      await verifyKey(
        async () => {
          throw new Error(KEY);
        },
        KEY,
        50,
      ),
    ).toEqual({ ok: false, code: "network" });
    expect(
      await verifyKey(
        (_url, init) =>
          new Promise((_resolve, reject) =>
            init?.signal?.addEventListener("abort", () => reject(new Error(KEY))),
          ),
        KEY,
        20,
      ),
    ).toEqual({ ok: false, code: "timeout" });
  });
});
