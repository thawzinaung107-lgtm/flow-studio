import type { Env } from "./env.ts";

export { AgentContainer } from "./agent-do.ts";

const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000;
const MAX_BODY_BYTES = 1024 * 1024;
const SESSION_PATH = /^\/v1\/sessions\/([A-Za-z0-9_-]{1,128})(\/.*)?$/;

function fromHex(hex: string): Uint8Array {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i += 1) {
    bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

/** HMAC-SHA256 over `${timestamp}.${method}.${pathWithQuery}.${rawBody}`; constant-time verify + replay window. */
async function verifySignature(
  request: Request,
  url: URL,
  body: string,
  secret: string,
): Promise<boolean> {
  const signature = request.headers.get("x-agent-signature");
  const timestamp = request.headers.get("x-agent-timestamp");
  if (!signature || !timestamp || !/^[0-9a-f]{64}$/i.test(signature)) return false;

  const issuedAt = Number(timestamp);
  if (!Number.isFinite(issuedAt) || Math.abs(Date.now() - issuedAt) > MAX_CLOCK_SKEW_MS) {
    return false;
  }

  try {
    const key = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(secret),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["verify"],
    );
    return await crypto.subtle.verify(
      "HMAC",
      key,
      fromHex(signature),
      new TextEncoder().encode(
        `${timestamp}.${request.method.toUpperCase()}.${url.pathname}${url.search}.${body}`,
      ),
    );
  } catch {
    return false;
  }
}

function safePrefix(input: string, base: string): string | null {
  const suffix = input.replace(/^\/+/, "");
  if (suffix.includes("..") || suffix.includes("\\") || suffix.includes("//")) return null;
  return base + suffix;
}

async function listArtifacts(env: Env, url: URL): Promise<Response> {
  const prefix = safePrefix(url.searchParams.get("prefix") ?? "", env.AGENT_R2_PREFIX);
  if (!prefix) return Response.json({ error: "invalid_prefix" }, { status: 400 });
  const listing = await env.AGENT_MEDIA.list({ prefix, limit: 50 });
  return Response.json({
    prefix,
    truncated: listing.truncated,
    objects: listing.objects.map((object) => ({
      key: object.key,
      size: object.size,
      uploaded: object.uploaded,
    })),
  });
}

async function getArtifact(env: Env, url: URL): Promise<Response> {
  const key = safePrefix(url.searchParams.get("key") ?? "", env.AGENT_R2_PREFIX);
  if (!key || !key.endsWith(".json"))
    return Response.json({ error: "invalid_key" }, { status: 400 });
  const object = await env.AGENT_MEDIA.get(key);
  if (!object) return Response.json({ error: "artifact_not_found" }, { status: 404 });
  if (object.size > MAX_BODY_BYTES)
    return Response.json({ error: "artifact_too_large" }, { status: 413 });
  return new Response(object.body, {
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (request.method === "GET" && url.pathname === "/health") {
      return Response.json({ status: "ok", service: "flow-studio-agent-gateway", phase: 3 });
    }
    if (!url.pathname.startsWith("/v1/")) {
      return Response.json({ error: "not_found" }, { status: 404 });
    }

    const declaredLength = Number(request.headers.get("content-length") ?? 0);
    if (declaredLength > MAX_BODY_BYTES) {
      return Response.json({ error: "payload_too_large" }, { status: 413 });
    }
    const body = request.method === "GET" || request.method === "HEAD" ? "" : await request.text();
    if (body.length > MAX_BODY_BYTES) {
      return Response.json({ error: "payload_too_large" }, { status: 413 });
    }
    if (!(await verifySignature(request, url, body, env.AGENT_GATEWAY_SECRET))) {
      return Response.json({ error: "unauthorized" }, { status: 401 });
    }

    if (request.method === "GET" && url.pathname === "/v1/artifacts") {
      return listArtifacts(env, url);
    }
    if (request.method === "GET" && url.pathname === "/v1/artifact") {
      return getArtifact(env, url);
    }

    const match = SESSION_PATH.exec(url.pathname);
    if (!match) {
      return Response.json({ error: "not_found" }, { status: 404 });
    }
    const [, sessionId, rest] = match;
    const path = rest && rest !== "/" ? rest : "/";
    const headers = new Headers(request.headers);
    headers.delete("host");
    headers.delete("content-length");
    headers.delete("x-agent-signature");
    headers.delete("x-agent-timestamp");
    headers.set("x-agent-session", sessionId);

    const target = new URL(path, url.origin);
    target.search = url.search;
    const forwarded = new Request(target, {
      method: request.method,
      headers,
      body: body || undefined,
    });
    return env.AGENT_CONTAINER.getByName(sessionId).fetch(forwarded);
  },
} satisfies ExportedHandler<Env>;
