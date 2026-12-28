import type { SupabaseClient } from "@supabase/supabase-js";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { asRecord } from "./http.server";
import type { KeyActionResult } from "../api-keys";

// Manually provisioned Vault routines are not in the generated schema yet.
const db = supabaseAdmin as unknown as SupabaseClient;

export async function vaultRpc(name: string, args: Record<string, unknown>) {
  try {
    const { data, error } = await db.rpc(name, args);
    if (!error) return asRecord(data);
  } catch {
    // Neither database nor transport diagnostics may cross the server boundary.
  }
  return null;
}

export async function vaultChange(
  name: string,
  args: Record<string, unknown>,
): Promise<KeyActionResult> {
  const row = await vaultRpc(name, args);
  if (row?.["ok"] === true) return { ok: true };
  return { ok: false, code: row?.["code"] === "stale" ? "stale" : "vault_unavailable" };
}
