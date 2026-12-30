import { describe, expect, it } from "vitest";
import { JPI_MODEL } from "@/lib/server/jcsdo.server";
import type { FlowClient, FlowResult } from "@/lib/server/flow2api.server";
import type { DispatchOutcome } from "@/lib/server/http.server";
import type {
  PollOutcome,
  TopApi,
  VideoPollOutcome,
  VideoRequest,
} from "@/lib/server/topapi.server";
import {
  LIMITS,
  nextProgressWait,
  runOwnerTick,
  runTick,
  type JobRow,
  type SandboxLease,
  type WorkerDeps,
  type WorkerStore,
} from "@/lib/server/worker.server";

type Row = JobRow & {
  locked_by: string | null;
  next_run_at: number;
  sandbox_id: string | null;
  error_code: string | null;
};

/** In-memory stand-in for the database with the same rules: one wallet movement closes a job, once. */
function makeWorld(
  seed: Partial<Row>[],
  opts: { enabled?: boolean; image?: boolean; topapiVideo?: boolean; sandboxes?: boolean } = {},
) {
  let clock = Date.parse("2026-01-01T00:00:00Z");
  const jobs = new Map<string, Row>();
  const ledger: { job: string; kind: "settle" | "refund" }[] = [];
  const leases = new Map<string, { sandboxId: string; open: boolean }>();
  const sandbox = { id: "sb-1", alias: "flow-a1", envKey: "A1", max: 1, healthy: true };
  seed.forEach((s, i) => {
    const id = s.id ?? `job-${i}`;
    jobs.set(id, {
      id,
      user_id: "u1",
      kind: "image",
      provider: s.kind === "video" ? "flow2api" : "topapi",
      provider_inputs: {},
      provider_service: "grok",
      provider_quality: "medium",
      provider_model: null,
      prompt: "p",
      aspect_ratio: "1:1",
      status: "queued",
      dispatch_state: "none",
      provider_job_id: null,
      attempts: 0,
      poll_count: 0,
      created_at: new Date(clock).toISOString(),
      dispatched_at: null,
      locked_by: null,
      next_run_at: clock,
      sandbox_id: null,
      error_code: null,
      ...s,
    });
  });
  const get = (id: string) => jobs.get(id)!;

  const store: WorkerStore = {
    async recoverStale() {
      return 0;
    },
    async claim(workerId, limit) {
      const due = [...jobs.values()]
        .filter(
          (j) => ["queued", "running"].includes(j.status) && j.next_run_at <= clock && !j.locked_by,
        )
        .slice(0, limit);
      due.forEach((j) => (j.locked_by = workerId));
      return due.map((j) => ({ ...j }));
    },
    async claimOwn(userId, workerId, limit) {
      const due = [...jobs.values()]
        .filter(
          (j) =>
            j.user_id === userId &&
            j.provider === "topapi" &&
            ["queued", "running"].includes(j.status) &&
            j.next_run_at <= clock &&
            !j.locked_by,
        )
        .slice(0, Math.min(limit, 3));
      due.forEach((j) => (j.locked_by = workerId));
      return due.map((j) => ({ ...j }));
    },
    async getSettings() {
      const on = opts.enabled ?? true;
      return {
        image_generation_enabled: opts.image ?? on,
        video_generation_enabled: on,
        topapi_video_enabled: opts.topapiVideo ?? on,
        commercial_terms_verified: on,
      };
    },
    async markDispatching(id, workerId, sandboxId) {
      const j = get(id);
      if (j.status !== "queued" || j.dispatch_state !== "none" || j.locked_by !== workerId)
        return false;
      Object.assign(j, {
        status: "dispatching",
        dispatch_state: "sending",
        sandbox_id: sandboxId,
        dispatched_at: new Date(clock).toISOString(),
      });
      return true;
    },
    async markRunning(id, providerJobId, next) {
      Object.assign(get(id), {
        status: "running",
        dispatch_state: "confirmed",
        provider_job_id: providerJobId,
        next_run_at: next.getTime(),
        locked_by: null,
      });
    },
    async reschedule(id, next, patch) {
      const j = get(id);
      if (!["queued", "running"].includes(j.status)) return;
      Object.assign(j, {
        next_run_at: next.getTime(),
        locked_by: null,
        ...(patch.attempts !== undefined ? { attempts: patch.attempts } : {}),
        ...(patch.poll_count !== undefined ? { poll_count: patch.poll_count } : {}),
      });
    },
    async holdForReview(id, code, _m, uncertain) {
      Object.assign(get(id), {
        status: "needs_review",
        error_code: code,
        locked_by: null,
        ...(uncertain ? { dispatch_state: "uncertain" } : {}),
      });
    },
    async finalize(id, outcome, detail) {
      const j = get(id);
      if (["succeeded", "failed", "canceled"].includes(j.status)) return;
      ledger.push({ job: id, kind: outcome === "succeeded" ? "settle" : "refund" });
      Object.assign(j, { status: outcome, error_code: detail.code ?? null, locked_by: null });
      const lease = leases.get(id);
      if (lease) lease.open = false;
    },
    async acquireSandbox(jobId): Promise<SandboxLease | null> {
      calls.acquire++;
      const live = [...leases.values()].filter((l) => l.open).length;
      if (opts.sandboxes === false || !sandbox.healthy || live >= sandbox.max || leases.has(jobId))
        return null;
      leases.set(jobId, { sandboxId: sandbox.id, open: true });
      return { sandboxId: sandbox.id, alias: sandbox.alias, envKey: sandbox.envKey };
    },
    async releaseSandbox(jobId, dispatched) {
      if (dispatched) {
        const l = leases.get(jobId);
        if (l) l.open = false;
      } else leases.delete(jobId);
    },
    async reportSandbox(_id, ok) {
      sandbox.healthy = ok;
    },
  };

  const calls = {
    imageKeys: [] as string[],
    generate: 0,
    getJob: 0,
    flow: 0,
    acquire: 0,
    video: [] as VideoRequest[],
    videoPoll: [] as string[],
    saved: [] as string[],
    links: [] as { user: string; ids: string[] }[],
  };
  let nextLinks: Awaited<ReturnType<WorkerDeps["inputs"]["linksFor"]>> | null = null;
  let nextVideo: DispatchOutcome<{ jobId: string; pollAfterMs: number | null }> = {
    kind: "accepted",
    value: { jobId: "vid-1", pollAfterMs: null },
  };
  let nextVideoPoll: VideoPollOutcome = { state: "pending", pollAfterMs: null };
  let nextGenerate: DispatchOutcome<{ jobId: string; pollAfterMs: number | null }> = {
    kind: "accepted",
    value: { jobId: "prov-1", pollAfterMs: null },
  };
  let nextPoll: PollOutcome = { state: "pending", pollAfterMs: null };
  let nextFlow: FlowResult = {
    kind: "accepted",
    value: { type: "inline", mime: "video/mp4", base64: "AAAA" },
  };
  let catalog: unknown = {
    data: [
      { service: "grok", type: "image", qualities: ["standard", "medium", "plus", "quality"] },
    ],
  };
  let flowConfigured = true;

  const topapi: TopApi = {
    async listModels() {
      return { ok: true, catalog };
    },
    async generate(req) {
      calls.generate++;
      calls.imageKeys.push(req.idempotencyKey);
      return nextGenerate;
    },
    async getJob() {
      calls.getJob++;
      return nextPoll;
    },
    async generateVideo(req) {
      calls.video.push(req);
      return nextVideo;
    },
    async getVideoJob(id) {
      calls.videoPoll.push(id);
      return nextVideoPoll;
    },
    checkMusicSupport() {
      return false;
    },
    async generateMusic() {
      return { kind: "rejected", code: "unsupported", message: "unsupported" };
    },
    async getMusicJob() {
      return { state: "unrecognized", reason: "unsupported" };
    },
  };
  const flow: FlowClient = {
    async listModels() {
      return { ok: true, models: ["veo-3.1-fast"] };
    },
    async generate() {
      calls.flow++;
      return nextFlow;
    },
  };
  let mediaResult: Awaited<ReturnType<WorkerDeps["media"]["saveFromUrl"]>> = {
    ok: true,
    path: "u1/x.png",
    mime: "image/png",
    bytes: 12,
  };
  const deps = (workerId = "w1", withTopApi = true): WorkerDeps => ({
    store,
    inputs: {
      linksFor: async (job, ids) => {
        calls.links.push({ user: job.user_id, ids });
        return (
          nextLinks ?? {
            ok: true,
            urls: ids.map((id) => `https://files.example.com/sign/${id}?token=secret-${id}`),
          }
        );
      },
    },
    topapi: withTopApi ? topapi : null,
    flowFor: () => (flowConfigured ? { client: flow, host: "gw.example.com" } : null),
    media: {
      saveFromUrl: async (_job, url) => {
        calls.saved.push(url);
        return mediaResult;
      },
      saveInline: async () => mediaResult,
    },
    now: () => new Date(clock),
    workerId,
  });

  return {
    get,
    ledger,
    leases,
    calls,
    sandbox,
    deps,
    advance: (seconds: number) => {
      clock += seconds * 1000;
    },
    set: {
      generate: (v: typeof nextGenerate) => {
        nextGenerate = v;
      },
      poll: (v: PollOutcome) => {
        nextPoll = v;
      },
      flow: (v: FlowResult) => {
        nextFlow = v;
      },
      video: (v: typeof nextVideo) => {
        nextVideo = v;
      },
      links: (v: typeof nextLinks) => {
        nextLinks = v;
      },
      videoPoll: (v: VideoPollOutcome) => {
        nextVideoPoll = v;
      },
      catalog: (v: unknown) => {
        catalog = v;
      },
      media: (v: typeof mediaResult) => {
        mediaResult = v;
      },
      flowConfigured: (v: boolean) => {
        flowConfigured = v;
      },
    },
  };
}

