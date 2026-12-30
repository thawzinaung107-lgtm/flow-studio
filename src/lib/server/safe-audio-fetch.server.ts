import { lookup, type LookupAddress } from "node:dns";
import { BlockList, isIP, type LookupFunction } from "node:net";
import { Agent } from "undici";
import type { FetchLike } from "./http.server";
import { checkMediaUrl } from "./media.server";

// Only globally routable answers may reach the socket. No separate preflight:
// the validated answer is the exact address passed to net/tls, preventing rebinding.
const nonpublic = new BlockList();
for (const [address, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 3],
] as const)
  nonpublic.addSubnet(address, prefix);
const globalV6 = new BlockList();
globalV6.addSubnet("2000::", 3, "ipv6");
for (const [address, prefix] of [
  ["2001::", 23],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["3fff::", 20],
] as const)
  nonpublic.addSubnet(address, prefix, "ipv6");

export function isPublicAudioAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !nonpublic.check(address, "ipv4");
  // Reject mapped IPv4, translation, local, multicast and unallocated IPv6 too.
  return (
    family === 6 &&
    !address.includes("%") &&
    globalV6.check(address, "ipv6") &&
    !nonpublic.check(address, "ipv6")
  );
}
export type AudioResolver = (
  hostname: string,
  callback: (error: NodeJS.ErrnoException | null, addresses: LookupAddress[]) => void,
) => void;
export function createAudioLookup(
  resolve: AudioResolver = (hostname, done) => lookup(hostname, { all: true }, done),
): LookupFunction {
  return (hostname, options, done) => {
    resolve(hostname, (error, addresses) => {
      if (error) return done(error, []);
      const first = addresses[0];
      if (
        !first ||
        addresses.some(
          ({ address, family }) => !isPublicAudioAddress(address) || isIP(address) !== family,
        )
      ) {
        return done(new Error("Invalid audio destination"), []);
      }
      if (options.all) done(null, addresses);
      else done(null, first.address, first.family);
    });
  };
}
// Keep the URL/Host/SNI unchanged: only address resolution is pinned. Every new
// connection (including every redirect origin) passes through this guarded lookup.
const audioDispatcher = new Agent({ connect: { lookup: createAudioLookup() } });

export const AUDIO_MAX_BYTES = 50 * 1024 * 1024;
export const AUDIO_DEFINITE_REJECTIONS = [400, 401, 402, 403, 415, 422, 429, 503] as const;
export const isDefiniteAudioRejection = (status: number) =>
  (AUDIO_DEFINITE_REJECTIONS as readonly number[]).includes(status);

/** Provider CDNs vary; apply the same public HTTPS hostname/IP/port rules as media. */
export function safeAudioUrl(raw: string): string | null {
  try {
    const url = new URL(raw);
    // A DNS absolute-name suffix must not bypass internal-host checks.
    url.hostname = url.hostname.replace(/\.+$/, "");
    const check = checkMediaUrl(url.href, [url.hostname.toLowerCase()]);
    return check.ok ? check.url.href : null;
  } catch {
    return null;
  }
}

export function sniffAudio(bytes: Uint8Array): boolean {
  const ascii = (start: number, length: number) =>
    String.fromCharCode(...bytes.subarray(start, start + length));
  return (
    ascii(0, 3) === "ID3" ||
    (bytes.length >= 4 &&
      bytes[0] === 0xff &&
      (bytes[1]! & 0xe0) === 0xe0 &&
      (bytes[1]! & 0x18) !== 0x08 &&
      (bytes[1]! & 0x06) !== 0 &&
      (bytes[2]! & 0xf0) !== 0xf0 &&
      (bytes[2]! & 0xf0) !== 0 &&
      (bytes[2]! & 0x0c) !== 0x0c) ||
    (ascii(0, 4) === "RIFF" && ascii(8, 4) === "WAVE") ||
    ascii(0, 4) === "OggS" ||
    ascii(0, 4) === "fLaC" ||
    (bytes.length >= 12 && ascii(4, 4) === "ftyp")
  );
}

/** Never buffer an unbounded upstream body or forward API/browser credentials. */
export async function fetchSafeAudio(
  raw: string,
  opts: {
    fetchImpl?: FetchLike;
    timeoutMs?: number;
    maxBytes?: number;
  } = {},
): Promise<Uint8Array | null> {
  const limit = Math.min(opts.maxBytes ?? AUDIO_MAX_BYTES, AUDIO_MAX_BYTES);
  if (!Number.isFinite(limit) || limit <= 0) return null;
  const send: FetchLike =
    opts.fetchImpl ??
    ((input, init) => fetch(input, { ...init, dispatcher: audioDispatcher } as RequestInit));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 30_000);
  let current = raw;
  try {
    for (let hop = 0; hop <= 2; hop++) {
      const safe = safeAudioUrl(current);
      if (!safe) return null;
      const response = await send(safe, {
        method: "GET",
        redirect: "manual",
        credentials: "omit",
        signal: controller.signal,
      });
      if (response.status >= 300 && response.status < 400) {
        await response.body?.cancel();
        const location = response.headers.get("location");
        if (!location || hop === 2) return null;
        current = new URL(location, safe).href;
        continue;
      }
      if (!response.ok || Number(response.headers.get("content-length") ?? 0) > limit) {
        await response.body?.cancel();
        return null;
      }
      const reader = response.body?.getReader();
      if (!reader) return null;
      const chunks: Uint8Array[] = [];
      let total = 0;
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          total += value.byteLength;
          if (total > limit) {
            await reader.cancel();
            return null;
          }
          chunks.push(value);
        }
      } finally {
        reader.releaseLock();
      }
      const bytes = new Uint8Array(total);
      let offset = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
      }
      return sniffAudio(bytes) ? bytes : null;
    }
    return null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
