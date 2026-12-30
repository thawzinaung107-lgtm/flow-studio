// Server-only Muse2API integration. Vault is the sole source of stored credentials.
import { isIP } from "node:net";
import { Agent } from "undici";
import type { KeyActionResult } from "../api-keys";
import { asRecord, asString, type DispatchOutcome, type FetchLike } from "./http.server";
import { validateLlmBaseUrl } from "./editor-llm-http.server";
import { createAudioLookup, isPublicAudioAddress } from "./safe-audio-fetch.server";
import { sniffMime, type MediaBytes, type MediaKind } from "./media.server";
import { vaultChange, vaultRpc } from "./vault-rpc.server";

export interface Muse2ApiConfig {
  baseUrl: string;
  apiKey: string;
}
export interface Muse2ApiSettings {
  baseUrl: string;
  enabled: boolean;
  version: number;
}
export interface Muse2ApiAdminConfig extends Muse2ApiSettings {
  configured: boolean;
  updatedAt: string | null;
}
export interface Muse2ApiDependencies {
  fetchImpl?: FetchLike;
  /** Tests may supply a fixed server config or an async resolver; never accept browser config here. */
  config?: Muse2ApiConfig | null | (() => Promise<Muse2ApiConfig | null>);
}
export interface MuseImageRequest {
  prompt: string;
  aspectRatio: string;
}
export interface MuseImageTaskRequest extends MuseImageRequest {
  idempotencyKey: string;
}
export interface MuseVideoRequest {
  prompt: string;
  aspectRatio: string;
  duration?: number;
}
export type MuseVideoPollOutcome =
  | { state: "pending"; pollAfterMs: number | null }
  | { state: "completed"; videoUrl: string }
  | { state: "failed"; code: string; message: string; retryable: false }
  | { state: "unrecognized"; reason: string }
  | { state: "unknown"; reason: string; pollAfterMs: number | null };

export type MuseImagePollOutcome =
  Exclude<MuseVideoPollOutcome, { state: "completed" }> | { state: "completed"; imageUrl: string };

const validKey = (key: string) => /^[\x21-\x7e]{10,2048}$/.test(key);
/** The socket lookup additionally rejects private DNS answers and rebinding. */
export function validateMuse2ApiBaseUrl(raw: string): string | null {
  const normalized = validateLlmBaseUrl(raw);
  if (!normalized) return null;
  const url = new URL(normalized);
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (
    (isIP(host) && !isPublicAudioAddress(host)) ||
    /\.(local|internal|localhost|lan|home)\.?$/i.test(host)
  )
    return null;
  // Reject dot-segment normalization before URL parsing can erase it.
  if (!safeRawPath(raw.replace(/^https:\/\/[^/]+/, "") || "/")) return null;
  return normalized;
}