describe("image job lifecycle", () => {
  it("dispatches once, polls, stores the result and charges exactly once", async () => {
    const w = makeWorld([{ id: "a" }]);
    await runTick(w.deps());
    expect(w.get("a")).toMatchObject({
      status: "running",
      dispatch_state: "confirmed",
      provider_job_id: "prov-1",
    });
    w.advance(10);
    await runTick(w.deps());
    expect(w.get("a").status).toBe("running");
    w.set.poll({ state: "completed", imageUrl: "https://cdn.topapi.tech/a.png" });
    w.advance(60);
    await runTick(w.deps());
    w.advance(60);
    await runTick(w.deps());
    expect(w.get("a").status).toBe("succeeded");
    expect(w.calls.generate).toBe(1);
    expect(w.ledger).toEqual([{ job: "a", kind: "settle" }]);
  });

  it("returns the credits once when the provider reports a failure", async () => {
    const w = makeWorld([{ id: "a" }]);
    await runTick(w.deps());
    w.set.poll({ state: "failed", code: "policy", message: "blocked", retryable: true });
    w.advance(10);
    await runTick(w.deps());
    w.advance(600);
    await runTick(w.deps());
    expect(w.get("a")).toMatchObject({ status: "failed", error_code: "policy" });
    expect(w.calls.generate).toBe(1);
    expect(w.ledger).toEqual([{ job: "a", kind: "refund" }]);
  });

  it("returns the credits when the provider definitely rejects the request", async () => {
    const w = makeWorld([{ id: "a" }]);
    w.set.generate({ kind: "rejected", code: "invalid", message: "bad" });
    await runTick(w.deps());
    expect(w.get("a").status).toBe("failed");
    expect(w.ledger).toEqual([{ job: "a", kind: "refund" }]);
  });

  it("holds an ambiguous dispatch for review and never sends it again", async () => {
    const w = makeWorld([{ id: "a" }]);
    w.set.generate({ kind: "uncertain", reason: "timed out" });
    await runTick(w.deps());
    expect(w.get("a")).toMatchObject({ status: "needs_review", dispatch_state: "uncertain" });
    w.set.generate({ kind: "accepted", value: { jobId: "prov-2", pollAfterMs: null } });
    for (let i = 0; i < 5; i++) {
      w.advance(3600);
      await runTick(w.deps());
    }
    expect(w.calls.generate).toBe(1);
    expect(w.ledger).toEqual([]); // credits stay reserved until a person decides
  });

  it("two workers racing for the same job send one request", async () => {
    const w = makeWorld([{ id: "a" }]);
    await Promise.all([runTick(w.deps("w1")), runTick(w.deps("w2"))]);
    expect(w.calls.generate).toBe(1);
  });

  it("refuses a model option the provider's list doesn't name, without calling generate", async () => {
    const w = makeWorld([{ id: "a", provider_quality: "quality" }]);
    w.set.catalog({ data: [{ service: "grok", type: "image", qualities: ["standard"] }] });
    await runTick(w.deps());
    expect(w.get("a")).toMatchObject({ status: "failed", error_code: "quality_unavailable" });
    expect(w.calls.generate).toBe(0);
    expect(w.ledger).toEqual([{ job: "a", kind: "refund" }]);
  });

  it("calls nothing while generation is switched off or the key is missing", async () => {
    const off = makeWorld([{ id: "a" }], { enabled: false });
    await runTick(off.deps());
    expect(off.get("a").status).toBe("queued");
    expect(off.calls.generate).toBe(0);
    const noKey = makeWorld([{ id: "a" }]);
    await runTick(noKey.deps("w1", false));
    expect(noKey.get("a").status).toBe("queued");
    expect(noKey.calls.generate).toBe(0);
  });

  it("holds a finished job whose file can't be stored safely instead of charging or resending", async () => {
    const w = makeWorld([{ id: "a" }]);
    await runTick(w.deps());
    w.set.poll({ state: "completed", imageUrl: "https://evil.example/a.png" });
    w.set.media({
      ok: false,
      code: "unsafe_media_host",
      message: "host not allowed",
      transient: false,
    });
    w.advance(10);
    await runTick(w.deps());
    expect(w.get("a")).toMatchObject({ status: "needs_review", error_code: "unsafe_media_host" });
    expect(w.ledger).toEqual([]);
    expect(w.calls.generate).toBe(1);
  });

  it("holds a job that never finishes polling", async () => {
    const w = makeWorld([{ id: "a" }]);
    await runTick(w.deps());
    w.advance(LIMITS.maxPollMs / 1000 + 60);
    await runTick(w.deps());
    expect(w.get("a")).toMatchObject({ status: "needs_review", error_code: "poll_timeout" });
  });
});

