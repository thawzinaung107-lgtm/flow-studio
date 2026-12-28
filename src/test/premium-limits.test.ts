import { beforeEach, expect, it, vi } from "vitest";
import { DEFAULT_FINANCE } from "@/lib/premium-models";
import { quotePremium, submitPremium } from "@/lib/server/premium.server";
import { providerMetadata } from "@/lib/server/vault-secrets.server";
import { premiumEstimate } from "@/lib/server/premium-provider.server";

const { rpc, from } = vi.hoisted(() => ({ rpc: vi.fn(), from: vi.fn() }));
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: { from, rpc } }));
vi.mock("@/lib/server/vault-secrets.server", () => ({ providerMetadata: vi.fn() }));
vi.mock("@/lib/server/premium-provider.server", () => ({
  premiumReady: () => true,
  premiumEstimate: vi.fn(),
  premiumStatus: async () => ({ connected: true, available: ["seedance"], balance: 500 }),
}));

const request = {
  model: "seedance",
  prompt: "lake",
  duration: 5,
  resolution: "720p",
  ratio: "3:4",
  mode: "t2v",
  images: [],
};
const meta = {
  configured: true,
  enabled: true,
  version: 1,
  updatedAt: null,
  lowBalance: 50,
  maxCost: 100,
  dailyLimit: 107,
  spent: 7,
};
const blocked = { ok: false, code: "generation_disabled", total: 0, maxCost: 0 };

beforeEach(() => {
  vi.resetAllMocks();
  from.mockImplementation((table: string) => {
    const data =
      table === "premium_prices"
        ? { prices: { p720: 4 }, enabled: ["seedance"], finance: DEFAULT_FINANCE }
        : { commercial_terms_verified: true, video_generation_enabled: true };
    return { select: () => ({ eq: () => ({ single: async () => ({ data }) }) }) };
  });
  vi.mocked(providerMetadata).mockResolvedValue(meta);
  vi.mocked(premiumEstimate).mockResolvedValue(99.1);
});

it.each([
  ["disabled", { enabled: false }],
  ["request ceiling", { maxCost: 99 }],
  ["daily ceiling", { dailyLimit: 106 }],
] as const)("returns only the generic blocked quote for %s", async (_, settings) => {
  vi.mocked(providerMetadata).mockResolvedValue({ ...meta, ...settings });
  expect(await quotePremium("user", request)).toEqual(blocked);
  expect(providerMetadata).toHaveBeenCalledWith("jcsdo");
  if ("enabled" in settings) expect(premiumEstimate).not.toHaveBeenCalled();
  expect(rpc).not.toHaveBeenCalled();
});

it("fails closed when metadata cannot be read", async () => {
  vi.mocked(providerMetadata).mockRejectedValue(new Error("private diagnostic"));
  expect(await quotePremium("user", request)).toEqual(blocked);
});

it("allows exact rounded limits and forwards the original estimate for atomic admission", async () => {
  rpc.mockResolvedValue({ data: { ok: false, code: "generation_disabled" } });
  const submission = { ...request, batchKey: "batch", expectedTotal: 20 };
  expect(await submitPremium("user", submission)).toEqual({
    ok: false,
    code: "generation_disabled",
  });
  expect(rpc).toHaveBeenCalledWith("create_premium_job", {
    _user: "user",
    _request: { ...submission, maxCost: 99.1 },
  });
});

it("allows unset ceilings without changing the estimate", async () => {
  vi.mocked(providerMetadata).mockResolvedValue({ ...meta, maxCost: null, dailyLimit: null });
  expect(await quotePremium("user", request)).toEqual({
    ok: true,
    code: "quoted",
    total: 20,
    maxCost: 99.1,
  });
});
