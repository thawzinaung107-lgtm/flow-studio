import { describe, expect, it } from "vitest";
import { batchPercent, estimateJobProgress } from "@/lib/progress";

const now = Date.parse("2026-01-01T00:00:00.000Z");
const at = (seconds: number) => new Date(now - seconds * 1000).toISOString();

describe("estimateJobProgress", () => {
  it("estimates each active phase and terminal status", () => {
    expect(estimateJobProgress({ status: "queued", createdAt: at(0), nowMs: now })).toBe(5);
    expect(estimateJobProgress({ status: "dispatching", createdAt: at(0), nowMs: now })).toBe(20);
    expect(
      estimateJobProgress({ status: "running", kind: "image", createdAt: at(18), nowMs: now }),
    ).toBe(71);
    expect(
      estimateJobProgress({ status: "running", kind: "video", createdAt: at(75), nowMs: now }),
    ).toBe(71);
    expect(
      estimateJobProgress({ status: "running", kind: "analyze", createdAt: at(25), nowMs: now }),
    ).toBe(71);
    expect(
      estimateJobProgress({ status: "rendering", kind: "render", createdAt: at(40), nowMs: now }),
    ).toBe(71);
    expect(
      estimateJobProgress({ status: "needs_review", kind: "image", createdAt: at(18), nowMs: now }),
    ).toBe(71);
    expect(estimateJobProgress({ status: "succeeded", createdAt: at(100), nowMs: now })).toBe(100);
    expect(estimateJobProgress({ status: "done", createdAt: at(100), nowMs: now })).toBe(100);
    expect(estimateJobProgress({ status: "failed", createdAt: at(100), nowMs: now })).toBe(0);
    expect(estimateJobProgress({ status: "canceled", createdAt: at(100), nowMs: now })).toBe(0);
    expect(estimateJobProgress({ status: "cancelled", createdAt: at(100), nowMs: now })).toBe(0);
  });

  it("is monotonic and caps active work at 95", () => {
    const values = [0, 5, 20, 60, 300, 3600].map((seconds) =>
      estimateJobProgress({ status: "running", kind: "video", createdAt: at(seconds), nowMs: now }),
    );
    expect(values).toEqual([...values].sort((a, b) => a - b));
    expect(values.at(-1)).toBe(95);
  });

  it("uses the running timestamp and safely handles bad timestamps", () => {
    expect(
      estimateJobProgress({
        status: "running",
        kind: "image",
        createdAt: at(300),
        updatedAt: at(0),
        nowMs: now,
      }),
    ).toBe(30);
    expect(estimateJobProgress({ status: "queued", createdAt: "bad", nowMs: now })).toBe(5);
    expect(estimateJobProgress({ status: "queued", nowMs: now })).toBe(5);
    expect(estimateJobProgress({ status: "queued", createdAt: at(-100), nowMs: now })).toBe(5);
  });
});

describe("batchPercent", () => {
  it("handles empty, normal, complete and overflow batches", () => {
    expect(batchPercent(0, 0)).toBe(0);
    expect(batchPercent(3, 5)).toBe(60);
    expect(batchPercent(5, 5)).toBe(100);
    expect(batchPercent(8, 5)).toBe(100);
    expect(batchPercent(-1, 5)).toBe(0);
  });
});
