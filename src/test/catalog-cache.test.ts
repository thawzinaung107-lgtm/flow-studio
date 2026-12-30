import { afterEach, expect, it, vi } from "vitest";
import { cachePublicCatalog, invalidatePublicCatalog } from "@/lib/server/catalog-cache.server";

afterEach(() => {
  vi.useRealTimers();
});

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
  const read = vi
    .fn()
    .mockResolvedValueOnce("old")
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce("fresh");
  const load = cachePublicCatalog(read);
  expect(await load()).toBe("old");
  vi.advanceTimersByTime(10_001);
  await expect(load()).rejects.toThrow("offline");
  expect(await load()).toBe("fresh");
});

it("does not let a pre-save read replace the new price", async () => {
  let resolve!: (value: number) => void;
  const old = new Promise<number>((done) => {
    resolve = done;
  });
  const read = vi.fn().mockReturnValueOnce(old).mockResolvedValueOnce(42).mockResolvedValueOnce(55);
  const load = cachePublicCatalog(read);
  const first = load();
  invalidatePublicCatalog();
  expect(await load()).toBe(42);
  resolve(24);
  await first;
  expect(await load()).toBe(42);
  invalidatePublicCatalog();
  expect(await load()).toBe(55);
});

it("isolates Studio and editor catalogs while invalidating both after admin changes", async () => {
  const studioRead = vi.fn().mockResolvedValue(["existing-model"]);
  const editorRead = vi.fn().mockResolvedValue(["existing-model", "muse.image", "muse.video"]);
  const studio = cachePublicCatalog(studioRead);
  const editor = cachePublicCatalog(editorRead);
  expect(await editor()).toContain("muse.image");
  expect(await studio()).toEqual(["existing-model"]);
  invalidatePublicCatalog();
  await Promise.all([studio(), editor()]);
  expect(studioRead).toHaveBeenCalledTimes(2);
  expect(editorRead).toHaveBeenCalledTimes(2);
});
