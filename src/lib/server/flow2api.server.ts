// Flow2API adapter: image and video generation, always through a scoped gateway key.
// Only two documented endpoints are ever called: GET /v1/models and
// POST /v1beta/models/{model}:generateContent. No admin or token endpoints, no user-supplied URLs.
// Health is judged from the authenticated model list alone; no /health endpoint is assumed.
// Gateway contract: models answer { data: [{ id, object: "model" }] }; a finished video is
// candidates[0].content.parts[].fileData.fileUri, or an https link inside a text part.
import { VIDEO_MODEL_ALLOWLIST } from "../catalog";
import {
  asRecord,
  asString,
  classifyFailure,
  requestJson,
  type DispatchOutcome,
  type FetchLike,
} from "./http.server";

export type FlowMedia =
  { type: "inline"; mime: string; base64: string } | { type: "url"; url: string };

export type FlowResult =
  | DispatchOutcome<FlowMedia>
  /** The gateway answered 2xx but no video could be found in the answer. */
  | { kind: "unrecognized" };

export const FLOW_IMAGES = [
  "nano-banana-3",
  "gemini-3.1-flash-image",
  "gemini-3.1-flash-lite-image",
  "gemini-3.0-pro-image",
  "gemini-3.1-flash-image-thinking-low",
  "gemini-3.1-flash-image-thinking-high",
];
export interface FlowPicture {
  mimeType: string;
  data: string;
}
export interface FlowOptions {
  job: string;
  ratio: string;
  mode?: string;
  seconds?: number;
  size?: string;
  source?: string;
  pictures?: FlowPicture[];
}
function allowed(model: string) {
  return isAllowedVideoModel(model) || FLOW_IMAGES.includes(model);
}

export interface FlowClient {
  listModels(): Promise<{ ok: true; models: string[] } | { ok: false; message: string }>;
  generate(model: string, prompt: string, options?: FlowOptions): Promise<FlowResult>;
}

export function isAllowedVideoModel(model: string): boolean {
  return (VIDEO_MODEL_ALLOWLIST as readonly string[]).includes(model);
}

/** Reads model ids from either `{ models: [{ name: "models/x" }] }` or `{ data: [{ id: "x" }] }`. */
export function parseModelIds(body: unknown): string[] {
  const root = asRecord(body);
  const list = Array.isArray(root?.["models"])
    ? root["models"]
    : Array.isArray(root?.["data"])
      ? root["data"]
      : [];
  const ids: string[] = [];
  for (const item of list as unknown[]) {
    const rec = asRecord(item);
    const raw =
      typeof item === "string" ? item : (asString(rec?.["id"]) ?? asString(rec?.["name"]));
    if (raw) ids.push(raw.replace(/^models\//, ""));
  }
  return ids;
}

export function parseFlowMedia(body: unknown): FlowMedia | null {
  const candidates = asRecord(body)?.["candidates"];
  if (!Array.isArray(candidates)) return null;
  for (const candidate of candidates) {
    const parts = asRecord(asRecord(candidate)?.["content"])?.["parts"];
    if (!Array.isArray(parts)) continue;
    for (const part of parts) {
      const rec = asRecord(part);
      const inline = asRecord(rec?.["inlineData"]) ?? asRecord(rec?.["inline_data"]);
      const data = asString(inline?.["data"]);
      if (data) {
        return {
          type: "inline",
          mime: asString(inline?.["mimeType"]) ?? asString(inline?.["mime_type"]) ?? "",
          base64: data,
        };
      }
      const file = asRecord(rec?.["fileData"]) ?? asRecord(rec?.["file_data"]);
      const uri = asString(file?.["fileUri"]) ?? asString(file?.["file_uri"]);
      if (uri) return { type: "url", url: uri };
    }
    for (const part of parts) {
      const text = asString(asRecord(part)?.["text"]);
      const match = text ? /https:\/\/[^\s"'<>)\]]+/.exec(text) : null;
      if (match) return { type: "url", url: match[0].replace(/[.,;:!?]+$/, "") };
    }
  }
  return null;
}

export function createFlowClient(opts: {
  baseUrl: string;
  apiKey: string;
  fetchImpl?: FetchLike;
  timeoutMs?: number;
}): FlowClient {
  const fetchImpl: FetchLike = opts.fetchImpl ?? ((input, init) => fetch(input, init));
  const headers = { Authorization: `Bearer ${opts.apiKey}`, Accept: "application/json" };

  return {
    async listModels() {
      const out = await requestJson(
        fetchImpl,
        `${opts.baseUrl}/v1/models`,
        { method: "GET", headers },
        15_000,
      );
      if (out.type !== "response")
        return { ok: false, message: out.type === "timeout" ? "timed out" : "unreachable" };
      if (out.status < 200 || out.status >= 300)
        return { ok: false, message: `HTTP ${out.status}` };
      return { ok: true, models: parseModelIds(out.body).filter(allowed) };
    },

    async generate(model, prompt, options) {
      const { pictures = [], ...scene } = options ?? {};
      if (!allowed(model)) {
        return {
          kind: "rejected",
          code: "model_not_allowed",
          message: "This model is not on the allowlist",
        };
      }
      const out = await requestJson(
        fetchImpl,
        `${opts.baseUrl}/v1beta/models/${encodeURIComponent(model)}:generateContent`,
        {
          method: "POST",
          headers: { ...headers, "Content-Type": "application/json" },
          body: JSON.stringify({
            contents: [
              { parts: [{ text: prompt }, ...pictures.map((inlineData) => ({ inlineData }))] },
            ],
            ...(options ? { scene } : {}),
          }),
        },
        opts.timeoutMs ?? 240_000,
      );
      const failure = classifyFailure(out);
      if (failure) return failure;
      const media = out.type === "response" ? parseFlowMedia(out.body) : null;
      return media ? { kind: "accepted", value: media } : { kind: "unrecognized" };
    },
  };
}
