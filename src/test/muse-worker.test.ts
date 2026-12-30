import { describe, expect, it, vi } from "vitest";
import {
  LIMITS,
  routeOf,
  runTick,
  type JobRow,
  type MuseClient,
  type WorkerDeps,
  type WorkerStore,
} from "@/lib/server/worker.server";

function world(patch: Partial<JobRow> = {}) {
  let clock = Date.parse("2026-12-30T06:00:00Z");
  const job: JobRow = {
    id: "muse-job",
    user_id: "owner",
    kind: "image",
    provider: "muse2api",
    provider_inputs: {},
    provider_service: null,
    provider_quality: null,
    provider_model: "muse-image",
    prompt: "Stored prompt",
    aspect_ratio: "16:9",
    status: "queued",
    dispatch_state: "none",
    provider_job_id: null,
    attempts: 0,
    poll_count: 0,
    created_at: new Date(clock).toISOString(),
    dispatched_at: null,
    ...patch,
  };
  let due = clock;
  let locked = false;
  const finalized: string[] = [];
  const store: WorkerStore = {
    recoverStale: vi.fn(async () => 0),
    claim: vi.fn(async () => {
      if (locked || due > clock || !["queued", "running"].includes(job.status)) return [];
      locked = true;
      return [{ ...job }];
    }),
    claimOwn: vi.fn(async () => []),
    getSettings: vi.fn(async () => ({
      image_generation_enabled: true,
      video_generation_enabled: true,
      topapi_video_enabled: false,
      commercial_terms_verified: true,
    })),
    markDispatching: vi.fn(async () => {
      if (job.status !== "queued" || job.dispatch_state !== "none") return false;
      Object.assign(job, {
        status: "dispatching",
        dispatch_state: "sending",
        dispatched_at: new Date(clock).toISOString(),
      });
      return true;
    }),
    markRunning: vi.fn(async (_id, id, next) => {
      Object.assign(job, { status: "running", dispatch_state: "confirmed", provider_job_id: id });
      due = next.getTime();
      locked = false;
    }),
    reschedule: vi.fn(async (_id, next, values) => {
      Object.assign(job, values);
      due = next.getTime();
      locked = false;
    }),
    holdForReview: vi.fn(async (_id, _code, _message, uncertain) => {
      job.status = "needs_review";
      if (uncertain) job.dispatch_state = "uncertain";
      locked = false;
    }),
    finalize: vi.fn(async (_id, outcome) => {
      if (["succeeded", "failed"].includes(job.status)) return;
      finalized.push(outcome);
      job.status = outcome;
      locked = false;
    }),
    acquireSandbox: vi.fn(async () => {
      throw new Error("No provider fallback");
    }),
    releaseSandbox: vi.fn(async () => {}),
    reportSandbox: vi.fn(async () => {}),
  };
  const muse = {
    generateImage: vi.fn<MuseClient["generateImage"]>(),
    createVideo: vi.fn<MuseClient["createVideo"]>(),
    pollVideo: vi.fn<MuseClient["pollVideo"]>(),
  };
  const deps: WorkerDeps = {
    store,
    muse2api: muse,
    topapi: null,
    flowFor: vi.fn(() => {
      throw new Error("No fallback");
    }),
    inputs: { linksFor: vi.fn(async () => ({ ok: true as const, urls: [] })) },
    media: {
      saveFromUrl: vi.fn(async () => ({
        ok: true as const,
        path: "owner/muse/result.mp4",
        mime: job.kind === "image" ? "image/png" : "video/mp4",
        bytes: 42,
      })),
      saveInline: vi.fn(async () => ({
        ok: true as const,
        path: "owner/muse/result.png",
        mime: "image/png",
        bytes: 42,
      })),
    },
    now: () => new Date(clock),
    workerId: "worker",
  };
  return {
    job,
    store,
    muse,
    deps,
    finalized,
    advance: (ms = 300_000) => {
      clock += ms;
    },
  };
}

