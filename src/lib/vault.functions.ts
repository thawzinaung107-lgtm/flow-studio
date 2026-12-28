import { createServerFn } from "@tanstack/react-start";
import { setResponseHeader } from "@tanstack/react-start/server";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import {
  providerMetadata,
  saveProviderKey,
  removeProviderKey,
  updateProviderSettings,
  testProviderKey,
} from "./server/vault-secrets.server";
import type { Provider, ProviderStatus, VaultAction, VaultResult } from "./vault-types";

const provider = z.enum(["topapi", "jcsdo"]);
const action = z.enum(["save", "test", "remove", "settings"]);
const input = z
  .object({
    provider,
    version: z.number().int().nonnegative(),
    action,
    key: z.string().max(2048).optional(),
    enabled: z.boolean().optional(),
    lowBalance: z.number().int().nonnegative().optional(),
    maxCost: z.number().int().positive().nullable().optional(),
    dailyLimit: z.number().int().positive().nullable().optional(),
  })
  .strict();

export const vaultActionFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => input.parse(d))
  .handler(async ({ context, data }): Promise<VaultResult> => {
    setResponseHeader("Cache-Control", "private, no-store");
    const role = await context.supabase.rpc("has_role", {
      _user_id: context.userId,
      _role: "admin",
    });
    if (role.data !== true) throw new Error("Forbidden");
    const actor = context.userId;
    let result: { ok: boolean; code?: string; balance?: number | null };
    if (data.action === "save") {
      if (!data.key) return { ok: false, message: "Enter a provider key.", balance: null };
      const checked = await testProviderKey(data.provider, data.key, fetch);
      if (!checked.ok)
        return { ok: false, message: `Connection test failed: ${checked.code}.`, balance: null };
      result = await saveProviderKey(actor, data.provider, data.key, data.version);
    } else if (data.action === "test") {
      const key = await (
        await import("./server/vault-secrets.server")
      ).resolveProviderKey(data.provider);
      if (!key)
        return { ok: false, message: "No enabled provider key is configured.", balance: null };
      const checked = await testProviderKey(data.provider, key, fetch);
      result = checked.ok ? { ok: true } : { ok: false, code: checked.code };
      if (checked.ok && data.provider === "jcsdo") {
        const { premiumStatus } = await import("./server/premium-provider.server");
        const status = await premiumStatus(fetch);
        result.balance = status.balance;
      }
    } else if (data.action === "remove") {
      result = await removeProviderKey(actor, data.provider, data.version);
    } else {
      if (data.enabled === undefined || data.lowBalance === undefined)
        return { ok: false, message: "Invalid provider settings.", balance: null };
      result = await updateProviderSettings(
        actor,
        data.provider,
        data.version,
        data.enabled,
        data.lowBalance,
        data.maxCost ?? null,
        data.dailyLimit ?? null,
      );
    }
    return {
      ok: result.ok,
      message: result.ok
        ? "Provider settings updated."
        : `Request failed: ${result.code ?? "vault_unavailable"}.`,
      balance: result.balance ?? null,
    };
  });
