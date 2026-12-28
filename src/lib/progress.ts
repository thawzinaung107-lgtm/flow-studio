export type ProgressKind = "image" | "video" | "analyze" | "render";

const ACTIVE_STATUSES = new Set(["running", "needs_review", "analyzing", "rendering"]);

function elapsedSeconds(
  status: string,
  createdAt: string | null | undefined,
  updatedAt: string | null | undefined,
  nowMs: number,
) {
  const timestamp =
    (status === "running" || status === "rendering" ? updatedAt : undefined) ?? createdAt;
  if (!timestamp) return 0;
  const parsed = Date.parse(timestamp);
  if (!Number.isFinite(parsed)) return 0;
  return Math.max(0, (nowMs - parsed) / 1000);
}

export function estimateJobProgress(input: {
  status: string;
  kind?: ProgressKind;
  createdAt?: string | null;
  updatedAt?: string | null;
  nowMs?: number;
}): number {
  const status = input.status.toLowerCase();
  if (status === "succeeded" || status === "done") return 100;
  if (status === "failed" || status === "canceled" || status === "cancelled") return 0;

  const elapsed = elapsedSeconds(
    status,
    input.createdAt,
    input.updatedAt,
    input.nowMs ?? Date.now(),
  );
  let value: number;
  if (status === "queued") {
    value = Math.round(5 + 13 * (1 - Math.exp(-elapsed / 12)));
  } else if (status === "dispatching") {
    value = Math.round(20 + 8 * (1 - Math.exp(-elapsed / 8)));
  } else if (ACTIVE_STATUSES.has(status)) {
    const tau =
      input.kind === "image"
        ? 18
        : input.kind === "analyze"
          ? 25
          : input.kind === "render"
            ? 40
            : 75;
    value = Math.min(95, Math.round(30 + 65 * (1 - Math.exp(-elapsed / tau))));
  } else {
    value = 0;
  }
  return Math.min(100, Math.max(0, Math.round(value)));
}

export function batchPercent(done: number, total: number): number {
  if (total <= 0) return 0;
  return Math.min(100, Math.max(0, Math.round((done / total) * 100)));
}
