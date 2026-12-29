// Dashboard credential management is intentionally on hold for Vault. Do not use the retired
// provider_credentials table or its routines. No management action reads a key or calls TopAPI.
// The existing TOPAPI_API_KEY path remains unchanged while the requested Vault storage is blocked.
import type { KeyActionResult, TopApiKeyStatus } from "../api-keys";
import { topApiEnvKey } from "./env.server";
import { asRecord, requestJson, type FetchLike } from "./http.server";

export const TOPAPI_MODELS_URL = "https://topapi.tech/public/v1/models";
export type VerifyResult =
  | { ok: true }
  | {
      ok: false;
      code:
        "auth" | "provider_rate_limited" | "timeout" | "network" | "malformed" | "provider_error";
      status?: number;
    };

// Check only the provider's model catalogue. Dashboard key management stays disabled.
function plausibleCatalogue(body: unknown): boolean {
  const root = asRecord(body);
  if (!root) return false;
  const modelList = (list: unknown): boolean =>
    Array.isArray(list) &&
    list.some((item) => {
      const model = asRecord(item);
      return model && typeof model["id"] === "string" && model["id"].length > 0;
    });
  for (const node of [root, asRecord(root["data"])]) {
    if (!node) continue;
    for (const kind of ["image", "video"]) {
      const section = asRecord(node[kind]);
      const services = asRecord(section?.["byService"]);
      if (services && ["grok", "chatgpt", "veo"].some((name) => name in services)) return true;
      if (modelList(node[kind])) return true;
    }
    if (modelList(node["models"])) return true;
  }
  return modelList(root["data"]);
}

/** One fixed free catalogue request, no redirect or retry. Provider text is never returned. */
export async function verifyKey(
  fetchImpl: FetchLike,
  key: string,
  timeoutMs = 10_000,
): Promise<VerifyResult> {
  const out = await requestJson(
    fetchImpl,
    TOPAPI_MODELS_URL,
    { method: "GET", headers: { Authorization: `Bearer ${key}`, Accept: "application/json" } },
    timeoutMs,
  );
  if (out.type === "timeout") return { ok: false, code: "timeout" };
  if (out.type === "network") return { ok: false, code: "network" };
  const { status } = out;
  if (status === 401 || status === 403) return { ok: false, code: "auth" };
  if (status === 429) return { ok: false, code: "provider_rate_limited" };
  if (status < 200 || status >= 300) return { ok: false, code: "provider_error", status };
  return plausibleCatalogue(out.body) ? { ok: true } : { ok: false, code: "malformed" };
}

/** Metadata only. Dashboard storage has not been integrated; do not infer that Vault is empty. */
export function heldKeyStatus(envPresent: boolean): TopApiKeyStatus {
  return {
    source: envPresent ? "env" : "missing",
    dashboardStored: false,
    envPresent,
    canStore: false,
    changedAt: null,
    inFlight: 0,
  };
}

export function unavailableKeyAction(): KeyActionResult {
  return { ok: false, code: "vault_unavailable" };
}

export function loadHeldKeyStatus(): TopApiKeyStatus {
  return heldKeyStatus(topApiEnvKey() !== null);
}

// The original environment path, not a fallback after a failed Vault read. Vault is never read
// while integration is on hold, and dashboard credentials are not supported or accepted.
export async function currentTopApiKey(): Promise<string | null> {
  return topApiEnvKey();
}
// The cPanel process has a fixed environment until restart. Cache the result
// only, and share a single free catalogue request between concurrent visitors.
let nextCheck = 0;
let connected = false;
let checking: Promise<boolean> | undefined;
export async function topApiConnected(): Promise<boolean> {
  const key = topApiEnvKey();
  if (!key) return false;
  if (process.env["FLOW_STUDIO_WORKER"] !== "internal") return true;
  if (Date.now() < nextCheck) return connected;
  checking ??= verifyKey(fetch, key, 5_000)
    .then((result) => {
      connected = result.ok;
      nextCheck = Date.now() + (connected ? 900_000 : 60_000);
      if (!result.ok) console.warn("[provider] Catalogue check failed", result.code);
      return connected;
    })
    .finally(() => {
      checking = undefined;
    });
  return checking;
}
