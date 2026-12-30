import { expect, it, vi } from "vitest";
import { reserveHarnessAttempt } from "@/lib/server/harness-rate-guard.server";
vi.mock("@/lib/server/vault-rpc.server", () => ({ vaultRpc: vi.fn() }));

it("passes only the authenticated owner and action to the atomic RPC", async () => {
  const rpc = vi.fn().mockResolvedValue({ ok: true });
  expect(await reserveHarnessAttempt("owner", "plan", rpc)).toEqual({ ok: true });
  expect(rpc).toHaveBeenCalledWith("reserve_editor_harness_attempt", {
    _user: "owner",
    _action: "plan",
  });
});
it.each(["suspended", "rate_limited", "unauthorized"] as const)(
  "preserves %s denial",
  async (code) => {
    expect(
      await reserveHarnessAttempt("owner", "vo", vi.fn().mockResolvedValue({ ok: false, code })),
    ).toEqual({ ok: false, code });
  },
);
it.each([null, {}, { ok: false, code: "database detail" }])(
  "fails closed for malformed/unavailable responses",
  async (result) => {
    expect(await reserveHarnessAttempt("owner", "bgm", vi.fn().mockResolvedValue(result))).toEqual({
      ok: false,
      code: "unavailable",
    });
  },
);
it("fails closed on transport exceptions", async () => {
  expect(
    await reserveHarnessAttempt("owner", "vo", vi.fn().mockRejectedValue(new Error("secret"))),
  ).toEqual({ ok: false, code: "unavailable" });
});
