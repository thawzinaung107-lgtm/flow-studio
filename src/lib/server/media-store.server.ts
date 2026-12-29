// Where generated media lives: Cloudflare R2 when configured, otherwise the private
// Supabase "media" bucket. Paths are identical either way ("<user_id>/<job_id>.<ext>"),
// so switching storage never changes a job row. Links are issued here, server-side,
// only for paths inside the signed-in owner's own folder.
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import {
  providerTestsRoot,
  testFiles,
  testRuns,
  type ProviderTestItem,
} from "@/lib/provider-tests";
import { r2Env } from "./env.server";
import { presignGet, r2List, r2Put } from "./r2.server";

const SAFE_PATH = /^[0-9a-f-]{36}\/[A-Za-z0-9][A-Za-z0-9._/-]{0,200}$/i;

function ownPath(userId: string, path: string): boolean {
  return SAFE_PATH.test(path) && !path.includes("..") && path.startsWith(`${userId}/`);
}

export async function uploadMedia(path: string, bytes: Uint8Array, mime: string): Promise<boolean> {
  const r2 = r2Env();
  if (r2) {
    try {
      return await r2Put(r2, path, bytes, mime);
    } catch {
      return false;
    }
  }
  const { error } = await supabaseAdmin.storage
    .from("media")
    .upload(path, bytes, { contentType: mime, upsert: true });
  return !error;
}

/** Preview links (1 hour) for the owner's own files; anything not theirs is left out. */
export async function mediaLinks(userId: string, paths: string[]): Promise<Record<string, string>> {
  const own = [...new Set(paths)].filter((p) => ownPath(userId, p)).slice(0, 100);
  if (own.length === 0) return {};
  const r2 = r2Env();
  if (r2) return Object.fromEntries(own.map((p) => [p, presignGet(r2, p, 3600)]));
  const { data, error } = await supabaseAdmin.storage.from("media").createSignedUrls(own, 3600);
  if (error || !data) return {};
  return Object.fromEntries(
    data.flatMap((d) => (d.path && d.signedUrl ? [[d.path, d.signedUrl]] : [])),
  );
}

/** A 2-minute download link for one of the owner's own files, or null. */
export async function mediaDownloadLink(userId: string, path: string): Promise<string | null> {
  if (!ownPath(userId, path)) return null;
  const name = `flow-studio-${path.split("/").pop() ?? "result"}`;
  const r2 = r2Env();
  if (r2) return presignGet(r2, path, 120, { downloadName: name });
  const { data, error } = await supabaseAdmin.storage
    .from("media")
    .createSignedUrl(path, 120, { download: name });
  return error || !data ? null : data.signedUrl;
}

/** Provider-test files from the owner's own smoke-tests folder, whichever storage holds them. */
export async function listProviderTests(userId: string): Promise<ProviderTestItem[]> {
  const root = providerTestsRoot(userId);
  if (!root) return [];
  const r2 = r2Env();
  if (r2) {
    const objects = await r2List(r2, `${root}/`);
    const byRun = new Map<
      string,
      { name: string; id: string; created_at: string | null; metadata: { size: number | null } }[]
    >();
    for (const o of objects) {
      const rest = o.key.slice(root.length + 1);
      const [run, name, extra] = rest.split("/");
      if (!run || !name || extra) continue;
      const list = byRun.get(run) ?? [];
      list.push({ name, id: o.key, created_at: o.lastModified, metadata: { size: o.size } });
      byRun.set(run, list);
    }
    return [...byRun.keys()]
      .sort((a, b) => b.localeCompare(a))
      .slice(0, 20)
      .flatMap((run) => testFiles(root, run, byRun.get(run) ?? []));
  }
  const bucket = supabaseAdmin.storage.from("media");
  const top = await bucket.list(root, { limit: 100 });
  if (top.error) throw new Error("Provider test files could not be loaded");
  const found: ProviderTestItem[] = [];
  for (const run of testRuns(top.data)) {
    const files = await bucket.list(`${root}/${run}`, {
      limit: 50,
      sortBy: { column: "name", order: "asc" },
    });
    if (files.error) throw new Error("Provider test files could not be loaded");
    found.push(...testFiles(root, run, files.data));
  }
  return found;
}
