import { MODELS, validPremium } from "@/lib/premium-models";
import { asRecord, requestJson, type FetchLike } from "./http.server";
import { JPI_HOST } from "./jcsdo.server";

const origin = `https://${JPI_HOST}`;
const findModel = (value: unknown) => MODELS.find((m) => m.key === value || m.id === value);
export type PremiumResult =
  | { status: "pending"; id: string }
  | { status: "done"; url: string }
  | { status: "failed" }
  | { status: "review" };

type Input = {
  model: string;
  prompt: string;
  duration: number;
  resolution: string;
  ratio: string;
  mode: string;
  images: string[];
  motionUrl?: string | undefined;
  maxCost?: number | undefined;
};
const failed = { status: "failed" } as const;
const review = { status: "review" } as const;

function ceiling() {
  const limit = Number(process.env["JENCA_VIDEO_MAX_CREDITS"] ?? 17400);
  return process.env["JENCA_VIDEO_ENABLED"] === "true" && Number.isSafeInteger(limit) && limit > 0
    ? limit
    : null;
}
function usesVault() {
  return process.env["JENCA_PREMIUM_KEY_SOURCE"] === "vault";
}
// Synchronous worker switch. Each operation resolves the current credential separately.
export function premiumReady(): boolean {
  return ceiling() !== null && (usesVault() || !!process.env["JENCA_API_KEY"]?.trim());
}
async function config() {
  const limit = ceiling();
  if (!limit) return null;
  if (!usesVault()) {
    const key = process.env["JENCA_API_KEY"]?.trim();
    return key ? { key, limit } : null;
  }
  try {
    const { resolveProviderKey } = await import("./vault-secrets.server");
    const key = await resolveProviderKey("jcsdo");
    return key ? { key, limit } : null;
  } catch {
    // Never substitute an editor or environment key for a disabled or unavailable Vault key.
    return null;
  }
}
export function premiumMediaHosts(): string[] {
  return [JPI_HOST];
}

function secureUrl(value: string) {
  const url = typeof value === "string" && URL.parse(value);
  return url && url.protocol === "https:" && !url.username && !url.password;
}

function standardRequest(input: Input) {
  const { prompt, mode, duration, resolution, ratio, images, motionUrl } = input;
  const model = findModel(input.model);
  if (
    !model ||
    typeof prompt !== "string" ||
    !prompt.trim() ||
    !Array.isArray(images) ||
    !validPremium({ ...input, model: model.key, motionId: motionUrl }) ||
    !images.every(secureUrl) ||
    (motionUrl !== undefined && !secureUrl(motionUrl))
  )
    return null;
  return {
    model: model.id,
    standard: {
      prompt,
      mode,
      ...(model.kind === "video" ? { duration: `${duration}s` } : {}),
      ...(resolution === "auto" ? {} : { resolution }),
      ...(ratio === "auto" ? {} : { aspectRatio: ratio }),
      ...(images.length ? { referenceImages: [...images] } : {}),
      ...(motionUrl ? { referenceVideos: [motionUrl] } : {}),
    },
  };
}

function request(send: FetchLike, key: string, path: string, body?: object) {
  return requestJson(
    send,
    origin + "/v1" + path,
    {
      method: body ? "POST" : "GET",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      ...(body ? { body: JSON.stringify(body) } : {}),
    },
    body || path.startsWith("/jobs/") ? 30000 : 10000,
  );
}

// Only the public catalog is cached. Wallet and estimates are always fresh.
let cachedCatalog: { until: number; data: Awaited<ReturnType<typeof request>> } | undefined;
async function readCatalog(send: FetchLike, key: string) {
  if (send === fetch && cachedCatalog && cachedCatalog.until > Date.now())
    return cachedCatalog.data;
  const data = await request(send, key, "/models");
  if (
    send === fetch &&
    data.type === "response" &&
    data.status === 200 &&
    Array.isArray(asRecord(data.body)?.["models"])
  )
    cachedCatalog = { data, until: Date.now() + 30000 };
  return data;
}
// Server-only: callers must authorize admin access before exposing wallet information.
export async function premiumStatus(
  send: FetchLike = fetch,
): Promise<{ available: string[]; balance: number | null; connected: boolean }> {
  const cfg = await config();
  if (!cfg) return { available: [], balance: null, connected: false };
  const [catalog, account] = await Promise.all([
    readCatalog(send, cfg.key),
    request(send, cfg.key, "/wallet"),
  ]);
  const models =
    catalog.type === "response" && catalog.status === 200
      ? asRecord(catalog.body)?.["models"]
      : null;
  const wallet =
    account.type === "response" && account.status === 200
      ? asRecord(asRecord(account.body)?.["wallet"])
      : null;
  const balance = wallet?.["available"];
  const active = new Set<string>();
  if (Array.isArray(models))
    for (const row of models) {
      const m = asRecord(row);
      const id = m?.["id"];
      if (
        typeof id === "string" &&
        (m?.["is_active"] === 1 || m?.["is_active"] === true) &&
        (m?.["is_maintenance"] === 0 || m?.["is_maintenance"] === false)
      )
        active.add(id);
    }
  const validBalance = typeof balance === "number" && Number.isFinite(balance) ? balance : null;
  return {
    available: MODELS.filter((m) => active.has(m.id)).map((m) => m.key),
    balance: validBalance,
    connected: validBalance !== null && Array.isArray(models),
  };
}

