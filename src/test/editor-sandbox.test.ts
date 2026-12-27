import { afterEach, describe, expect, it } from "vitest";
import {
  acquireSandboxSlot,
  releaseSandboxSlot,
  sandboxSlotsBusy,
} from "@/lib/server/editor-sandbox.server";
import { MAX_CONCURRENT_SANDBOXES } from "@/lib/server/editor-analyze.server";

describe("shared editor sandbox semaphore", () => {
  afterEach(() => {
    while (sandboxSlotsBusy()) releaseSandboxSlot();
  });

  it("shares one cap for analysis and render work", async () => {
    const held = await Promise.all(
      Array.from({ length: MAX_CONCURRENT_SANDBOXES }, () => acquireSandboxSlot()),
    );
    expect(held).toHaveLength(MAX_CONCURRENT_SANDBOXES);
    expect(sandboxSlotsBusy()).toBe(true);

    let admitted = false;
    const queued = acquireSandboxSlot().then(() => {
      admitted = true;
    });
    await Promise.resolve();
    expect(admitted).toBe(false);

    releaseSandboxSlot();
    await queued;
    expect(admitted).toBe(true);
    expect(sandboxSlotsBusy()).toBe(true);
  });
});