describe("video job lifecycle", () => {
  const video = {
    kind: "video",
    provider_service: null,
    provider_quality: null,
    provider_model: "veo-3.1-fast",
    aspect_ratio: null,
  };

  it("takes a sandbox lease, generates once, stores and releases", async () => {
    const w = makeWorld([{ id: "v", ...video }]);
    await runTick(w.deps());
    expect(w.get("v")).toMatchObject({ status: "succeeded", sandbox_id: "sb-1" });
    expect(w.calls.flow).toBe(1);
    expect(w.calls.generate).toBe(0); // video never touches the image provider
    expect(w.leases.get("v")?.open).toBe(false);
    expect(w.ledger).toEqual([{ job: "v", kind: "settle" }]);
  });

  it("respects max concurrency: the second job waits for capacity", async () => {
    const w = makeWorld([
      { id: "v1", ...video },
      { id: "v2", ...video },
    ]);
    w.set.flow({ kind: "uncertain", reason: "timed out" });
    w.sandbox.max = 1;
    // Hold v1's lease open by making acquire for v2 see it as live.
    const deps = w.deps();
    const original = deps.store.releaseSandbox;
    deps.store.releaseSandbox = async () => undefined;
    await runTick(deps);
    deps.store.releaseSandbox = original;
    const states = [w.get("v1").status, w.get("v2").status].sort();
    expect(states).toEqual(["needs_review", "queued"]);
    expect(w.calls.flow).toBe(1);
  });

  it("holds an uncertain video dispatch, marks the sandbox unhealthy and doesn't resend", async () => {
    const w = makeWorld([{ id: "v", ...video }]);
    w.set.flow({ kind: "uncertain", reason: "timed out" });
    await runTick(w.deps());
    expect(w.get("v")).toMatchObject({ status: "needs_review", dispatch_state: "uncertain" });
    expect(w.sandbox.healthy).toBe(false);
    w.advance(3600);
    await runTick(w.deps());
    expect(w.calls.flow).toBe(1);
    expect(w.ledger).toEqual([]);
  });

  it("fails closed when the sandbox's server settings are missing: nothing sent, lease dropped", async () => {
    const w = makeWorld([{ id: "v", ...video }]);
    w.set.flowConfigured(false);
    await runTick(w.deps());
    expect(w.get("v").status).toBe("queued");
    expect(w.calls.flow).toBe(0);
    expect(w.leases.has("v")).toBe(false);
    expect(w.sandbox.healthy).toBe(false);
  });

  it("returns the credits when no capacity appears in time", async () => {
    const w = makeWorld([{ id: "v", ...video }]);
    w.sandbox.healthy = false;
    await runTick(w.deps());
    expect(w.get("v").status).toBe("queued");
    w.advance(LIMITS.maxCapacityWaitMs / 1000 + 60);
    await runTick(w.deps());
    expect(w.get("v")).toMatchObject({ status: "failed", error_code: "no_capacity" });
    expect(w.ledger).toEqual([{ job: "v", kind: "refund" }]);
  });
});