function metadata(value: unknown): Muse2ApiAdminConfig | null {
  const row = asRecord(value);
  if (
    !row ||
    typeof row["baseUrl"] !== "string" ||
    typeof row["enabled"] !== "boolean" ||
    typeof row["configured"] !== "boolean" ||
    !Number.isSafeInteger(row["version"]) ||
    Number(row["version"]) < 0 ||
    !(
      row["updatedAt"] === null ||
      (typeof row["updatedAt"] === "string" && Number.isFinite(Date.parse(row["updatedAt"])))
    )
  )
    return null;
  return {
    baseUrl: row["baseUrl"],
    enabled: row["enabled"],
    configured: row["configured"],
    version: Number(row["version"]),
    updatedAt: row["updatedAt"] as string | null,
  };
}
export async function getMuse2ApiAdminConfig(): Promise<Muse2ApiAdminConfig> {
  const row = metadata(await vaultRpc("get_muse2api_config", {}));
  if (!row) throw new Error("vault_unavailable");
  return row;
}
async function readConfig() {
  const row = asRecord(await vaultRpc("get_muse2api_key", {}));
  const meta = metadata(row);
  const secret = asString(row?.["secret"]) ?? asString(row?.["apiKey"]);
  if (!meta || (secret && meta.baseUrl.includes(secret))) return null;
  return { ...meta, secret };
}
export async function resolveMuse2ApiConfig(): Promise<Muse2ApiConfig | null> {
  const row = await readConfig();
  if (!row?.configured || !row.enabled || !row.secret || !validKey(row.secret)) return null;
  const baseUrl = validateMuse2ApiBaseUrl(row.baseUrl);
  return baseUrl ? { baseUrl, apiKey: row.secret } : null;
}
export async function muse2ApiReadiness(): Promise<{
  configured: boolean;
  image: boolean;
  video: boolean;
}> {
  const configured = !!(await resolveMuse2ApiConfig());
  return { configured, image: configured, video: configured };
}
export async function saveMuse2ApiConfig(
  actor: string,
  data: Muse2ApiSettings & { key?: string },
  key: string | undefined = data.key,
): Promise<KeyActionResult> {
  const baseUrl = validateMuse2ApiBaseUrl(data.baseUrl);
  if (!baseUrl) return { ok: false, code: "invalid_url" };
  if (!Number.isSafeInteger(data.version) || data.version < 0 || typeof data.enabled !== "boolean")
    return { ok: false, code: "stale" };
  if (key !== undefined && (!validKey(key) || baseUrl.includes(key)))
    return { ok: false, code: "bad_key" };
  // Optimistic version and origin checks also apply to keyless settings changes.
  if (key === undefined) {
    const row = await readConfig();
    if (!row) return { ok: false, code: "vault_unavailable" };
    if (row.version !== data.version) return { ok: false, code: "stale" };
    const prior = validateMuse2ApiBaseUrl(row.baseUrl);
    if (row.configured && (!prior || new URL(prior).origin !== new URL(baseUrl).origin))
      return { ok: false, code: "reenter_key" };
    if (row.secret && baseUrl.includes(row.secret)) return { ok: false, code: "bad_key" };
  }
  return vaultChange("save_muse2api_config", {
    _actor: actor,
    _base_url: baseUrl,
    _enabled: data.enabled,
    _version: data.version,
    _secret: key ?? null,
  });
}
export function deleteMuse2ApiKey(actor: string, version: number): Promise<KeyActionResult> {
  return vaultChange("delete_muse2api_key", { _actor: actor, _version: version });
}

// The same guarded lookup protects API and media sockets, including redirect targets.
const dispatcher = new Agent({ connect: { lookup: createAudioLookup() } });
function guardedFetch(send: FetchLike = fetch): FetchLike {
  return (url, init) => send(url, { ...init, dispatcher } as RequestInit);
}
async function boundedBytes(response: Response, limit: number): Promise<Uint8Array | null> {
  const declared = Number(response.headers.get("content-length") ?? 0);
  if (!Number.isFinite(declared) || declared < 0 || declared > limit) {
    await response.body?.cancel();
    return null;
  }
  const reader = response.body?.getReader();
  if (!reader) return null;
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limit) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}
type ApiResult =
  { type: "response"; status: number; body: unknown } | { type: "timeout" | "network" };
