// One-time private R2 migration. No HTTP route and no access to the queue or wallet.
import { r2Env } from "../src/lib/server/env.server";
import { presignGet, r2List, r2Put } from "../src/lib/server/r2.server";
import { downloadMedia } from "../src/lib/server/media.server";
import { savePoster } from "../src/lib/server/thumbnail.server";
import { thumbnailPath } from "../src/lib/thumbnails";

const output =
  /^[a-f0-9-]{36}\/(?:[a-f0-9-]{36}|smoke-tests\/[a-z0-9][a-z0-9_.-]{0,99}\/[a-z0-9][a-z0-9_.-]{0,99})\.(mp4|webm|png|jpe?g|webp)$/i;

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
  let created = 0,
    total = 0,
    images = 0,
    verified = 0,
    bytes = 0,
    originalBytes = 0;
  const allowedHosts = [cfg.accountId + ".r2.cloudflarestorage.com"];
  for (const path of existing) {
    if (!output.test(path) || path.includes("..") || path.length > 238) continue;
    const kind = /\.(mp4|webm)$/i.test(path) ? "video" : "image";
    if (kind === "image") images++;
    total++;
    const poster = thumbnailPath(path);
    try {
      if (!existing.has(poster)) {
        const source = await downloadMedia(presignGet(cfg, path, 120), {
          allowedHosts,
          kind,
          timeoutMs: 30000,
        });
        if (!source.ok) continue;
        originalBytes += source.bytes.length;
        if (
          !(await savePoster(path, source.bytes, (key, data, type) => r2Put(cfg, key, data, type)))
        )
          continue;
        created++;
      }
      const check = await downloadMedia(presignGet(cfg, poster, 120), {
        allowedHosts,
        kind: "image",
        timeoutMs: 10000,
      });
      if (check.ok && check.mime === "image/jpeg") {
        bytes += check.bytes.length;
        verified++;
      }
    } catch {
      /* Report aggregate counts only. Continue with the next object. */
    }
  }
  console.log(
    `Library thumbnails: images=${images} videos=${total - images} created=${created} verified=${verified} jpegBytes=${bytes} newSourceBytes=${originalBytes}`,
  );
  if (!total || verified !== total) process.exitCode = 1;
}
backfill().catch(() => {
  console.error("Library thumbnails: inventory failed");
  process.exitCode = 1;
});