// The standard models publish complete per-output prices instead of live estimates.
// Resolve one matching row, never a price for a different mode, duration or resolution.
function matrixPrice(body: unknown, input: Input) {
  const m = findModel(input.model);
  const data = asRecord(body);
  const models = data?.["models"],
    pricing = data?.["pricing"];
  if (!m || !Array.isArray(models) || !Array.isArray(pricing) || data?.["error"]) return null;
  const entry = models.map(asRecord).find((row) => row?.["id"] === m.id);
  const caps = asRecord(entry?.["caps"]);
  if (
    !entry ||
    entry["type"] !== m.kind ||
    (entry["is_active"] !== 1 && entry["is_active"] !== true) ||
    (entry["is_maintenance"] !== 0 && entry["is_maintenance"] !== false) ||
    !caps ||
    caps["livePricing"]
  )
    return null;
  const has = (name: string, value: string) =>
    Array.isArray(caps[name]) && caps[name].includes(value);
  const duration = m.kind === "video" ? `${input.duration}s` : null;
  if (
    !has("modes", input.mode) ||
    !has("resolutions", input.resolution) ||
    !has("aspectRatios", input.ratio) ||
    (duration && !has("durations", duration))
  )
    return null;
  const rows = pricing.map(asRecord).filter((row) => row?.["model"] === m.id);
  const matches = rows.filter(
    (row) =>
      row &&
      row["service_type"] === m.kind &&
      row["price_unit"] === (duration ? "per_video" : "per_image") &&
      row["duration"] === duration &&
      ((row["input_mode"] === input.mode && row["resolution"] === input.resolution) ||
        (m.key === "flux" &&
          rows.length === 1 &&
          row["input_mode"] === null &&
          row["resolution"] === null)),
  );
  const value = matches[0]?.["sell_price"];
  return matches.length === 1 && typeof value === "number" && Number.isSafeInteger(value)
    ? value
    : null;
}

async function getQuote(input: Input, send: FetchLike) {
  const cfg = await config();
  const payload = standardRequest(input);
  if (!cfg || !payload) return null;
  const limit = input.maxCost === undefined ? cfg.limit : input.maxCost;
  if (!Number.isFinite(limit) || limit <= 0) return null;
  const model = findModel(input.model)!;
  const live = ["grok", "mini", "kling"].includes(model.key);
  // Always refresh the matrix immediately before a paid dispatch.
  const quote = live
    ? await request(send, cfg.key, "/jobs/estimate", payload)
    : input.maxCost === undefined
      ? await readCatalog(send, cfg.key)
      : await request(send, cfg.key, "/models");
  if (quote.type !== "response" || quote.status !== 200) return null;
  const data = asRecord(quote.body);
  const cost = live ? data?.["cost"] : matrixPrice(quote.body, input);
  if (
    data?.["error"] ||
    typeof cost !== "number" ||
    !Number.isFinite(cost) ||
    cost <= 0 ||
    cost > Math.min(cfg.limit, limit)
  )
    return null;
  return { payload, cost, key: cfg.key };
}
export async function premiumEstimate(
  input: Input,
  send: FetchLike = fetch,
): Promise<number | null> {
  return (await getQuote(input, send))?.cost ?? null;
}
export async function premiumSubmit(input: Input, send: FetchLike = fetch): Promise<PremiumResult> {
  const quote = await getQuote(input, send);
  if (!quote) return failed;
  const { key, payload, cost } = quote;
  // Standard quotes are not price locks. Never repeat this POST, even on a cost mismatch.
  const result = await request(send, key, "/jobs", { model: payload.model, ...payload.standard });
  if (result.type !== "response") return review;
  const data = asRecord(result.body);
  const id = data?.["jobId"];
  if (
    [400, 401, 402, 409, 429].includes(result.status) &&
    id === undefined &&
    data?.["images"] === undefined &&
    typeof data?.["error"] === "string"
  )
    return failed;
  if (findModel(payload.model)?.kind === "image") {
    if (result.status !== 200 || id !== undefined || data?.["cost"] !== cost || data["error"])
      return review;
    return mediaResult(data["images"]);
  }
  if (
    data?.["images"] !== undefined ||
    result.status !== 201 ||
    typeof id !== "number" ||
    !Number.isSafeInteger(id) ||
    id <= 0 ||
    data?.["cost"] !== cost ||
    data["error"]
  )
    return review;
  return { status: "pending", id: String(id) };
}

export async function premiumPoll(
  id: string,
  send: FetchLike = fetch,
  expectedModel?: string,
): Promise<PremiumResult> {
  const cfg = await config();
  if (!cfg || !/^[1-9]\d*$/.test(id) || !Number.isSafeInteger(Number(id))) return review;
  const result = await request(send, cfg.key, `/jobs/${id}`);
  if (result.type !== "response" || result.status !== 200) return review;
  const job = asRecord(asRecord(result.body)?.["job"]);
  if (
    !job ||
    (expectedModel !== undefined && findModel(expectedModel)?.id !== job["model"]) ||
    job["id"] !== Number(id) ||
    !MODELS.some((m) => m.kind === "video" && m.id === job["model"])
  )
    return review;
  const outputs = job["outputs"];
  switch (job["status"]) {
    case "queued":
    case "running":
      return { status: "pending", id };
    case "failed":
      return Array.isArray(outputs) && outputs.length ? review : failed;
    case "completed":
      return job["error"] || job["outputs_expired"] ? review : mediaResult(outputs);
    default:
      return review;
  }
}

function mediaResult(outputs: unknown): PremiumResult {
  if (!Array.isArray(outputs) || outputs.length !== 1 || typeof outputs[0] !== "string")
    return review;
  const url = URL.parse(outputs[0], origin);
  if (
    !url ||
    url.origin !== origin ||
    url.username ||
    url.password ||
    !url.pathname.startsWith("/media/") ||
    url.pathname === "/media/"
  )
    return review;
  return { status: "done", url: url.href };
}