async function apiRequest(
  config: Muse2ApiConfig,
  path: string,
  send: FetchLike,
  body?: object,
  idempotencyKey?: string,
): Promise<ApiResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), body ? 60_000 : 15_000);
  try {
    const response = await guardedFetch(send)(config.baseUrl + path, {
      method: body ? "POST" : "GET",
      redirect: "manual",
      credentials: "omit",
      signal: controller.signal,
      headers: {
        Authorization: `Bearer ${config.apiKey}`,
        Accept: "application/json",
        "Content-Type": "application/json",
        ...(idempotencyKey !== undefined ? { "Idempotency-Key": idempotencyKey } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const bytes = await boundedBytes(response, 2_000_000);
    let json: unknown = null;
    try {
      if (bytes) json = JSON.parse(new TextDecoder().decode(bytes));
    } catch {
      /* Fail closed. */
    }
    return { type: "response", status: response.status, body: json };
  } catch {
    return { type: controller.signal.aborted ? "timeout" : "network" };
  } finally {
    clearTimeout(timer);
  }
}
export function testMuse2ApiConnection(
  data: Muse2ApiConfig,
  send?: FetchLike,
): Promise<KeyActionResult>;
export function testMuse2ApiConnection(
  baseUrl: string,
  apiKey: string,
  send?: FetchLike,
): Promise<KeyActionResult>;
export async function testMuse2ApiConnection(
  input: string | Muse2ApiConfig,
  keyOrSend?: string | FetchLike,
  fetchImpl: FetchLike = fetch,
): Promise<KeyActionResult> {
  const baseUrl = typeof input === "string" ? input : input.baseUrl;
  const apiKey =
    typeof input === "string" ? (typeof keyOrSend === "string" ? keyOrSend : "") : input.apiKey;
  const send = typeof keyOrSend === "function" ? keyOrSend : fetchImpl;
  const normalized = validateMuse2ApiBaseUrl(baseUrl);
  if (!normalized) return { ok: false, code: "invalid_url" };
  if (!validKey(apiKey) || normalized.includes(apiKey)) return { ok: false, code: "bad_key" };
  // Read-only catalogue probe: never create billable image/video work to test a key.
  const out = await apiRequest({ baseUrl: normalized, apiKey }, "/models", send);
  if (out.type !== "response") return { ok: false, code: out.type };
  if (out.status === 401 || out.status === 403) return { ok: false, code: "auth" };
  if (out.status !== 200) return { ok: false, code: "provider_error" };
  const models = asRecord(out.body)?.["data"];
  return Array.isArray(models) && models.some((m) => typeof asRecord(m)?.["id"] === "string")
    ? { ok: true }
    : { ok: false, code: "malformed" };
}
export async function testStoredMuse2ApiConnection(
  baseUrl: string,
  version: number,
  send: FetchLike = fetch,
): Promise<KeyActionResult> {
  const row = await readConfig();
  if (!row) return { ok: false, code: "vault_unavailable" };
  if (row.version !== version) return { ok: false, code: "stale" };
  if (
    !row.configured ||
    !row.secret ||
    validateMuse2ApiBaseUrl(baseUrl) !== validateMuse2ApiBaseUrl(row.baseUrl)
  )
    return { ok: false, code: "reenter_key" };
  return testMuse2ApiConnection(row.baseUrl, row.secret, send);
}
async function configFor(deps: Muse2ApiDependencies): Promise<Muse2ApiConfig | null> {
  const config =
    deps.config === undefined
      ? await resolveMuse2ApiConfig()
      : typeof deps.config === "function"
        ? await deps.config()
        : deps.config;
  if (!config) return null;
  const baseUrl = validateMuse2ApiBaseUrl(config.baseUrl);
  return baseUrl && validKey(config.apiKey) && !baseUrl.includes(config.apiKey)
    ? { ...config, baseUrl }
    : null;
}
const validTaskId = (id: string) =>
  !!id && id.length <= 500 && !/^[.]+$/.test(id) && !/[\p{Cc}]/u.test(id);
const uncertain = (): DispatchOutcome<never> => ({
  kind: "uncertain",
  reason: "Muse2API outcome is uncertain; manual review required",
});
function failure(out: ApiResult): DispatchOutcome<never> | null {
  if (out.type !== "response") return uncertain();
  if (out.status >= 200 && out.status < 300) return null;
  // Never reflect provider error bodies: they may contain secrets/internal addresses.
  if ([400, 401, 402, 403, 404, 405, 415, 422, 429].includes(out.status))
    return {
      kind: "rejected",
      code: `http_${out.status}`,
      message: "Muse2API rejected the request",
    };
  return uncertain();
}
export async function generateMuseImage(
  req: MuseImageRequest,
  deps: Muse2ApiDependencies = {},
): Promise<DispatchOutcome<{ imageUrl: string; bytes?: Uint8Array; mime?: string }>> {
  if (!req.prompt.trim() || !["1:1", "16:9", "9:16", "4:3"].includes(req.aspectRatio))
    return { kind: "rejected", code: "invalid_input", message: "Unsupported image input" };
  const config = await configFor(deps);
  if (!config)
    return {
      kind: "rejected",
      code: "muse2api_not_configured",
      message: "Muse2API is not configured",
    };
  const out = await apiRequest(config, "/images/generations", deps.fetchImpl ?? fetch, {
    model: "muse-image",
    prompt: req.prompt,
    size: req.aspectRatio,
    response_format: "url",
  });
  const failed = failure(out);
  if (failed) return failed;
  const data = out.type === "response" ? asRecord(out.body)?.["data"] : null;
  const raw = Array.isArray(data) ? asString(asRecord(data[0])?.["url"]) : null;
  const imageUrl = raw ? resolveMuseMediaUrl(raw, config.baseUrl) : null;
  if (!imageUrl) return uncertain();
  const media = await downloadMuseMedia(imageUrl, {
    baseUrl: config.baseUrl,
    kind: "image",
    fetchImpl: deps.fetchImpl ?? fetch,
  });
  return media.ok
    ? { kind: "accepted", value: { imageUrl, bytes: media.bytes, mime: media.mime } }
    : uncertain();
}
/** Creates durable image work once; even immediate completion is subsequently polled by id. */
export async function createMuseImageTask(
  req: MuseImageTaskRequest,
  deps: Muse2ApiDependencies = {},
): Promise<DispatchOutcome<{ taskId: string; status?: "queued" | "processing" | "completed" }>> {
  if (
    !req.prompt.trim() ||
    !["1:1", "16:9", "9:16", "4:3"].includes(req.aspectRatio) ||
    typeof req.idempotencyKey !== "string" ||
    !/^[\x20-\x7e]{1,200}$/.test(req.idempotencyKey) ||
    !req.idempotencyKey.trim()
  )
    return { kind: "rejected", code: "invalid_input", message: "Unsupported image input" };
  const config = await configFor(deps);
  if (!config)
    return {
      kind: "rejected",
      code: "muse2api_not_configured",
      message: "Muse2API is not configured",
    };
  const out = await apiRequest(
    config,
    "/images/tasks",
    deps.fetchImpl ?? fetch,
    {
      model: "muse-image",
      prompt: req.prompt,
      aspect_ratio: req.aspectRatio,
      size: req.aspectRatio,
      response_format: "url",
    },
    req.idempotencyKey,
  );
  const failed = failure(out);
  if (failed) return failed;
  if (out.type !== "response" || ![200, 202].includes(out.status)) return uncertain();
  const row = asRecord(out.body);
  const taskId = asString(row?.["id"] ?? row?.["task_id"]);
  const status = row?.["status"];
  return taskId &&
    validTaskId(taskId) &&
    !taskId.includes(config.apiKey) &&
    (status === "queued" || status === "processing" || status === "completed")
    ? { kind: "accepted", value: { taskId, status } }
    : uncertain();
}
export async function pollMuseImageTask(
  taskId: string,
  deps: Muse2ApiDependencies = {},
): Promise<MuseImagePollOutcome> {
  if (!validTaskId(taskId)) return { state: "unrecognized", reason: "Invalid task identifier" };
  const config = await configFor(deps);
  if (!config) return { state: "unknown", reason: "Muse2API is not configured", pollAfterMs: null };
  const out = await apiRequest(
    config,
    `/images/tasks/${encodeURIComponent(taskId)}`,
    deps.fetchImpl ?? fetch,
  );
  if (out.type !== "response" || out.status < 200 || out.status >= 300)
    return { state: "unknown", reason: "Muse2API status check unavailable", pollAfterMs: null };
  const row = asRecord(out.body);
  const status = row?.["status"];
  if (status === "queued" || status === "pending" || status === "processing")
    return { state: "pending", pollAfterMs: null };
  if (status === "failed")
    return {
      state: "failed",
      code: "provider_failed",
      message: "Muse2API generation failed",
      retryable: false,
    };
  if (status === "completed" || status === "succeeded") {
    const data = row?.["data"];
    const raw = asString(
      asRecord(row?.["result"])?.["url"] ??
        (Array.isArray(data) ? asRecord(data[0])?.["url"] : undefined) ??
        row?.["url"],
    );
    const imageUrl = raw ? resolveMuseMediaUrl(raw, config.baseUrl) : null;
    if (imageUrl) return { state: "completed", imageUrl };
  }
  return { state: "unrecognized", reason: "Unrecognized Muse2API status or missing result" };
}
export async function createMuseVideo(
  req: MuseVideoRequest,
  deps: Muse2ApiDependencies = {},
): Promise<DispatchOutcome<{ taskId: string; status?: "queued" | "processing" }>> {
  if (
    !req.prompt.trim() ||
    !["16:9", "9:16", "1:1"].includes(req.aspectRatio) ||
    (req.duration !== undefined && req.duration !== 5)
  )
    return { kind: "rejected", code: "invalid_input", message: "Unsupported video input" };
  const config = await configFor(deps);
  if (!config)
    return {
      kind: "rejected",
      code: "muse2api_not_configured",
      message: "Muse2API is not configured",
    };
  const out = await apiRequest(config, "/videos", deps.fetchImpl ?? fetch, {
    model: "muse-video",
    prompt: req.prompt,
    duration: req.duration ?? 5,
    aspect_ratio: req.aspectRatio,
    size: req.aspectRatio,
  });
  const failed = failure(out);
  if (failed) return failed;
  const row = out.type === "response" ? asRecord(out.body) : null;
  const taskId = asString(row?.["id"] ?? row?.["task_id"]);
  const status = row?.["status"];
  return taskId &&
    validTaskId(taskId) &&
    !taskId.includes(config.apiKey) &&
    (status === "queued" || status === "processing")
    ? { kind: "accepted", value: { taskId, status } }
    : uncertain();
}
export async function pollMuseVideo(
  taskId: string,
  deps: Muse2ApiDependencies = {},
): Promise<MuseVideoPollOutcome> {
  if (!validTaskId(taskId)) return { state: "unrecognized", reason: "Invalid task identifier" };
  const config = await configFor(deps);
  if (!config) return { state: "unknown", reason: "Muse2API is not configured", pollAfterMs: null };
  const out = await apiRequest(
    config,
    `/videos/${encodeURIComponent(taskId)}`,
    deps.fetchImpl ?? fetch,
  );
  if (out.type !== "response" || out.status < 200 || out.status >= 300)
    return { state: "unknown", reason: "Muse2API status check unavailable", pollAfterMs: null };
  const row = asRecord(out.body);
  const status = row?.["status"];
  if (status === "queued" || status === "pending" || status === "processing")
    return { state: "pending", pollAfterMs: null };
  if (row?.["status"] === "failed")
    return {
      state: "failed",
      code: "provider_failed",
      message: "Muse2API generation failed",
      retryable: false,
    };
  if (
    status === "completed" ||
    status === "succeeded" ||
    status === "success" ||
    status === "done"
  ) {
    const raw = asString(
      asRecord(row?.["result"])?.["url"] ?? asRecord(row?.["video"])?.["url"] ?? row?.["url"],
    );
    const videoUrl = raw ? resolveMuseMediaUrl(raw, config.baseUrl) : null;
    if (videoUrl) return { state: "completed", videoUrl };
  }
  return { state: "unrecognized", reason: "Unrecognized Muse2API status or missing result" };
}

/** Inspect the raw path, never a URL-normalized path (which erases ../). */
function safeRawPath(raw: string): boolean {
  let value = raw;
  for (let depth = 0; depth < 8; depth++) {
    if (
      /[\\\p{Cc}]/u.test(value) ||
      value.split(/[/?#]/).some((part) => part === "." || part === "..")
    )
      return false;
    let decoded: string;
    try {
      decoded = decodeURIComponent(value);
    } catch {
      return false;
    }
    if (decoded === value) return true;
    value = decoded;
  }
  return false;
}
/** Provider-local /v1/media paths are rebased to the configured HTTPS origin, never fetched on an internal origin. */
export function resolveMuseMediaUrl(raw: string, baseUrl: string): string | null {
  const base = validateMuse2ApiBaseUrl(baseUrl);
  if (!base || raw.length > 8000 || /[\s\\\p{Cc}]/u.test(raw)) return null;
  const absolute = /^https?:\/\/[^/]+(\/[^?#]*)?(\?[^#]*)?$/i.exec(raw);
  const relative = raw.startsWith("/v1/media/") || raw.startsWith("v1/media/");
  if (!absolute && !relative) return null;
  // Preserve the raw spelling for traversal checks; URL.pathname is too late.
  const pathAndQuery = absolute
    ? (absolute[1] ?? "/") + (absolute[2] ?? "")
    : raw.startsWith("/")
      ? raw
      : "/" + raw;
  const path = pathAndQuery.split("?")[0]!;
  if (
    !path.startsWith("/v1/media/") ||
    path.length <= "/v1/media/".length ||
    !safeRawPath(pathAndQuery) ||
    raw.includes("#")
  )
    return null;
  if (absolute) {
    try {
      const url = new URL(raw);
      if (url.username || url.password) return null;
    } catch {
      return null;
    }
  }
  return new URL(base).origin + pathAndQuery;
}
export const MUSE_MEDIA_LIMITS = { image: 20 * 1024 * 1024, video: 60 * 1024 * 1024 } as const;
function publicMediaUrl(raw: string): string | null {
  const safe = validateMuse2ApiBaseUrl(raw.split("?")[0]!);
  if (!safe || !safeRawPath(raw)) return null;
  try {
    const url = new URL(raw);
    return url.protocol === "https:" && !url.username && !url.password && !url.hash
      ? url.href
      : null;
  } catch {
    return null;
  }
}
/** Bounded streaming download, no API Authorization/cookies, and every redirect revalidated. */
export async function downloadMuseMedia(
  raw: string,
  opts: { baseUrl: string; kind: MediaKind; fetchImpl?: FetchLike; timeoutMs?: number },
): Promise<MediaBytes> {
  let current = resolveMuseMediaUrl(raw, opts.baseUrl);
  const fail = (
    code: "unsafe_media_host" | "media_too_large" | "media_bad_type" | "media_fetch_failed",
  ): MediaBytes => ({
    ok: false,
    code,
    message: "Muse2API media unavailable",
    transient: code === "media_fetch_failed",
  });
  if (!current) return fail("unsafe_media_host");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 60_000);
  try {
    for (let hop = 0; hop <= 3; hop++) {
      const safe = publicMediaUrl(current);
      if (!safe) return fail("unsafe_media_host");
      const response = await guardedFetch(opts.fetchImpl ?? fetch)(safe, {
        method: "GET",
        redirect: "manual",
        credentials: "omit",
        signal: controller.signal,
      });
      if (response.status >= 300 && response.status < 400) {
        await response.body?.cancel();
        const location = response.headers.get("location");
        if (!location || hop === 3 || !safeRawPath(location)) return fail("unsafe_media_host");
        const next = new URL(location, safe);
        // A provider redirect must never switch destinations or escape its media route.
        if (next.origin !== new URL(opts.baseUrl).origin) return fail("unsafe_media_host");
        const resolved = resolveMuseMediaUrl(next.href, opts.baseUrl);
        if (!resolved) return fail("unsafe_media_host");
        current = resolved;
        continue;
      }
      if (!response.ok) {
        await response.body?.cancel();
        return fail("media_fetch_failed");
      }
      const bytes = await boundedBytes(response, MUSE_MEDIA_LIMITS[opts.kind]);
      if (!bytes) return fail("media_too_large");
      const mime = sniffMime(bytes);
      const valid =
        opts.kind === "image"
          ? mime?.startsWith("image/") && bytes.length >= 12
          : mime === "video/mp4" && bytes.length >= 12;
      return valid && mime ? { ok: true, bytes, mime } : fail("media_bad_type");
    }
    return fail("media_fetch_failed");
  } catch {
    return fail("media_fetch_failed");
  } finally {
    clearTimeout(timer);
  }
}

export async function muse2ApiConnected(): Promise<boolean> {
  return !!(await resolveMuse2ApiConfig());
}
