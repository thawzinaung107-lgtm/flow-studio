// Provider test files: results of operator-run provider checks that were copied into the
// signed-in person's own private folder. They are plain files, not jobs: nothing was billed
// through Flow Studio and they have no wallet or ledger entry.

export const PROVIDER_TESTS_FOLDER = "smoke-tests";

export interface StorageEntry {
  name: string;
  /** null for a folder. */
  id: string | null;
  created_at?: string | null;
  metadata?: Record<string, unknown> | null;
}

export interface ProviderTestItem {
  /** Full private path, always inside the owner's own provider-tests folder. */
  path: string;
  name: string;
  /** The run the file belongs to, e.g. a dated folder name. */
  run: string;
  kind: "image" | "video";
  bytes: number | null;
  createdAt: string | null;
}

const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const KIND_BY_EXT: Record<string, "image" | "video"> = {
  png: "image",
  jpg: "image",
  jpeg: "image",
  webp: "image",
  mp4: "video",
  webm: "video",
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The signed-in person's own provider-tests folder, or null when the id isn't a plain account id. */
export function providerTestsRoot(userId: string): string | null {
  return UUID.test(userId) ? `${userId}/${PROVIDER_TESTS_FOLDER}` : null;
}

/** Sub-folders (one per test run), newest name first. Anything with an unusual name is left out. */
export function testRuns(entries: StorageEntry[]): string[] {
  return entries
    .filter((e) => e.id === null && SAFE_NAME.test(e.name) && !e.name.includes(".."))
    .map((e) => e.name)
    .sort((a, b) => b.localeCompare(a))
    .slice(0, 20);
}

/** Image and video files of one run. Other files, folders and unusual names are left out. */
export function testFiles(root: string, run: string, entries: StorageEntry[]): ProviderTestItem[] {
  if (!SAFE_NAME.test(run) || run.includes("..")) return [];
  return entries.flatMap((e) => {
    if (e.id === null || !SAFE_NAME.test(e.name) || e.name.includes("..")) return [];
    const kind = KIND_BY_EXT[e.name.split(".").pop()?.toLowerCase() ?? ""];
    if (!kind) return [];
    const size = e.metadata?.["size"];
    return [
      {
        path: `${root}/${run}/${e.name}`,
        name: e.name,
        run,
        kind,
        bytes: typeof size === "number" ? size : null,
        createdAt: e.created_at ?? null,
      },
    ];
  });
}

export function formatBytes(bytes: number | null): string {
  if (bytes === null) return "";
  return bytes >= 1024 * 1024
    ? `${(bytes / (1024 * 1024)).toFixed(1)} MB`
    : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}
