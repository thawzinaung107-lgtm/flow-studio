// Client-safe pieces of the Operations → API Keys screen. No key material ever lives here.

export type KeySource = "dashboard" | "env" | "missing" | "unavailable";

export interface TopApiKeyStatus {
  source: KeySource;
  /** A dashboard key is stored (even if it can't be read right now). */
  dashboardStored: boolean;
  /** TOPAPI_API_KEY exists in the server environment. Yes/no only. */
  envPresent: boolean;
  /** The server can encrypt and store a dashboard key. */
  canStore: boolean;
  changedAt: string | null;
  /** TopAPI jobs already sent with the current key and still being produced. */
  inFlight: number;
}

export type KeyActionResult =
  | { ok: true; replaced?: boolean; source?: KeySource; envFallback?: boolean }
  | { ok: false; code: string; status?: number; count?: number; retryAfterSeconds?: number };

/** Printable, no spaces or line breaks. Deliberately loose: the provider decides if it is valid. */
export function keyShapeOk(value: string): boolean {
  return /^[\x21-\x7E]{8,512}$/.test(value);
}

export const SOURCE_LABEL: Record<KeySource, string> = {
  dashboard: "Dashboard key in use",
  env: "Server environment key in use",
  missing: "No key set",
  unavailable: "Unavailable",
};

export function keyMessage(r: Extract<KeyActionResult, { ok: false }>): string {
  switch (r.code) {
    case "bad_key":
      return "That doesn't look like a key. Paste it without spaces or line breaks (8 to 512 characters).";
    case "forbidden":
      return "Operator role required.";
    case "rate_limited":
      return `Too many connection tests. Try again in about ${Math.max(1, Math.ceil((r.retryAfterSeconds ?? 60) / 60))} min.`;
    case "pending_jobs":
      return `${r.count ?? "Some"} TopAPI job(s) are in progress with the current key. Tick the box to change it anyway.`;
    case "vault_unavailable":
    case "storage_unavailable":
      return "Dashboard key management is on hold until the requested Vault integration is available. No key was tested or saved.";
    case "unavailable":
      return "The stored key can't be read right now. The environment key is not used in its place.";
    case "not_set":
      return "There is no key to use.";
    case "auth":
      return "TopAPI refused this key (not authorised). Check it was copied in full and is still active.";
    case "provider_rate_limited":
      return "TopAPI is limiting requests right now. Wait a minute and try again.";
    case "timeout":
      return "TopAPI didn't answer in time. Try again shortly.";
    case "network":
      return "TopAPI couldn't be reached from the server. Try again shortly.";
    case "malformed":
      return "TopAPI answered, but not with a model list we recognise, so the key wasn't accepted.";
    case "provider_error":
      return `TopAPI answered with an error${r.status ? ` (HTTP ${r.status})` : ""}. Try again later.`;
    default:
      return "That didn't go through.";
  }
}
