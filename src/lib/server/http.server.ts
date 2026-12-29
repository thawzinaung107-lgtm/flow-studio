export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export type HttpOutcome =
  | { type: "response"; status: number; body: unknown; headers: Headers }
  | { type: "timeout" }
  | { type: "network"; message: string };

/**
 * One request, no retries, never follows redirects. Callers decide what an ambiguous
 * outcome (timeout, dropped connection) means for the job.
 */
export async function requestJson(
  fetchImpl: FetchLike,
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<HttpOutcome> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, { ...init, redirect: "manual", signal: controller.signal });
    const text = await res.text();
    let body: unknown = null;
    try {
      body = text.length > 0 ? JSON.parse(text) : null;
    } catch {
      body = null;
    }
    return { type: "response", status: res.status, body, headers: res.headers };
  } catch (error) {
    if (controller.signal.aborted) return { type: "timeout" };
    return { type: "network", message: error instanceof Error ? error.message : "network error" };
  } finally {
    clearTimeout(timer);
  }
}

export function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function asString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

/** Outcome of the single request that asks a provider to start work. */
export type DispatchOutcome<T> =
  | { kind: "accepted"; value: T }
  /** The provider answered and definitely did not start work. Safe to return credits. */
  | { kind: "rejected"; code: string; message: string }
  /** We cannot tell whether work started. Never resend; hold for review. */
  | { kind: "uncertain"; reason: string };

export function classifyFailure(outcome: HttpOutcome): DispatchOutcome<never> | null {
  if (outcome.type === "timeout")
    return { kind: "uncertain", reason: "timed out waiting for the provider" };
  if (outcome.type === "network")
    return { kind: "uncertain", reason: "connection failed mid-request" };
  const { status, body } = outcome;
  if (status >= 200 && status < 300) return null;
  if (status >= 400 && status < 500 && status !== 408) {
    const rec = asRecord(body);
    const err = asRecord(rec?.["error"]);
    const message =
      asString(err?.["message"]) ??
      asString(rec?.["error"]) ??
      asString(rec?.["message"]) ??
      `HTTP ${status}`;
    const code = asString(err?.["code"]) ?? asString(rec?.["code"]) ?? `http_${status}`;
    return { kind: "rejected", code, message: message.slice(0, 300) };
  }
  return { kind: "uncertain", reason: `provider answered HTTP ${status}` };
}
