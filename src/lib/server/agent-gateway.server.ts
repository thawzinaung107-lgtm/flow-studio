import { createHash, createHmac } from "node:crypto";
import { agentGatewayEnv, type AgentGatewayEnv } from "./env.server";
import { requestJson, type FetchLike } from "./http.server";

const TIMEOUT_MS = 30_000;
const MAX_BODY_BYTES = 1024 * 1024;
const SESSION_SUBPATH =
  /^\/(?:health|tools|runs|memory|skills|run|status\/[A-Za-z0-9_-]{1,128}|timeline\/[A-Za-z0-9_-]{1,128}|resume\/[A-Za-z0-9_-]{1,128}|report\/[A-Za-z0-9_-]{1,128}|memory\/[A-Za-z0-9_-]{1,64}|skills\/[A-Za-z0-9_-]{1,64})$/;
const KEY = /^[A-Za-z0-9_-]{1,64}$/;

export class AgentGatewayError extends Error {
  constructor(
    readonly code: string,
    readonly status = 502,
  ) {
    super(code);
    this.name = "AgentGatewayError";
  }
}

/** Opaque, stable per-user session id. The raw Supabase uid never reaches Cloudflare. */
export function agentSessionId(userId: string): string {
  return `s-${createHash("sha256").update(userId).digest("hex")}`;
}

/** HMAC-SHA256 over `${timestamp}.${method}.${pathWithQuery}.${rawBody}`. */
export function signAgentRequest(
  secret: string,
  timestamp: string,
  method: string,
  path: string,
  rawBody: string,
): Record<string, string> {
  const signature = createHmac("sha256", secret)
    .update(`${timestamp}.${method.toUpperCase()}.${path}.${rawBody}`)
    .digest("hex");
  return { "x-agent-timestamp": timestamp, "x-agent-signature": signature };
}

/** Only known DO routes are addressable; the session id itself is never client-supplied. */
export function agentSessionPath(userId: string, subpath: string, query = ""): string {
  if (!SESSION_SUBPATH.test(subpath)) throw new AgentGatewayError("invalid_path", 400);
  if (query && !/^\?(?:after|limit)=\d{1,6}$/.test(query))
    throw new AgentGatewayError("invalid_query", 400);
  return `/v1/sessions/${agentSessionId(userId)}${subpath}${query}`;
}

/** Artifact routes live outside the session namespace and are prefix-locked by the gateway. */
export function agentArtifactPath(kind: "list" | "get", value: string): string {
  if (value.includes("..") || value.includes("\\") || value.includes("//"))
    throw new AgentGatewayError("invalid_key", 400);
  const key = kind === "get" ? "key" : "prefix";
  if (kind === "get" && !value.endsWith(".json")) throw new AgentGatewayError("invalid_key", 400);
  return kind === "list"
    ? `/v1/artifacts?${key}=${encodeURIComponent(value)}`
    : `/v1/artifact?${key}=${encodeURIComponent(value)}`;
}

export interface AgentCall {
  method: "GET" | "POST" | "PUT" | "DELETE";
  path: string;
  body?: unknown;
}

export interface AgentResult {
  status: number;
  body: unknown;
}

/** One signed request, no redirects, no retries; fixed error categories never leak the secret. */
export async function agentFetch(
  fetchImpl: FetchLike,
  config: AgentGatewayEnv,
  call: AgentCall,
  now = Date.now(),
  timeoutMs = TIMEOUT_MS,
): Promise<AgentResult> {
  const raw = call.body === undefined ? "" : JSON.stringify(call.body);
  if (raw.length > MAX_BODY_BYTES) throw new AgentGatewayError("payload_too_large", 413);
  const timestamp = String(now);
  const headers: Record<string, string> = signAgentRequest(
    config.secret,
    timestamp,
    call.method,
    call.path,
    raw,
  );
  if (raw) headers["content-type"] = "application/json";
  const init: RequestInit = { method: call.method, headers };
  if (raw) init.body = raw;
  const outcome = await requestJson(fetchImpl, config.baseUrl + call.path, init, timeoutMs);
  if (outcome.type === "timeout") throw new AgentGatewayError("gateway_timeout", 504);
  if (outcome.type === "network") throw new AgentGatewayError("gateway_unavailable");
  return { status: outcome.status, body: outcome.body };
}

/** Reads env at call time and uses the runtime fetch. */
export async function agentCall(call: AgentCall): Promise<AgentResult> {
  const config = agentGatewayEnv();
  if (!config) throw new AgentGatewayError("agent_not_configured", 503);
  return agentFetch(fetch, config, call);
}

export function agentGatewayConfigured(): boolean {
  return agentGatewayEnv() !== null;
}

export function isValidAgentKey(value: string): boolean {
  return KEY.test(value);
}
