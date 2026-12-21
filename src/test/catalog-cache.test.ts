import { afterEach, expect, it, vi } from "vitest";
import { cachePublicCatalog } from "@/lib/server/catalog-cache.server";

afterEach(() => { vi.useRealTimers(); });

it("shares a pending public read and refreshes the snapshot after ten seconds", async () => {
  vi.useFakeTimers();
  const read = vi.fn().mockResolvedValueOnce("first").mockResolvedValueOnce("next");
  const load = cachePublicCatalog(read);
  expect(await Promise.all([load(), load()])).toEqual(["first", "first"]);
  vi.advanceTimersByTime(9_999);
  expect(await load()).toBe("first");
  expect(read).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(1);
  expect(await load()).toBe("next");
  expect(read).toHaveBeenCalledTimes(2);
});

it("never serves an expired catalog on failure or caches a rejected request", async () => {
  vi.useFakeTimers();
  const read = vi.fn().mockResolvedValueOnce("old").mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce("fresh");
  const load = cachePublicCatalog(read);
  expect(await load()).toBe("old");
  vi.advanceTimersByTime(10_001);
  await expect(load()).rejects.toThrow("offline");
  expect(await load()).toBe("fresh");
});
