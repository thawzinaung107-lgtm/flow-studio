import { createServerFn } from "@tanstack/react-start";
import { setResponseHeader } from "@tanstack/react-start/server";
import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import {
  getMuse2ApiAdminConfig,
  saveMuse2ApiConfig,
  deleteMuse2ApiKey,
  testMuse2ApiConnection,
  testStoredMuse2ApiConnection,
} from "./server/muse2api.server";

async function admin(context: { supabase: SupabaseClient<Database>; userId: string }) {
  setResponseHeader("Cache-Control", "private, no-store");
  const role = await context.supabase.rpc("has_role", { _user_id: context.userId, _role: "admin" });
  if (role.error || role.data !== true) throw new Error("Forbidden");
  return context.userId;
}
const version = z.number().int().nonnegative();
const baseUrl = z.string().trim().min(1).max(500);
const key = z.string().trim().min(10).max(2048);
const fields = { version, baseUrl, enabled: z.boolean() };
const input = z.discriminatedUnion("action", [
  z.object({ action: z.literal("save"), ...fields, key }).strict(),
  z.object({ action: z.literal("settings"), ...fields }).strict(),
  z.object({ action: z.literal("test"), version, baseUrl, key: key.optional() }).strict(),
  z.object({ action: z.literal("remove"), version }).strict(),
]);
export const muse2ApiMetadataFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await admin(context);
    return getMuse2ApiAdminConfig();
  });
export const muse2ApiActionFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data) => input.parse(data))
  .handler(async ({ context, data }) => {
    const actor = await admin(context);
    if (data.action === "remove") return deleteMuse2ApiKey(actor, data.version);
    // Check every action, including tests with a newly entered key, against the displayed version.
    const current = await getMuse2ApiAdminConfig();
    if (current.version !== data.version) return { ok: false as const, code: "stale" as const };
    if (data.action === "test") {
      return data.key
        ? testMuse2ApiConnection(data.baseUrl, data.key, fetch)
        : testStoredMuse2ApiConnection(data.baseUrl, data.version, fetch);
    }
    if (data.action === "save") {
      const checked = await testMuse2ApiConnection(data.baseUrl, data.key, fetch);
      if (!checked.ok) return checked;
      return saveMuse2ApiConfig(actor, data, data.key);
    }
    return saveMuse2ApiConfig(actor, data);
  });
