import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startProductionWorker } from "@/lib/server/production.server";
import { topApiConnected } from "@/lib/server/provider-keys.server";

const { single, run } = vi.hoisted(() => ({ single: vi.fn(), run: vi.fn() }));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: { from: () => ({ select: () => ({ eq: () => ({ single }) }) }) },
}));
vi.mock("@/lib/server/store.server", () => ({ runWorkerOnce: run }));

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetAllMocks();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe("cPanel production", () => {
  it("skips closed gates, survives an error and never overlaps a slow pass", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    single
      .mockResolvedValueOnce({
        data: { commercial_terms_verified: false, image_generation_enabled: true },
      })
      .mockResolvedValueOnce({ data: { commercial_terms_verified: true } })
      .mockResolvedValueOnce({ error: new Error("offline") })
      .mockResolvedValue({
        data: { commercial_terms_verified: true, video_generation_enabled: true },
      });
    let release!: () => void;
    run.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        release = resolve;
      }),
    );
    const stop = startProductionWorker();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(run).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(run).toHaveBeenCalledTimes(1);
    release();
    await vi.advanceTimersByTimeAsync(60_000);
    stop();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("shares one free provider check and recovers after an authentication failure", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubEnv("FLOW_STUDIO_WORKER", "internal");
    vi.stubEnv("TOPAPI_API_KEY", "synthetic-key");
    const request = vi
      .fn()
      .mockResolvedValueOnce(new Response("", { status: 401 }))
      .mockResolvedValueOnce(Response.json({ models: [{ id: "example" }] }));
    vi.stubGlobal("fetch", request);
    expect(await Promise.all([topApiConnected(), topApiConnected()])).toEqual([false, false]);
    expect(await topApiConnected()).toBe(false);
    expect(request).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await topApiConnected()).toBe(true);
    expect(await topApiConnected()).toBe(true);
    expect(request).toHaveBeenCalledTimes(2);
    vi.stubEnv("TOPAPI_API_KEY", "");
    expect(await topApiConnected()).toBe(false);
  });
});
