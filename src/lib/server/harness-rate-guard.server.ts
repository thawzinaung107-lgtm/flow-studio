import { vaultRpc } from "./vault-rpc.server";

export type HarnessAction = "plan" | "vo" | "bgm";
export type HarnessGuardResult =
  { ok: true } | { ok: false; code: "suspended" | "rate_limited" | "unavailable" | "unauthorized" };

/** One database transaction checks the account and reserves a UTC-day attempt.
 * Attempts are intentionally not refunded after errors/uncertain provider outcomes.
 * Limits live in editor_harness_limits (30 plan / 15 VO / 15 BGM by default).
 */
export async function reserveHarnessAttempt(
  userId: string,
  action: HarnessAction,
  rpc: typeof vaultRpc = vaultRpc,
): Promise<HarnessGuardResult> {
  try {
    const result = await rpc("reserve_editor_harness_attempt", { _user: userId, _action: action });
    if (result?.["ok"] === true) return { ok: true };
    const code = result?.["code"];
    if (code === "suspended" || code === "rate_limited" || code === "unauthorized") {
      return { ok: false, code };
    }
  } catch {
    // Fail closed; never expose database/transport diagnostics or call a provider.
  }
  return { ok: false, code: "unavailable" };
}
