import type { SupabaseClient } from "@supabase/supabase-js";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { keyShapeOk, type KeyActionResult } from "../api-keys";
import { asRecord, requestJson, type FetchLike } from "./http.server";
import { JPI_HOST } from "./jcsdo.server";
import { verifyKey } from "./provider-keys.server";

type Provider = "topapi" | "jcsdo";
// Manually provisioned Vault routines are not in the generated schema yet.
const db = supabaseAdmin as unknown as SupabaseClient;

async function call(name: string, args: Record<string, unknown>) {
  try {
    const { data, error } = await db.rpc(name, args);
    if (!error) return asRecord(data);
  } catch {
    // Neither database nor transport diagnostics may cross the server boundary.
  }
  return null;
}

async function read(provider: Provider) {
  const row = await call("get_provider_secret", { _provider: provider });
  if (typeof row?.["configured"] !== "boolean") throw new Error("vault_unavailable");
  return row;
}

export async function resolveProviderKey(provider: Provider): Promise<string | null> {
  const row = await read(provider);
  if (!row["configured"] || row["enabled"] === false) return null;
  const key = row["secret"];
  if (typeof key !== "string" || !keyShapeOk(key)) throw new Error("vault_unavailable");
  return key;
}

function amount(value: unknown) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

export async function providerMetadata(provider: Provider) {
  const row = await read(provider);
  const date = row["updatedAt"];
  return {
    configured: row["configured"] === true,
    updatedAt: typeof date === "string" && Number.isFinite(Date.parse(date)) ? date : null,
    version: amount(row["version"]) ?? 0,
    enabled: row["enabled"] !== false,
    lowBalance: amount(row["lowBalance"]) ?? 10000,
    maxCost: amount(row["maxCost"]),
    dailyLimit: amount(row["dailyLimit"]),
    spent: amount(row["spent"]) ?? 0,
  };
}

async function change(name: string, args: Record<string, unknown>): Promise<KeyActionResult> {
  const row = await call(name, args);
  if (row?.["ok"] === true) return { ok: true };
  return { ok: false, code: row?.["code"] === "stale" ? "stale" : "vault_unavailable" };
}

export async function saveProviderKey(
  actor: string,
  provider: Provider,
  key: string,
  version: number,
): Promise<KeyActionResult> {
  if (!keyShapeOk(key) || key.length < 10) return { ok: false, code: "bad_key" };
  return change("save_provider_secret", {
    _actor: actor,
    _provider: provider,
    _secret: key,
    _version: version,
  });
}

export function removeProviderKey(actor: string, provider: Provider, version: number) {
  return change("remove_provider_secret", {
    _actor: actor,
    _provider: provider,
    _version: version,
  });
}

export function updateProviderSettings(
  actor: string,
  provider: Provider,
  version: number,
  enabled: boolean,
  lowBalance: number,
  maxCost: number | null,
  dailyLimit: number | null,
) {
  return change("update_provider_settings", {
    _actor: actor,
    _provider: provider,
    _version: version,
    _enabled: enabled,
    _low_balance: lowBalance,
    _max_cost: maxCost,
    _daily_limit: dailyLimit,
  });
}

/** Catalogue access only; a public catalogue cannot prove wallet access. */
export async function testProviderKey(
  provider: Provider,
  key: string,
  send: FetchLike,
): Promise<KeyActionResult> {
  if (!keyShapeOk(key) || key.length < 10) return { ok: false, code: "bad_key" };
  if (provider === "topapi") return verifyKey(send, key);
  if (provider !== "jcsdo") return { ok: false, code: "provider_error" };
  const out = await requestJson(
    send,
    `https://${JPI_HOST}/v1/models`,
    {
      method: "GET",
      headers: { Authorization: `Bearer ${key}`, Accept: "application/json" },
    },
    10000,
  );
  if (out.type !== "response") return { ok: false, code: out.type };
  if (out.status === 401 || out.status === 403) return { ok: false, code: "auth" };
  if (out.status === 429) return { ok: false, code: "provider_rate_limited" };
  if (out.status !== 200) return { ok: false, code: "provider_error" };
  const models = asRecord(out.body)?.["models"];
  return Array.isArray(models) && models.some((m) => typeof asRecord(m)?.["id"] === "string")
    ? { ok: true }
    : { ok: false, code: "malformed" };
}

export async function vaultStatuses() {
  return (await Promise.all((["topapi", "jcsdo"] as Provider[]).map(async (p) => ({ provider: p, source: "vault" as const, canStore: true, ...(await providerMetadata(p)) }))));
}
