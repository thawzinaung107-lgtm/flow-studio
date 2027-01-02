// Server-only configuration. Everything is read at call time (never at module scope) and
// nothing here is ever returned to the browser except plain yes/no "is it configured" flags.

function env(name: string): string | undefined {
  const value = process.env[name];
  return value && value.trim().length > 0 ? value.trim() : undefined;
}

/**
 * The environment fallback only. Callers that need the key in use go through
 * provider-keys.server.ts, which retains the environment path while dashboard storage is on hold.
 */
export function topApiEnvKey(): string | null {
  return env("TOPAPI_API_KEY") ?? null;
}

/** Key for GPT-6.3 Astra audio analysis in the editor; null until configured. */
export function editorAiKey(): string | null {
  return env("EDITOR_AI_API_KEY") ?? env("OPENAI_API_KEY") ?? null;
}

/** OpenAI-compatible gateway for editor storyboard (user-chosen provider). */
export function editorAiBaseUrl(): string {
  const raw = env("EDITOR_AI_BASE_URL") ?? "https://vapi.chuangxiangai.asia/v1";
  return raw.replace(/\/+$/, "");
}

export function editorAiModel(): string {
  return env("EDITOR_AI_MODEL") ?? "gpt-6.3-astra";
}

/** Docker Cloud Sandboxes credentials for editor worker jobs; null until configured. */
export function dockerSandboxCreds(): { username: string; pat: string } | null {
  const username = env("DOCKER_ID");
  const pat = env("DOCKER_PAT");
  return username && pat ? { username, pat } : null;
}

/** Snapshot every editor job forks from; one template, many isolated sandboxes. */
export function editorWorkerSnapshot(): string {
  return env("EDITOR_WORKER_SNAPSHOT") ?? "snapshots/tmpl_001maqqrpa0tvxptgr3hm06w2t4";
}

export interface FlowSandboxEnv {
  baseUrl: string;
  apiKey: string;
  host: string;
}

/**
 * Sandbox aliases in the database only carry an env key such as "A1". The real gateway URL and
 * its scoped bearer live in server env: FLOW2API_URL_A1 and FLOW2API_KEY_A1. The Flow2API master
 * key never leaves the Docker host and is never configured here.
 */
export function flowSandboxEnv(envKey: string): FlowSandboxEnv | null {
  if (!/^[A-Z0-9_]{1,32}$/.test(envKey)) return null;
  const rawUrl = env(`FLOW2API_URL_${envKey}`);
  const apiKey = env(`FLOW2API_KEY_${envKey}`);
  if (!rawUrl || !apiKey) return null;
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash)
    return null;
  return { baseUrl: url.origin + url.pathname.replace(/\/+$/, ""), apiKey, host: url.hostname };
}

function hostList(name: string, fallback: string[]): string[] {
  const raw = env(name);
  if (!raw) return fallback;
  return raw
    .split(",")
    .map((h) => h.trim().toLowerCase())
    .filter((h) => /^[a-z0-9.-]+$/.test(h));
}

/** Hosts image results may be downloaded from. Sub-domains of a listed host are accepted. */
export function topApiMediaHosts(): string[] {
  return hostList("TOPAPI_MEDIA_HOSTS", ["topapi.tech"]);
}

/** Extra hosts video results may be downloaded from, beyond the sandbox's own gateway host. */
export function flowMediaHosts(): string[] {
  return hostList("FLOW_MEDIA_HOSTS", []);
}

export function flowTimeoutMs(): number {
  const n = Number(env("FLOW2API_TIMEOUT_MS") ?? "");
  return Number.isFinite(n) && n >= 10_000 && n <= 900_000 ? n : 240_000;
}

export interface AgentGatewayEnv {
  baseUrl: string;
  secret: string;
}

/** Cloudflare agent gateway; null until the shared HMAC secret is configured on the app server. */
export function agentGatewayEnv(): AgentGatewayEnv | null {
  const rawUrl =
    env("AGENT_GATEWAY_URL") ?? "https://flow-studio-agent-gateway.thawzinaung16931693.workers.dev";
  const secret = env("AGENT_GATEWAY_SECRET");
  if (!secret) return null;
  try {
    const url = new URL(rawUrl);
    if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash)
      return null;
    return { baseUrl: url.origin + url.pathname.replace(/\/+$/, ""), secret };
  } catch {
    return null;
  }
}

export interface R2Env {
  accountId: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucket: string;
}

/** Cloudflare R2 media storage; null until all four values are set, so Supabase storage stays the fallback. */
export function r2Env(): R2Env | null {
  const accountId = env("R2_ACCOUNT_ID");
  const accessKeyId = env("R2_ACCESS_KEY_ID");
  const secretAccessKey = env("R2_SECRET_ACCESS_KEY");
  const bucket = env("R2_BUCKET");
  if (!accountId || !accessKeyId || !secretAccessKey || !bucket) return null;
  if (!/^[a-z0-9]{16,64}$/i.test(accountId) || !/^[a-z0-9][a-z0-9-]{2,62}$/.test(bucket))
    return null;
  return { accountId, accessKeyId, secretAccessKey, bucket };
}
