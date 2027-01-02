import { DurableObject } from "cloudflare:workers";
import { rewriteRequestForContainer, waitForPort } from "./container-utils.ts";

export interface Env {
  AGENT_CONTAINER: DurableObjectNamespace<AgentContainer>;
  AGENT_GATEWAY_SECRET: string;
  AGENT_MEDIA: R2Bucket;
  AGENT_R2_PREFIX: string;
  AGENT_CONTAINER_PORT: string;
}

const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000;
const INACTIVITY_TIMEOUT_MS = 10 * 60 * 1000;
const SESSION_PATH = /^\/v1\/sessions\/([A-Za-z0-9_-]{1,128})(\/.*)?$/;

/** One Durable Object per agent session; owns exactly one Container instance. */
export class AgentContainer extends DurableObject<Env> {
  async fetch(request: Request): Promise<Response> {
    const container = this.ctx.container!;
    if (!container.running) {
      // No outbound internet in Phase 1; add interceptOutboundHttp allowlists
      // here when the tool registry starts calling external providers.
      container.start({
        image: container.images.base,
        instance: "standard-1",
        enableInternet: false,
      });
    }
    const port = Number(this.env.AGENT_CONTAINER_PORT);
    await waitForPort(container, {
      port,
      inactivityTimeout: INACTIVITY_TIMEOUT_MS,
    });
    return container
      .getTcpPort(port)
      .fetch(rewriteRequestForContainer(request));
  }
}

function fromHex(hex: string): Uint8Array {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i += 1) {
    bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

/** HMAC-SHA256 over `${timestamp}.${rawBody}`; constant-time verify + replay window. */
async function verifySignature(
  request: Request,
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
      new TextEncoder().encode(`${timestamp}.${body}`),
    );
  } catch {
    return false;
  }
}

async function listArtifacts(env: Env, url: URL): Promise<Response> {
  const suffix = (url.searchParams.get("prefix") ?? "").replace(/^\/+/, "");
  if (suffix.includes("..")) {
    return Response.json({ error: "invalid_prefix" }, { status: 400 });
  }
  const prefix = env.AGENT_R2_PREFIX + suffix;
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

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (request.method === "GET" && url.pathname === "/health") {
      return Response.json({ status: "ok", service: "flow-studio-agent-gateway" });
    }
    if (!url.pathname.startsWith("/v1/")) {
      return Response.json({ error: "not_found" }, { status: 404 });
    }

    const body = request.method === "GET" || request.method === "HEAD" ? "" : await request.text();
    if (!(await verifySignature(request, body, env.AGENT_GATEWAY_SECRET))) {
      return Response.json({ error: "unauthorized" }, { status: 401 });
    }

    if (request.method === "GET" && url.pathname === "/v1/artifacts") {
      return listArtifacts(env, url);
    }

    const match = SESSION_PATH.exec(url.pathname);
    if (!match) {
      return Response.json({ error: "not_found" }, { status: 404 });
    }
    const [, sessionId, rest] = match;
    const path = rest && rest !== "/" ? rest : "/";
    const headers = new Headers(request.headers);
    headers.delete("host");
    headers.delete("x-agent-signature");
    headers.delete("x-agent-timestamp");
    headers.set("x-agent-session", sessionId);

    const forwarded = new Request(new URL(path, url.origin), {
      method: request.method,
      headers,
      body: body || undefined,
    });
    return env.AGENT_CONTAINER.getByName(sessionId).fetch(forwarded);
  },
} satisfies ExportedHandler<Env>;
