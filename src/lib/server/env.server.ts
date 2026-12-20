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
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) return null;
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
