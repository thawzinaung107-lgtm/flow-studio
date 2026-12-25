// One-time private R2 migration. No HTTP route and no access to the queue or wallet.
import { r2Env } from "../src/lib/server/env.server";
import { presignGet, r2List, r2Put } from "../src/lib/server/r2.server";
import { downloadMedia } from "../src/lib/server/media.server";
import { savePoster } from "../src/lib/server/thumbnail.server";
import { thumbnailPath } from "../src/lib/thumbnails";

const output = /^[a-f0-9-]{36}\/(?:[a-f0-9-]{36}|smoke-tests\/[a-z0-9][a-z0-9_.-]{0,99}\/[a-z0-9][a-z0-9_.-]{0,99})\.(mp4|webm)$/i;

async function backfill() {
  const cfg = r2Env();
  if (!cfg) throw new Error("R2 unavailable");
  const existing = new Set<string>();
  let after = "";
  for (;;) {
    const page = await r2List(cfg, "", after);
    for (const file of page) if (file.size) existing.add(file.key);
    if (page.length < 200) break;
    const last = page.at(-1)?.key;
    if (!last || last === after) throw new Error("Incomplete inventory");
    after = last;
  }
  let created = 0, total = 0, verified = 0, bytes = 0, originalBytes = 0;
  const allowedHosts = [cfg.accountId + ".r2.cloudflarestorage.com"];
  for (const path of existing) {
    if (!output.test(path) || path.includes("..") || path.length > 238) continue;
    total++;
    const poster = thumbnailPath(path);
    try {
      if (!existing.has(poster)) {
        const movie = await downloadMedia(presignGet(cfg, path, 120), { allowedHosts, kind: "video", timeoutMs: 30000 });
        if (!movie.ok) continue;
        originalBytes += movie.bytes.length;
        if (!await savePoster(path, movie.bytes, (key, data, type) => r2Put(cfg, key, data, type))) continue;
        created++;
      }
      const check = await downloadMedia(presignGet(cfg, poster, 120), { allowedHosts, kind: "image", timeoutMs: 10000 });
      if (check.ok && check.mime === "image/jpeg") {
        bytes += check.bytes.length;
        verified++;
      }
    } catch { /* Report aggregate counts only. Continue with the next object. */ }
  }
  console.log(`Library thumbnails: videos=${total} created=${created} verified=${verified} jpegBytes=${bytes} newSourceBytes=${originalBytes}`);
  if (!total || verified !== total) process.exitCode = 1;
}
backfill().catch(() => { console.error("Library thumbnails: inventory failed"); process.exitCode = 1; });
