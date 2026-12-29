// Result URLs come from outside and are treated as untrusted: https only, allowlisted hosts,
// no redirects followed blindly, size-capped, and the bytes must really be an image or video.
import type { FetchLike } from "./http.server";

export type MediaKind = "image" | "video";

export function checkMediaUrl(
  raw: string,
  allowedHosts: string[],
): { ok: true; url: URL } | { ok: false; reason: string } {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, reason: "not a URL" };
  }
  if (url.protocol !== "https:") return { ok: false, reason: "not https" };
  if (url.username || url.password) return { ok: false, reason: "credentials in URL" };
  if (url.port && url.port !== "443") return { ok: false, reason: "unexpected port" };
  const host = url.hostname.toLowerCase();
  if (/^[0-9.]+$/.test(host) || host.includes(":") || host.startsWith("["))
    return { ok: false, reason: "IP address host" };
  if (
    host === "localhost" ||
    /\.(local|internal|localhost|lan|home)$/.test(host) ||
    !host.includes(".")
  ) {
    return { ok: false, reason: "internal host" };
  }
  const allowed = allowedHosts.some((entry) => host === entry || host.endsWith(`.${entry}`));
  if (!allowed) return { ok: false, reason: `host ${host} is not on the allowlist` };
  return { ok: true, url };
}

export function sniffMime(bytes: Uint8Array): string | null {
  const at = (i: number) => bytes[i] ?? 0;
  if (at(0) === 0x89 && at(1) === 0x50 && at(2) === 0x4e && at(3) === 0x47) return "image/png";
  if (at(0) === 0xff && at(1) === 0xd8 && at(2) === 0xff) return "image/jpeg";
  const ascii = (from: number, len: number) =>
    String.fromCharCode(...bytes.slice(from, from + len));
  if (ascii(0, 4) === "RIFF" && ascii(8, 4) === "WEBP") return "image/webp";
  if (ascii(4, 4) === "ftyp") return "video/mp4";
  if (at(0) === 0x1a && at(1) === 0x45 && at(2) === 0xdf && at(3) === 0xa3) return "video/webm";
  return null;
}

export const MEDIA_LIMITS: Record<MediaKind, number> = {
  image: 20 * 1024 * 1024,
  video: 40 * 1024 * 1024,
};

export function extensionFor(mime: string): string {
  return (
    {
      "image/png": "png",
      "image/jpeg": "jpg",
      "image/webp": "webp",
      "video/mp4": "mp4",
      "video/webm": "webm",
    }[mime] ?? "bin"
  );
}

export type MediaBytes =
  | { ok: true; bytes: Uint8Array; mime: string }
  | {
      ok: false;
      code: "unsafe_media_host" | "media_too_large" | "media_bad_type" | "media_fetch_failed";
      message: string;
      transient: boolean;
    };

export function validateBytes(bytes: Uint8Array, kind: MediaKind): MediaBytes {
  if (bytes.byteLength > MEDIA_LIMITS[kind])
    return {
      ok: false,
      code: "media_too_large",
      message: "Result is larger than the allowed size",
      transient: false,
    };
  const mime = sniffMime(bytes);
  if (!mime || !mime.startsWith(`${kind}/`))
    return {
      ok: false,
      code: "media_bad_type",
      message: `Result is not a recognised ${kind} file`,
      transient: false,
    };
  return { ok: true, bytes, mime };
}

export function decodeBase64(data: string): Uint8Array | null {
  try {
    const bin = atob(data.replace(/\s+/g, ""));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

export async function downloadMedia(
  rawUrl: string,
  opts: { allowedHosts: string[]; kind: MediaKind; fetchImpl?: FetchLike; timeoutMs?: number },
): Promise<MediaBytes> {
  const fetchImpl: FetchLike = opts.fetchImpl ?? ((input, init) => fetch(input, init));
  const limit = MEDIA_LIMITS[opts.kind];
  let current = rawUrl;
  for (let hop = 0; hop < 4; hop++) {
    const check = checkMediaUrl(current, opts.allowedHosts);
    if (!check.ok)
      return { ok: false, code: "unsafe_media_host", message: check.reason, transient: false };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 60_000);
    try {
      // No credentials are ever sent to a media host.
      const res = await fetchImpl(check.url.href, {
        method: "GET",
        redirect: "manual",
        signal: controller.signal,
      });
      if (res.status >= 300 && res.status < 400) {
        const next = res.headers.get("location");
        if (!next)
          return {
            ok: false,
            code: "media_fetch_failed",
            message: "Redirect without a target",
            transient: false,
          };
        current = new URL(next, check.url).href;
        continue;
      }
      if (!res.ok)
        return {
          ok: false,
          code: "media_fetch_failed",
          message: `HTTP ${res.status}`,
          transient: res.status >= 500 || res.status === 429,
        };
      const declared = Number(res.headers.get("content-length") ?? "0");
      if (declared > limit)
        return {
          ok: false,
          code: "media_too_large",
          message: "Result is larger than the allowed size",
          transient: false,
        };
      const reader = res.body?.getReader();
      if (!reader)
        return {
          ok: false,
          code: "media_fetch_failed",
          message: "Empty response",
          transient: true,
        };
      const chunks: Uint8Array[] = [];
      let total = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > limit) {
          await reader.cancel();
          return {
            ok: false,
            code: "media_too_large",
            message: "Result is larger than the allowed size",
            transient: false,
          };
        }
        chunks.push(value);
      }
      const bytes = new Uint8Array(total);
      let offset = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
      }
      return validateBytes(bytes, opts.kind);
    } catch {
      return { ok: false, code: "media_fetch_failed", message: "Download failed", transient: true };
    } finally {
      clearTimeout(timer);
    }
  }
  return { ok: false, code: "media_fetch_failed", message: "Too many redirects", transient: false };
}
