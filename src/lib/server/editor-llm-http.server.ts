import { lookup } from "node:dns";
import { BlockList, isIP } from "node:net";
import { Agent } from "undici";
import { requestJson, type FetchLike } from "./http.server";

const blocked = new BlockList();
for (const [address, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["224.0.0.0", 3],
] as const)
  blocked.addSubnet(address, prefix);
for (const [address, prefix] of [
  ["::", 96],
  ["64:ff9b::", 96],
  ["2002::", 16],
  ["fc00::", 7],
  ["fe80::", 10],
  ["fec0::", 10],
  ["ff00::", 8],
] as const)
  blocked.addSubnet(address, prefix, "ipv6");

function isBlocked(address: string) {
  return blocked.check(address, isIP(address) === 6 ? "ipv6" : "ipv4");
}

export function validateLlmBaseUrl(raw: string): string | null {
  const value = raw.trim();
  if (value.length > 500 || !/^https:\/\/[^/]/.test(value) || /[\\?#\s@\p{Cc}]/u.test(value))
    return null;
  try {
    const url = new URL(value);
    const host = url.hostname.replace(/^\[|\]$|\.$/g, "");
    if (
      url.username ||
      url.password ||
      !host ||
      host === "localhost" ||
      host.endsWith(".") ||
      host.endsWith(".localhost") ||
      (isIP(host) ? isBlocked(host) : !host.includes("."))
    )
      return null;
    const normalized = url.href.replace(/\/+$/, "");
    return normalized.length <= 500 ? normalized : null;
  } catch {
    return null;
  }
}

// Filter the addresses handed to the socket itself. A separate DNS preflight
// would allow a different answer on connect. Literal IPs are checked above.
const dispatcher = new Agent({
  maxResponseSize: 2_000_000,
  connect: {
    lookup(hostname, options, done) {
      lookup(hostname, { ...options, all: true }, (error, addresses) => {
        if (error) return done(error, []);
        const first = addresses[0];
        if (!first || addresses.some(({ address }) => isBlocked(address)))
          return done(new Error("Invalid destination"), []);
        if (options.all) done(null, addresses);
        else done(null, first.address, first.family);
      });
    },
  },
});

export function llmRequest(send: FetchLike, baseUrl: string, apiKey: string, body?: string) {
  const init = {
    method: body ? "POST" : "GET",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      Accept: "application/json",
      "Content-Type": "application/json",
    },
    ...(body ? { body } : {}),
    dispatcher,
  };
  return requestJson(
    send,
    baseUrl + (body ? "/chat/completions" : "/models"),
    init,
    body ? 30_000 : 10_000,
  );
}