describe("TopAPI video job lifecycle", () => {
  const VEO = { data: { video: { byService: { veo: { modelFamilies: ["omniFlash"] } } } } };
  const ID = "0b9c1c1e-5a0e-4f4e-9d3a-2f4a6f1f0a11";
  const clip = (over: Partial<Row> = {}): Partial<Row> => ({
    id: ID,
    kind: "video",
    provider: "topapi",
    provider_service: "veo",
    provider_quality: null,
    provider_model: "omniFlash",
    aspect_ratio: "9:16",
    provider_inputs: { duration: 10, video_image_mode: "text", voice: "aria" },
    ...over,
  });
  const mp4 = { ok: true as const, path: `u1/${ID}.mp4`, mime: "video/mp4", bytes: 2048 };

  it("runs with no Flow sandbox and the image switch off, keyed by the job id, and charges once", async () => {
    const w = makeWorld([clip()], { image: false, sandboxes: false });
    w.set.catalog(VEO);
    w.set.media(mp4);
    await runTick(w.deps());
    expect(w.get(ID)).toMatchObject({
      status: "running",
      dispatch_state: "confirmed",
      provider_job_id: "vid-1",
      sandbox_id: null,
    });
    expect(w.calls.video).toEqual([
      {
        idempotencyKey: ID,
        prompt: "p",
        service: "veo",
        modelFamily: "omniFlash",
        aspectRatio: "9:16",
        inputs: { duration: 10, video_image_mode: "text", voice: "aria" },
      },
    ]);
    w.advance(30);
    await runTick(w.deps());
    expect(w.get(ID).status).toBe("running");
    w.set.videoPoll({ state: "completed", videoUrl: "https://cdn.topapi.tech/v.mp4" });
    w.advance(120);
    await runTick(w.deps());
    w.advance(120);
    await runTick(w.deps());
    expect(w.get(ID).status).toBe("succeeded");
    expect(w.calls.saved).toEqual(["https://cdn.topapi.tech/v.mp4"]);
    expect(w.ledger).toEqual([{ job: ID, kind: "settle" }]);
    // Never the image poller, the image endpoint, a sandbox or Flow.
    expect(w.calls).toMatchObject({ generate: 0, getJob: 0, flow: 0, acquire: 0 });
    expect(w.calls.video).toHaveLength(1);
    expect(w.leases.size).toBe(0);
  });

  it("waits for the provider's own polling hint before asking again", async () => {
    const w = makeWorld([clip()]);
    w.set.catalog(VEO);
    w.set.video({ kind: "accepted", value: { jobId: "vid-1", pollAfterMs: 45_000 } });
    await runTick(w.deps());
    w.advance(40);
    await runTick(w.deps());
    expect(w.calls.videoPoll).toHaveLength(0);
    w.set.videoPoll({ state: "pending", pollAfterMs: 90_000 });
    w.advance(10);
    await runTick(w.deps());
    expect(w.calls.videoPoll).toEqual(["vid-1"]);
    w.advance(80);
    await runTick(w.deps());
    expect(w.calls.videoPoll).toHaveLength(1);
    w.advance(15);
    await runTick(w.deps());
    expect(w.calls.videoPoll).toHaveLength(2);
  });

  it("stays queued and calls nothing while its own switch is off, even with Flow video on", async () => {
    const w = makeWorld(
      [clip(), { id: "flow", kind: "video", provider_model: "veo-3.1-fast", aspect_ratio: null }],
      { topapiVideo: false },
    );
    w.set.catalog(VEO);
    await runTick(w.deps());
    expect(w.get(ID).status).toBe("queued");
    expect(w.calls.video).toHaveLength(0);
    expect(w.get("flow").status).toBe("succeeded");
    expect(w.calls.flow).toBe(1);
  });

  it("waits when the TopAPI key is missing instead of going to Flow", async () => {
    const w = makeWorld([clip()]);
    await runTick(w.deps("w1", false));
    expect(w.get(ID).status).toBe("queued");
    expect(w.calls).toMatchObject({ flow: 0, acquire: 0 });
    expect(w.ledger).toEqual([]);
  });

  it("holds a timeout or an in-progress conflict for review: no resend, no other provider, no refund", async () => {
    const w = makeWorld([clip()]);
    w.set.catalog(VEO);
    w.set.video({
      kind: "uncertain",
      reason: "provider says a request with this key is already in progress",
    });
    await runTick(w.deps());
    expect(w.get(ID)).toMatchObject({
      status: "needs_review",
      dispatch_state: "uncertain",
      error_code: "dispatch_uncertain",
    });
    w.advance(3600);
    await runTick(w.deps());
    await runTick(w.deps("w2"));
    expect(w.calls.video).toHaveLength(1);
    expect(w.calls).toMatchObject({ flow: 0, acquire: 0, generate: 0 });
    expect(w.ledger).toEqual([]);
  });

  it("returns the credits once on a definite rejection or a reported failure", async () => {
    const a = makeWorld([clip()]);
    a.set.catalog(VEO);
    a.set.video({ kind: "rejected", code: "http_422", message: "bad" });
    await runTick(a.deps());
    a.advance(600);
    await runTick(a.deps());
    expect(a.ledger).toEqual([{ job: ID, kind: "refund" }]);

    const b = makeWorld([clip()]);
    b.set.catalog(VEO);
    await runTick(b.deps());
    b.set.videoPoll({ state: "failed", code: "policy", message: "blocked", retryable: false });
    b.advance(60);
    await runTick(b.deps());
    b.advance(600);
    await runTick(b.deps());
    expect(b.get(ID).status).toBe("failed");
    expect(b.ledger).toEqual([{ job: ID, kind: "refund" }]);
  });

  it("refuses with a refund, without calling generate, when the model list doesn't name the model", async () => {
    const w = makeWorld([clip()]);
    w.set.catalog({ data: { video: { byService: { veo: { modelFamilies: ["veo3"] } } } } });
    await runTick(w.deps());
    expect(w.get(ID)).toMatchObject({ status: "failed", error_code: "model_unavailable" });
    expect(w.calls.video).toHaveLength(0);
    expect(w.ledger).toEqual([{ job: ID, kind: "refund" }]);
  });

  it("holds an unknown result shape or an unsafe file for review instead of charging or refunding", async () => {
    const a = makeWorld([clip()]);
    a.set.catalog(VEO);
    await runTick(a.deps());
    a.set.videoPoll({
      state: "unrecognized",
      reason: "completed without a video link we recognise",
    });
    a.advance(60);
    await runTick(a.deps());
    expect(a.get(ID)).toMatchObject({
      status: "needs_review",
      error_code: "unrecognized_response",
    });
    expect(a.ledger).toEqual([]);

    const b = makeWorld([clip()]);
    b.set.catalog(VEO);
    await runTick(b.deps());
    b.set.videoPoll({ state: "completed", videoUrl: "https://evil.example.com/v.mp4" });
    b.set.media({
      ok: false,
      code: "unsafe_media_host",
      message: "host not allowed",
      transient: false,
    });
    b.advance(60);
    await runTick(b.deps());
    expect(b.get(ID)).toMatchObject({ status: "needs_review", error_code: "unsafe_media_host" });
    expect(b.ledger).toEqual([]);
  });

  it("keeps Flow2API clips on Flow2API: a sandbox lease, one call, never TopAPI", async () => {
    const w = makeWorld([
      { id: "flow", kind: "video", provider_model: "veo-3.1-fast", aspect_ratio: null },
    ]);
    w.set.catalog(VEO);
    await runTick(w.deps());
    expect(w.get("flow")).toMatchObject({ status: "succeeded", sandbox_id: "sb-1" });
    expect(w.calls.flow).toBe(1);
    expect(w.calls.video).toHaveLength(0);
    expect(w.calls.videoPoll).toHaveLength(0);
  });

  it("returns the credits for a provider it doesn't know, without sending it anywhere", async () => {
    const w = makeWorld([
      { id: "x", kind: "video", provider: "other", provider_model: "veo-3.1-fast" },
    ]);
    await runTick(w.deps());
    expect(w.get("x")).toMatchObject({ status: "failed", error_code: "unknown_provider" });
    expect(w.calls).toMatchObject({ flow: 0, acquire: 0, generate: 0 });
    expect(w.ledger).toEqual([{ job: "x", kind: "refund" }]);
  });
});

