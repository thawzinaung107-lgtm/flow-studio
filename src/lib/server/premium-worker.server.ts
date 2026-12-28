import type { JobRow, WorkerDeps } from "./worker.server";
import type { PremiumResult, premiumSubmit } from "./premium-provider.server";
export type PremiumClient = {
  submit: typeof premiumSubmit;
  motionLink?: (user: string, id: string) => Promise<string>;
  poll: (id: string, model: string) => Promise<PremiumResult>;
};
export async function processPremium(deps: WorkerDeps, job: JobRow) {
  const { store, premium } = deps;
  const later = (seconds: number) => new Date(deps.now().getTime() + 1000 * seconds);
  const review = async (uncertain: boolean) => {
    await store.holdForReview(
      job.id,
      "premium_review",
      "Check this Premium request before taking any further action.",
      uncertain,
    );
    return "needs_review";
  };
  const fail = async () => {
    await store.finalize(job.id, "failed", {
      code: "premium_failed",
      message: "Premium generation unavailable. Your credits have been returned.",
    });
    return "failed_refunded";
  };
  const polling = job.status === "running";
  if (!premium) {
    await store.reschedule(job.id, later(120), { note: "Waiting for Premium service" });
    return "held_unconfigured";
  }
  let result: PremiumResult;
  if (polling) {
    if (!job.provider_job_id || !job.provider_model) return review(false);
    result = await premium
      .poll(job.provider_job_id, job.provider_model)
      .catch(() => ({ status: "review" as const }));
  } else {
    const v = job.provider_inputs as {
      images: string[];
      motionId?: string;
      maxCost?: number;
      duration: number;
      mode: string;
      resolution: string;
    };
    if (!job.provider_model || !job.aspect_ratio || !Array.isArray(v?.images)) return fail();
    const links = v.images.length
      ? await deps.inputs.linksFor(job, v.images)
      : { ok: true as const, urls: [] };
    if (!links.ok) return fail();
    const motionUrl = v.motionId
      ? await premium.motionLink?.(job.user_id, v.motionId).catch(() => undefined)
      : undefined;
    if (v.motionId && !motionUrl) return fail();
    if (!(await store.markDispatching(job.id, deps.workerId, null))) return "skipped";
    try {
      result = await premium.submit({
        model: job.provider_model,
        prompt: job.prompt,
        ratio: job.aspect_ratio,
        images: links.urls,
        duration: v.duration,
        resolution: v.resolution,
        mode: v.mode,
        motionUrl,
        maxCost: v.maxCost,
      });
    } catch {
      return review(true);
    }
  }
  if (result.status === "failed") return fail();
  if (result.status === "review") return review(!polling);
  if (result.status === "pending") {
    if (!polling) await store.markRunning(job.id, result.id, later(15));
    else if (
      job.poll_count >= 120 ||
      deps.now().getTime() - Date.parse(job.dispatched_at ?? job.created_at) > 2 * 3600000
    )
      return review(false);
    else await store.reschedule(job.id, later(45), { poll_count: job.poll_count + 1 });
    return "running";
  }
  const saved = await deps.media.saveFromUrl(job, result.url, []);
  if (!saved.ok) {
    if (polling && saved.transient && job.attempts < 3) {
      await store.reschedule(job.id, later(15), { attempts: job.attempts + 1 });
      return "retry_media";
    }
    return review(false);
  }
  await store.finalize(job.id, "succeeded", {
    path: saved.path,
    mime: saved.mime,
    bytes: saved.bytes,
  });
  return "succeeded";
}