describe("Muse worker lifecycle", () => {
  it("routes only explicitly stored Muse providers", () => {
    expect(routeOf({ provider: "muse2api", kind: "image" })).toBe("muse2api_image");
    expect(routeOf({ provider: "muse2api", kind: "video" })).toBe("muse2api_video");
    expect(routeOf({ provider: "muse2api", kind: "audio" })).toBeNull();
  });

  it("holds unconfigured work without dispatch or fallback", async () => {
    const w = world();
    w.deps.muse2api = null;
    expect((await runTick(w.deps)).results).toEqual({ held_unconfigured: 1 });
    expect(w.store.markDispatching).not.toHaveBeenCalled();
    expect(w.finalized).toEqual([]);
  });

  it("honors the image generation switch before any provider request", async () => {
    const w = world();
    vi.mocked(w.store.getSettings).mockResolvedValue({
      image_generation_enabled: false,
      video_generation_enabled: true,
      topapi_video_enabled: true,
      commercial_terms_verified: true,
    });
    expect((await runTick(w.deps)).results).toEqual({ held_disabled: 1 });
    expect(w.muse.generateImage).not.toHaveBeenCalled();
  });
  it("saves a synchronous image to private storage and finalizes exactly once", async () => {
    const w = world();
    w.muse.generateImage.mockResolvedValue({
      kind: "accepted",
      value: { imageUrl: "https://muse.example/v1/media/image.png" },
    });
    await Promise.all([runTick(w.deps), runTick(w.deps)]);
    expect(w.muse.generateImage).toHaveBeenCalledExactlyOnceWith({
      prompt: "Stored prompt",
      aspectRatio: "16:9",
    });
    expect(w.deps.media.saveFromUrl).toHaveBeenCalledWith(
      expect.objectContaining({ id: w.job.id }),
      "https://muse.example/v1/media/image.png",
      [],
    );
    expect(w.finalized).toEqual(["succeeded"]);
    expect(w.store.finalize).toHaveBeenCalledWith(
      w.job.id,
      "succeeded",
      expect.objectContaining({ path: "owner/muse/result.mp4", bytes: 42 }),
    );
  });

  it.each(["image", "video"])(
    "refunds definitive %s dispatch failures through finalize",
    async (kind) => {
      const w = world({ kind, provider_model: kind === "image" ? "muse-image" : "muse-video" });
      w.muse.generateImage.mockResolvedValue({
        kind: "rejected",
        code: "failed",
        message: "failed",
      });
      w.muse.createVideo.mockResolvedValue({ kind: "rejected", code: "failed", message: "failed" });
      expect((await runTick(w.deps)).results).toEqual({ failed_refunded: 1 });
      expect(w.finalized).toEqual(["failed"]);
    },
  );

  it.each(["uncertain", "throw"])("never retries or refunds an %s image dispatch", async (mode) => {
    const w = world();
    if (mode === "throw")
      w.muse.generateImage.mockRejectedValue(new Error("secret https://private.example/input"));
    else w.muse.generateImage.mockResolvedValue({ kind: "uncertain", reason: "unknown" });
    await runTick(w.deps);
    w.advance();
    await runTick(w.deps);
    expect(w.job.status).toBe("needs_review");
    expect(w.job.dispatch_state).toBe("uncertain");
    expect(w.muse.generateImage).toHaveBeenCalledTimes(1);
    expect(w.finalized).toEqual([]);
    expect(JSON.stringify(vi.mocked(w.store.holdForReview).mock.calls)).not.toContain("secret");
  });

  it("does not regenerate a synchronous image when storage fails", async () => {
    const w = world();
    w.muse.generateImage.mockResolvedValue({
      kind: "accepted",
      value: { imageUrl: "https://muse.example/v1/media/image.png" },
    });
    vi.mocked(w.deps.media.saveFromUrl).mockResolvedValue({
      ok: false,
      code: "unavailable",
      message: "storage down",
      transient: true,
    });
    await runTick(w.deps);
    w.advance();
    await runTick(w.deps);
    expect(w.job.status).toBe("needs_review");
    expect(w.muse.generateImage).toHaveBeenCalledTimes(1);
    expect(w.finalized).toEqual([]);
  });

  it("persists video task id, polls pending, then saves and completes without resubmitting", async () => {
    const w = world({ kind: "video", provider_model: "muse-video" });
    w.muse.createVideo.mockResolvedValue({ kind: "accepted", value: { taskId: "provider/task" } });
    w.muse.pollVideo
      .mockResolvedValueOnce({ state: "pending", pollAfterMs: null })
      .mockResolvedValueOnce({
        state: "completed",
        videoUrl: "https://muse.example/v1/media/video.mp4",
      });
    expect((await runTick(w.deps)).results).toEqual({ dispatched: 1 });
    expect(w.job.provider_job_id).toBe("provider/task");
    expect(w.job.dispatch_state).toBe("confirmed");
    w.advance();
    expect((await runTick(w.deps)).results).toEqual({ polling: 1 });
    w.advance();
    expect((await runTick(w.deps)).results).toEqual({ succeeded: 1 });
    expect(w.muse.createVideo).toHaveBeenCalledTimes(1);
    expect(w.muse.pollVideo).toHaveBeenNthCalledWith(1, "provider/task");
    expect(w.finalized).toEqual(["succeeded"]);
  });

  it.each(["failed", "uncertain", "throw"])(
    "handles terminal/unknown video poll %s without redispatch",
    async (mode) => {
      const w = world({
        kind: "video",
        provider_model: "muse-video",
        status: "running",
        dispatch_state: "confirmed",
        provider_job_id: "task",
      });
      if (mode === "throw") w.muse.pollVideo.mockRejectedValue(new Error("transport"));
      else
        w.muse.pollVideo.mockResolvedValue(
          mode === "failed"
            ? { state: "failed", code: "failed", message: "failed", retryable: false }
            : { state: "unrecognized", reason: "unknown" },
        );
      await runTick(w.deps);
      w.advance();
      await runTick(w.deps);
      expect(w.job.status).toBe(mode === "failed" ? "failed" : "needs_review");
      expect(w.finalized).toEqual(mode === "failed" ? ["failed"] : []);
      expect(w.muse.createVideo).not.toHaveBeenCalled();
    },
  );

  it("holds running video without an id for review instead of dispatching", async () => {
    const w = world({
      kind: "video",
      provider_model: "muse-video",
      status: "running",
      dispatch_state: "confirmed",
    });
    await runTick(w.deps);
    expect(w.job.status).toBe("needs_review");
    expect(w.muse.createVideo).not.toHaveBeenCalled();
    expect(w.muse.pollVideo).not.toHaveBeenCalled();
  });

  it("bounds pending polls and reviews timed out work without refund", async () => {
    const w = world({
      kind: "video",
      provider_model: "muse-video",
      status: "running",
      dispatch_state: "confirmed",
      provider_job_id: "task",
      dispatched_at: "2026-12-30T04:00:00Z",
    });
    w.muse.pollVideo.mockResolvedValue({ state: "pending", pollAfterMs: null });
    await runTick(w.deps);
    expect(w.job.status).toBe("needs_review");
    expect(w.finalized).toEqual([]);
  });

  it("retries only media retrieval on a persisted successful video", async () => {
    const w = world({
      kind: "video",
      provider_model: "muse-video",
      status: "running",
      dispatch_state: "confirmed",
      provider_job_id: "task",
    });
    w.muse.pollVideo.mockResolvedValue({
      state: "completed",
      videoUrl: "https://muse.example/v1/media/video.mp4",
    });
    vi.mocked(w.deps.media.saveFromUrl).mockResolvedValueOnce({
      ok: false,
      code: "network",
      message: "down",
      transient: true,
    });
    expect((await runTick(w.deps)).results).toEqual({ retry_media: 1 });
    w.advance();
    await runTick(w.deps);
    expect(w.finalized).toEqual(["succeeded"]);
    expect(w.muse.createVideo).not.toHaveBeenCalled();
  });

  it("reviews media after the bounded retry budget", async () => {
    const w = world({
      kind: "video",
      provider_model: "muse-video",
      status: "running",
      dispatch_state: "confirmed",
      provider_job_id: "task",
      attempts: LIMITS.maxMediaAttempts - 1,
    });
    w.muse.pollVideo.mockResolvedValue({
      state: "completed",
      videoUrl: "https://muse.example/v1/media/video.mp4",
    });
    vi.mocked(w.deps.media.saveFromUrl).mockResolvedValue({
      ok: false,
      code: "network",
      message: "down",
      transient: true,
    });
    await runTick(w.deps);
    expect(w.job.status).toBe("needs_review");
    expect(w.finalized).toEqual([]);
  });

  it("never calls the provider after losing the dispatch compare-and-set", async () => {
    const w = world();
    vi.mocked(w.store.markDispatching).mockResolvedValue(false);
    expect((await runTick(w.deps)).results).toEqual({ skipped: 1 });
    expect(w.muse.generateImage).not.toHaveBeenCalled();
  });

  it("rejects unsupported stored inputs before any provider request", async () => {
    const w = world({ provider_inputs: { image: "https://outside.example/private" } });
    await runTick(w.deps);
    expect(w.finalized).toEqual(["failed"]);
    expect(w.store.markDispatching).not.toHaveBeenCalled();
    expect(w.muse.generateImage).not.toHaveBeenCalled();
  });
  it("never resends or refunds an ambiguous video submission", async () => {
    const w = world({ kind: "video", provider_model: "muse-video" });
    w.muse.createVideo.mockResolvedValue({ kind: "uncertain", reason: "connection lost" });
    await runTick(w.deps);
    w.advance();
    await runTick(w.deps);
    expect(w.job.status).toBe("needs_review");
    expect(w.job.dispatch_state).toBe("uncertain");
    expect(w.muse.createVideo).toHaveBeenCalledTimes(1);
    expect(w.muse.pollVideo).not.toHaveBeenCalled();
    expect(w.finalized).toEqual([]);
  });

  it("holds an unavailable poll result for review without refund or redispatch", async () => {
    const w = world({
      kind: "video",
      provider_model: "muse-video",
      status: "running",
      dispatch_state: "confirmed",
      provider_job_id: "task",
    });
    w.muse.pollVideo.mockResolvedValue({ state: "unknown", reason: "network", pollAfterMs: null });
    await runTick(w.deps);
    w.advance();
    await runTick(w.deps);
    expect(w.job.status).toBe("needs_review");
    expect(w.muse.pollVideo).toHaveBeenCalledTimes(1);
    expect(w.muse.createVideo).not.toHaveBeenCalled();
    expect(w.finalized).toEqual([]);
  });
  it("uploads validated image bytes directly without a second media download", async () => {
    const w = world();
    const bytes = new Uint8Array([1, 2, 3]);
    const value = { imageUrl: "https://muse.example/v1/media/image.png", bytes, mime: "image/png" };
    w.muse.generateImage.mockResolvedValue({ kind: "accepted", value });
    w.deps.media.saveBytes = vi.fn(async () => ({
      ok: true as const,
      path: "owner/result.png",
      mime: "image/png",
      bytes: bytes.length,
    }));
    await runTick(w.deps);
    expect(w.deps.media.saveBytes).toHaveBeenCalledWith(
      expect.objectContaining({ id: w.job.id }),
      bytes,
    );
    expect(w.deps.media.saveFromUrl).not.toHaveBeenCalled();
    expect(w.finalized).toEqual(["succeeded"]);
  });

  it("does not regenerate or refund when direct image-byte storage fails", async () => {
    const w = world();
    const value = {
      imageUrl: "https://muse.example/v1/media/image.png",
      bytes: new Uint8Array([1]),
      mime: "image/png",
    };
    w.muse.generateImage.mockResolvedValue({ kind: "accepted", value });
    w.deps.media.saveBytes = vi.fn(async () => ({
      ok: false as const,
      code: "storage",
      message: "down",
      transient: true,
    }));
    await runTick(w.deps);
    w.advance();
    await runTick(w.deps);
    expect(w.job.status).toBe("needs_review");
    expect(w.muse.generateImage).toHaveBeenCalledTimes(1);
    expect(w.deps.media.saveFromUrl).not.toHaveBeenCalled();
    expect(w.finalized).toEqual([]);
  });
});