describe("TopAPI image-to-video", () => {
  const VEO = { data: { video: { byService: { veo: { modelFamilies: ["omniFlash"] } } } } };
  const ID = "0b9c1c1e-5a0e-4f4e-9d3a-2f4a6f1f0a11";
  const A = "11111111-1111-4111-8111-111111111111";
  const B = "22222222-2222-4222-8222-222222222222";
  const clip = (inputs: Record<string, unknown>, over: Partial<Row> = {}): Partial<Row> => ({
    id: ID,
    kind: "video",
    provider: "topapi",
    provider_service: "veo",
    provider_quality: null,
    provider_model: "omniFlash",
    aspect_ratio: "16:9",
    provider_inputs: { duration: 10, ...inputs },
    ...over,
  });

  it("signs the job owner's own images right before the one request, in the stored order", async () => {
    const w = makeWorld([
      clip({ video_image_mode: "startAndEnd", images: [B, A] }, { user_id: "owner-7" }),
    ]);
    w.set.catalog(VEO);
    await runTick(w.deps());
    expect(w.calls.links).toEqual([{ user: "owner-7", ids: [B, A] }]);
    expect(w.calls.video).toHaveLength(1);
    expect(w.calls.video[0]).toMatchObject({
      idempotencyKey: ID,
      inputs: { duration: 10, video_image_mode: "startAndEnd", images: [B, A] },
    });
    expect(w.calls.video[0]?.images).toEqual([
      `https://files.example.com/sign/${B}?token=secret-${B}`,
      `https://files.example.com/sign/${A}?token=secret-${A}`,
    ]);
    expect(w.get(ID)).toMatchObject({ status: "running", provider_job_id: "vid-1" });
    // Later passes only poll: no new links, no second request.
    w.advance(60);
    await runTick(w.deps());
    expect(w.calls.links).toHaveLength(1);
    expect(w.calls.video).toHaveLength(1);
    expect(w.calls.videoPoll).toEqual(["vid-1"]);
  });

  it("asks for no links and sends no images for a text clip", async () => {
    const w = makeWorld([clip({ video_image_mode: "text" })]);
    w.set.catalog(VEO);
    await runTick(w.deps());
    expect(w.calls.links).toHaveLength(0);
    expect(w.calls.video[0]).not.toHaveProperty("images");
  });

  it("returns the credits, sending nothing, when an image is gone", async () => {
    const w = makeWorld([clip({ video_image_mode: "startFrame", images: [A] })]);
    w.set.catalog(VEO);
    w.set.links({ ok: false, reason: "missing" });
    await runTick(w.deps());
    expect(w.get(ID)).toMatchObject({ status: "failed", error_code: "inputs_missing" });
    expect(w.calls.video).toHaveLength(0);
    expect(w.ledger).toEqual([{ job: ID, kind: "refund" }]);
  });

  it("waits and tries again when links can't be made yet, then gives up with one refund", async () => {
    const w = makeWorld([clip({ video_image_mode: "reference", images: [A, B] })]);
    w.set.catalog(VEO);
    w.set.links({ ok: false, reason: "unavailable" });
    await runTick(w.deps());
    expect(w.get(ID)).toMatchObject({ status: "queued", dispatch_state: "none", attempts: 1 });
    expect(w.calls.video).toHaveLength(0);
    w.set.links(null);
    w.advance(600);
    await runTick(w.deps());
    expect(w.get(ID).status).toBe("running");
    expect(w.calls.video).toHaveLength(1);

    const g = makeWorld([clip({ video_image_mode: "reference", images: [A] })]);
    g.set.catalog(VEO);
    g.set.links({ ok: false, reason: "unavailable" });
    for (let i = 0; i < LIMITS.maxCatalogAttempts; i++) {
      await runTick(g.deps());
      g.advance(600);
    }
    expect(g.get(ID)).toMatchObject({ status: "failed", error_code: "inputs_unavailable" });
    expect(g.calls.video).toHaveLength(0);
    expect(g.ledger).toEqual([{ job: ID, kind: "refund" }]);
  });

  it("refunds a stored shape it doesn't know without asking for links or calling the provider", async () => {
    for (const inputs of [
      { video_image_mode: "startFrame" },
      { video_image_mode: "startAndEnd", images: [A] },
      { video_image_mode: "morph", images: [A] },
      { video_image_mode: "reference", images: ["https://evil.example.com/a.png"] },
      { video_image_mode: "text", images: [A] },
    ]) {
      const w = makeWorld([clip(inputs)]);
      w.set.catalog(VEO);
      await runTick(w.deps());
      expect(w.get(ID)).toMatchObject({ status: "failed", error_code: "unsupported_request" });
      expect(w.calls.links).toHaveLength(0);
      expect(w.calls.video).toHaveLength(0);
      expect(w.ledger).toEqual([{ job: ID, kind: "refund" }]);
    }
  });

  it("holds an uncertain image-to-video request without a second call or a second set of links", async () => {
    const w = makeWorld([clip({ video_image_mode: "startFrame", images: [A] })]);
    w.set.catalog(VEO);
    w.set.video({
      kind: "uncertain",
      reason: `timeout fetching https://files.example.com/sign/${A}?token=secret-${A}`,
    });
    await runTick(w.deps());
    w.advance(900);
    await runTick(w.deps());
    expect(w.get(ID)).toMatchObject({ status: "needs_review", dispatch_state: "uncertain" });
    expect(w.calls.video).toHaveLength(1);
    expect(w.calls.links).toHaveLength(1);
    expect(w.ledger).toEqual([]);
  });
});

