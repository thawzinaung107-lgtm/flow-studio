import { describe, expect, it } from "vitest";
import { progressInterval } from "@/components/job-progress";
import { formatBytes, providerTestsRoot, testFiles, testRuns } from "@/lib/provider-tests";

const OWNER = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";

describe("provider test files in the library", () => {
  it("only ever looks inside the signed-in person's own folder", () => {
    expect(providerTestsRoot(OWNER)).toBe(`${OWNER}/smoke-tests`);
    expect(providerTestsRoot("../someone-else")).toBeNull();
    expect(providerTestsRoot("")).toBeNull();
  });

  it("lists test runs newest first and ignores files and odd names", () => {
    const runs = testRuns([
      { name: "run-20260101", id: null },
      { name: "run-20260301", id: null },
      { name: "loose.png", id: "f1" },
      { name: "..", id: null },
      { name: "a/b", id: null },
    ]);
    expect(runs).toEqual(["run-20260301", "run-20260101"]);
    expect(testRuns([])).toEqual([]);
  });

  it("keeps images and videos, labels their kind, and builds paths inside the owner's folder", () => {
    const root = `${OWNER}/smoke-tests`;
    const items = testFiles(root, "run-20260101", [
      {
        name: "sample-image.png",
        id: "1",
        created_at: "2026-01-01T00:00:00Z",
        metadata: { size: 2_400_000, mimetype: "image/png" },
      },
      { name: "sample-video.mp4", id: "2", metadata: { size: 7_700_000 } },
      { name: "notes.txt", id: "3" },
      { name: "nested", id: null },
      { name: "../escape.png", id: "4" },
      { name: ".emptyFolderPlaceholder", id: "5" },
    ]);
    expect(items.map((i) => [i.name, i.kind, i.path])).toEqual([
      ["sample-image.png", "image", `${root}/run-20260101/sample-image.png`],
      ["sample-video.mp4", "video", `${root}/run-20260101/sample-video.mp4`],
    ]);
    expect(items.every((i) => i.path.startsWith(`${OWNER}/smoke-tests/`))).toBe(true);
    expect(formatBytes(items[0]?.bytes ?? null)).toBe("2.3 MB");
    expect(testFiles(root, "../other", [{ name: "a.png", id: "1" }])).toEqual([]);
    expect(testFiles(root, "run", [])).toEqual([]);
  });
});

describe("how often the open app asks for progress", () => {
  it("stops when nothing is in progress and stays within 4 to 30 seconds otherwise", () => {
    expect(progressInterval(undefined)).toBe(false);
    expect(progressInterval({ waiting: 0, nextInMs: null })).toBe(false);
    expect(progressInterval({ waiting: 2, nextInMs: 500 })).toBe(4_000);
    expect(progressInterval({ waiting: 1, nextInMs: 12_000 })).toBe(12_000);
    expect(progressInterval({ waiting: 1, nextInMs: 900_000 })).toBe(30_000);
    expect(progressInterval({ waiting: 1, nextInMs: null })).toBe(10_000);
  });
});
