import { matrix } from "./premium-matrix";
import { afterEach, expect, it, vi } from "vitest";
import {
  premiumEstimate,
  premiumPoll,
  premiumStatus,
  premiumSubmit,
} from "@/lib/server/premium-provider.server";
import { resolveProviderKey } from "@/lib/server/vault-secrets.server";
import type { FetchLike } from "@/lib/server/http.server";
vi.mock("@/lib/server/vault-secrets.server", () => ({ resolveProviderKey: vi.fn() }));
afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});
const input = {
  model: "flux",
  prompt: "lake",
  mode: "t2i",
  duration: 1,
  ratio: "1:1",
  resolution: "1k",
  images: [],
};
function setup() {
  vi.stubEnv("JENCA_PREMIUM_KEY_SOURCE", "vault");
  vi.stubEnv("JENCA_VIDEO_ENABLED", "true");
  vi.stubEnv("JENCA_API_KEY", "editor-credential");
}
it("uses the current Vault key for status, quote, submit and polling", async () => {
  setup();
  vi.mocked(resolveProviderKey).mockResolvedValue("first-test-key");
  const send = vi.fn<FetchLike>(async (url) => {
    if (url.endsWith("/wallet")) return Response.json({ wallet: { available: 0 } });
    if (url.endsWith("/models")) return Response.json(matrix(input, 10));
    if (url.endsWith("/estimate")) return Response.json({ cost: 10 });
    if (url.endsWith("/jobs")) return Response.json({ cost: 10, images: ["/media/test.png"] });
    return Response.json({ job: { id: 3, model: "bytedance/seedance-2.5", status: "running" } });
  });
  expect(await premiumStatus(send)).toMatchObject({ connected: true, balance: 0 });
  expect(await premiumEstimate(input, send)).toBe(10);
  vi.mocked(resolveProviderKey).mockResolvedValue("second-test-key");
  expect((await premiumSubmit(input, send)).status).toBe("done");
  expect((await premiumPoll("3", send, "seedance")).status).toBe("pending");
  expect(send.mock.calls).toHaveLength(6);
  send.mock.calls.forEach(([, init], i) =>
    expect(new Headers(init?.headers).get("authorization")).toBe(
      i < 3 ? "Bearer first-test-key" : "Bearer second-test-key",
    ),
  );
});
it("never falls back to the editor key when Vault is disabled or unavailable", async () => {
  setup();
  const send = vi.fn<FetchLike>();
  vi.mocked(resolveProviderKey).mockResolvedValueOnce(null).mockRejectedValue(new Error("offline"));
  expect((await premiumStatus(send)).connected).toBe(false);
  expect(await premiumEstimate(input, send)).toBeNull();
  expect((await premiumSubmit(input, send)).status).toBe("failed");
  expect(send).not.toHaveBeenCalled();
});