describe("answers that can't be read", () => {
  it("holds an image that finished without a usable link: no refund, no resend, no endless waiting", async () => {
    const w = makeWorld([{ id: "a" }]);
    await runTick(w.deps());
    expect(w.calls.imageKeys).toEqual(["a"]); // the one request is keyed by the job's own id
    w.set.poll({ state: "unrecognized", reason: "finished without an image link we recognise" });
    w.advance(10);
    await runTick(w.deps());
    expect(w.get("a")).toMatchObject({
      status: "needs_review",
      error_code: "unrecognized_response",
    });
    for (let i = 0; i < 4; i++) {
      w.advance(3600);
      await runTick(w.deps());
    }
    expect(w.calls.generate).toBe(1);
    expect(w.calls.getJob).toBe(1);
    expect(w.ledger).toEqual([]);
  });

  it("waits for the provider's hint between image status checks", async () => {
    const w = makeWorld([{ id: "a" }]);
    w.set.generate({ kind: "accepted", value: { jobId: "prov-1", pollAfterMs: 40_000 } });
    await runTick(w.deps());
    w.advance(30);
    await runTick(w.deps());
    expect(w.calls.getJob).toBe(0);
    w.set.poll({ state: "pending", pollAfterMs: 50_000 });
    w.advance(15);
    await runTick(w.deps());
    expect(w.calls.getJob).toBe(1);
    w.advance(45);
    await runTick(w.deps());
    expect(w.calls.getJob).toBe(1);
    w.advance(10);
    await runTick(w.deps());
    expect(w.calls.getJob).toBe(2);
  });
});

describe("a signed-in person's open app moving their own jobs", () => {
  const VEO = {
    data: [{ service: "grok", type: "image", qualities: ["medium"] }],
    video: { byService: { veo: { models: ["omniFlash"] } } },
  };
  const CLIP = "7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
  const clip: Partial<Row> = {
    id: CLIP,
    kind: "video",
    provider: "topapi",
    provider_service: "veo",
    provider_quality: null,
    provider_model: "omniFlash",
    aspect_ratio: "16:9",
    provider_inputs: { duration: 10, video_image_mode: "text" },
  };
  const flowClip: Partial<Row> = {
    id: "flow",
    kind: "video",
    provider: "flow2api",
    provider_service: null,
    provider_quality: null,
    provider_model: "veo-3.1-fast",
    aspect_ratio: null,
  };

  it("takes only that person's TopAPI jobs: nobody else's work and no Flow2API clip", async () => {
    const w = makeWorld([
      { id: "mine" },
      { id: "theirs", user_id: "u2" },
      flowClip,
      { ...clip, id: "their-clip", user_id: "u2" },
    ]);
    w.set.catalog(VEO);
    const report = await runOwnerTick(w.deps("tab-1"), "u1");
    expect(report.claimed).toBe(1);
    expect(w.get("mine").status).toBe("running");
    expect(w.get("theirs")).toMatchObject({ status: "queued", locked_by: null });
    expect(w.get("their-clip")).toMatchObject({ status: "queued", locked_by: null });
    expect(w.get("flow")).toMatchObject({ status: "queued", locked_by: null });
    expect(w.calls).toMatchObject({ generate: 1, flow: 0, acquire: 0 });
    expect(w.calls.video).toHaveLength(0);
  });

  it("hands back, untouched, anything a faulty claim returns for another person or provider", async () => {
    const w = makeWorld([{ id: "theirs", user_id: "u2" }, flowClip]);
    const deps = w.deps("tab-1");
    deps.store.claimOwn = (_user, worker, limit, lease) => deps.store.claim(worker, limit, lease);
    const report = await runOwnerTick(deps, "u1");
    expect(report.claimed).toBe(0);
    expect(w.get("theirs")).toMatchObject({ status: "queued", locked_by: null });
    expect(w.get("flow")).toMatchObject({ status: "queued", locked_by: null });
    expect(w.calls).toMatchObject({ generate: 0, flow: 0 });
  });

  it("two open tabs and the background worker racing still send and settle once", async () => {
    const w = makeWorld([clip]);
    w.set.catalog(VEO);
    w.set.media({ ok: true, path: `u1/${CLIP}.mp4`, mime: "video/mp4", bytes: 9 });
    await Promise.all([
      runOwnerTick(w.deps("tab-1"), "u1"),
      runOwnerTick(w.deps("tab-2"), "u1"),
      runTick(w.deps("bg")),
    ]);
    expect(w.calls.video).toHaveLength(1);
    expect(w.calls.video[0]?.idempotencyKey).toBe(CLIP);
    w.set.videoPoll({ state: "completed", videoUrl: "https://topapi.tech/media/v.mp4" });
    w.advance(60);
    await Promise.all([
      runOwnerTick(w.deps("tab-1"), "u1"),
      runOwnerTick(w.deps("tab-2"), "u1"),
      runTick(w.deps("bg")),
    ]);
    w.advance(60);
    await Promise.all([runOwnerTick(w.deps("tab-1"), "u1"), runTick(w.deps("bg"))]);
    expect(w.get(CLIP).status).toBe("succeeded");
    expect(w.calls.saved).toHaveLength(1);
    expect(w.calls.video).toHaveLength(1);
    expect(w.ledger).toEqual([{ job: CLIP, kind: "settle" }]);
  });

  it("a failure is refunded once however many tabs see it", async () => {
    const w = makeWorld([{ id: "a" }]);
    await runOwnerTick(w.deps("tab-1"), "u1");
    w.set.poll({ state: "failed", code: "policy", message: "blocked", retryable: false });
    w.advance(30);
    await Promise.all([runOwnerTick(w.deps("tab-1"), "u1"), runOwnerTick(w.deps("tab-2"), "u1")]);
    w.advance(30);
    await runOwnerTick(w.deps("tab-2"), "u1");
    expect(w.get("a").status).toBe("failed");
    expect(w.ledger).toEqual([{ job: "a", kind: "refund" }]);
  });

  it("is bounded: a few jobs per call, nothing asked of the provider before a job is due", async () => {
    const w = makeWorld(Array.from({ length: 6 }, (_, i) => ({ id: `j${i}` })));
    expect((await runOwnerTick(w.deps("tab-1"), "u1", 50)).claimed).toBe(LIMITS.ownerBatch);
    expect(w.calls.generate).toBe(LIMITS.ownerBatch);
    const idle = makeWorld([{ id: "a" }]);
    await runOwnerTick(idle.deps("tab-1"), "u1");
    for (let i = 0; i < 5; i++) await runOwnerTick(idle.deps("tab-1"), "u1"); // not due yet
    expect(idle.calls).toMatchObject({ generate: 1, getJob: 0 });
  });

  it("an uncertain send from the open app is held, never resent by the app or the worker", async () => {
    const w = makeWorld([{ id: "a" }]);
    w.set.generate({ kind: "uncertain", reason: "timed out" });
    await runOwnerTick(w.deps("tab-1"), "u1");
    expect(w.get("a")).toMatchObject({ status: "needs_review", dispatch_state: "uncertain" });
    w.set.generate({ kind: "accepted", value: { jobId: "prov-2", pollAfterMs: null } });
    for (let i = 0; i < 3; i++) {
      w.advance(3600);
      await runOwnerTick(w.deps("tab-1"), "u1");
      await runTick(w.deps("bg"));
    }
    expect(w.calls.generate).toBe(1);
    expect(w.ledger).toEqual([]);
  });

  it("keeps switches in force: nothing is sent while generation is off or TopAPI isn't connected", async () => {
    const off = makeWorld([{ id: "a" }], { enabled: false });
    await runOwnerTick(off.deps("tab-1"), "u1");
    const noKey = makeWorld([{ id: "a" }]);
    await runOwnerTick(noKey.deps("tab-1", false), "u1");
    expect([off.get("a").status, noKey.get("a").status]).toEqual(["queued", "queued"]);
    expect(off.calls.generate + noKey.calls.generate).toBe(0);
  });

  it("tells the open app when to ask next, within fixed bounds, and to stop when nothing is in progress", () => {
    const now = Date.parse("2026-01-01T00:00:00Z");
    expect(nextProgressWait([], now)).toBeNull();
    expect(nextProgressWait(["2026-01-01T00:00:01Z"], now)).toBe(4_000);
    expect(nextProgressWait(["2026-01-01T00:00:12Z", "2026-01-01T00:05:00Z"], now)).toBe(12_000);
    expect(nextProgressWait(["2026-01-01T01:00:00Z"], now)).toBe(30_000);
  });
});

describe("Scoped FPI media", () => {
  const image = {
    id: "still",
    kind: "image",
    provider: "flow2api",
    provider_model: "nano-banana-3",
    aspect_ratio: "4:3",
  };
  const id = "abcd0000-0000-4000-b000-000000000001";
  const clip = {
    id: "clip",
    kind: "video",
    provider: "flow2api",
    provider_model: "omni-1.2-flash",
    aspect_ratio: "9:16",
    provider_inputs: {
      video_image_mode: "reference",
      images: [id],
      duration: 5,
      resolution: "360p",
    },
  };
  it("routes images via the leased provider once", async () => {
    const w = makeWorld([image]);
    w.set.flow({ kind: "accepted", value: { type: "inline", mime: "image/png", base64: "AA==" } });
    await runTick(w.deps());
    await runTick(w.deps());
    expect(w.get("still").status).toBe("succeeded");
    expect(w.calls).toMatchObject({ flow: 1, generate: 0, acquire: 1 });
    expect(w.ledger).toHaveLength(1);
  });
  it("sends checked reference bytes with native controls, never signed links", async () => {
    const w = makeWorld([clip]);
    const d = w.deps();
    d.inputs.inlineFor = async (job, ids) => {
      expect(job.user_id).toBe("u1");
      expect(ids).toEqual([id]);
      return [{ mimeType: "image/png", data: "AA==" }];
    };
    const c = d.flowFor("A1")!.client;
    let options: unknown;
    c.generate = async (_m, _p, o) => {
      options = o;
      return { kind: "unrecognized" };
    };
    await runTick(d);
    expect(options).toEqual({
      job: "clip",
      ratio: "9:16",
      mode: "reference",
      seconds: 5,
      size: "360p",
      pictures: [{ mimeType: "image/png", data: "AA==" }],
    });
    expect(w.calls.links).toHaveLength(0);
    expect(w.get("clip").status).toBe("needs_review");
  });
  it("refunds missing inputs before dispatch", async () => {
    const w = makeWorld([clip]);
    await runTick(w.deps());
    expect(w.ledger).toEqual([{ job: "clip", kind: "refund" }]);
    expect(w.calls.flow).toBe(0);
  });
});

describe("JPI image recovery", () => {
  const job = { id: "spare", provider: "jcsdo", provider_model: JPI_MODEL, provider_quality: "1k" };
  it("uses the background worker once without TopAPI, video or sandbox calls", async () => {
    const w = makeWorld([job]);
    let calls = 0;
    const deps: WorkerDeps = {
      ...w.deps(),
      jcsdo: {
        async generate() {
          calls++;
          return { kind: "accepted", value: "https://api.jencastudio.com/media/images/one.png" };
        },
      },
    };
    expect((await runOwnerTick(deps, "u1")).claimed).toBe(0);
    await Promise.all([runTick(deps), runTick(deps)]);
    expect(calls).toBe(1);
    expect(w.ledger).toEqual([{ job: "spare", kind: "settle" }]);
    expect(w.calls).toMatchObject({ generate: 0, flow: 0, acquire: 0, video: [] });
  });
  it("does not substitute the current model for a mismatched job snapshot", async () => {
    const w = makeWorld([{ ...job, provider_model: "google/nano-banana-2" }]);
    let calls = 0;
    await runTick({
      ...w.deps(),
      jcsdo: {
        async generate() {
          calls++;
          throw new Error();
        },
      },
    });
    expect(calls).toBe(0);
    expect(w.ledger).toEqual([{ job: "spare", kind: "refund" }]);
  });
  it("never calls the recovery provider for video or disabled image generation", async () => {
    for (const w of [makeWorld([{ ...job, kind: "video" }]), makeWorld([job], { image: false })]) {
      let calls = 0;
      await runTick({
        ...w.deps(),
        jcsdo: {
          async generate() {
            calls++;
            throw new Error();
          },
        },
      });
      expect(calls).toBe(0);
    }
  });
  it("holds an ambiguous request or lost image for review, without replay or refund", async () => {
    for (const lost of [false, true]) {
      const w = makeWorld([job]);
      w.set.media({ ok: false, code: "storage", message: "lost", transient: true });
      let calls = 0;
      const deps: WorkerDeps = {
        ...w.deps(),
        jcsdo: {
          async generate() {
            calls++;
            return lost
              ? { kind: "accepted", value: "https://api.jencastudio.com/media/images/x" }
              : { kind: "uncertain", reason: "timeout" };
          },
        },
      };
      await runTick(deps);
      w.advance(3600);
      await runTick(deps);
      expect(w.get("spare").status).toBe("needs_review");
      expect(calls).toBe(1);
      expect(w.ledger).toEqual([]);
    }
  });
  it("refunds a definite rejection once", async () => {
    const w = makeWorld([job]);
    await runTick({
      ...w.deps(),
      jcsdo: {
        async generate() {
          return { kind: "rejected", code: "jpi_rejected_402", message: "Rejected" };
        },
      },
    });
    expect(w.ledger).toEqual([{ job: "spare", kind: "refund" }]);
  });
});

describe("Premium isolation", () => {
  const job = {
    id: "p",
    provider: "jcsdo",
    kind: "video",
    provider_model: "bytedance/seedance-2.5",
    provider_inputs: { duration: 5, mode: "t2v", resolution: "720p", images: [] },
  };
  it("submits once and saves without TopAPI or Flow", async () => {
    const w = makeWorld([job], { topapiVideo: false });
    let count = 0;
    const deps = w.deps("premium", false);
    deps.premium = {
      submit: async () => {
        count++;
        return { status: "pending", id: "17" };
      },
      poll: async (id, model) => {
        expect([id, model]).toEqual(["17", job.provider_model]);
        return { status: "done", url: "https://api.jencastudio.com/media/video.mp4" };
      },
    };
    await runTick(deps);
    w.advance(60);
    await runTick(deps);
    expect(count).toBe(1);
    expect(w.get("p").status).toBe("succeeded");
    expect(w.ledger).toEqual([{ job: "p", kind: "settle" }]);
  });
  it("does not resubmit uncertain requests or automatically refund", async () => {
    const w = makeWorld([job]);
    const deps = w.deps();
    let count = 0;
    deps.premium = {
      submit: async () => {
        count++;
        throw Error("lost");
      },
      poll: async () => ({ status: "review" }),
    };
    await runTick(deps);
    w.advance(999);
    await runTick(deps);
    expect(count).toBe(1);
    expect(w.get("p").status).toBe("needs_review");
    expect(w.ledger).toEqual([]);
  });
});
