import { asRecord, asString, requestJson, type FetchLike } from "./http.server";

export const VIBI_BASE = "https://api.vibi.pro";
export type VibiOutcome =
  | { state: "completed"; audioUrl: string; seconds: number | null }
  | { state: "pending" }
  | { state: "failed" }
  | { state: "uncertain" };
const safeAudioUrl = (value: string) => {
  try { const u = new URL(value); return u.protocol === "https:" && !u.username && !u.password ? value : null; }
  catch { return null; }
};
export function createVibiTts(opts: { apiKey: string; fetchImpl?: FetchLike; timeoutMs?: number }) {
  const send = opts.fetchImpl ?? ((input, init) => fetch(input, init));
  const timeout = opts.timeoutMs ?? 30_000;
  const headers = { "xi-api-key": opts.apiKey, Accept: "application/json" };
  return {
    async test() { const r = await requestJson(send, `${VIBI_BASE}/v1/models`, { method: "GET", headers }, timeout); return r.type === "response" && r.status === 200; },
    async createTask(input: { voiceId: string; text: string; modelId: string; languageCode?: string; voiceSettings?: Record<string, unknown> }) {
      const body = { text: input.text, model_id: input.modelId, provider: "elevenlabs", export_transcript: true,
        ...(input.languageCode ? { language_code: input.languageCode } : {}), ...(input.voiceSettings ? { voice_settings: input.voiceSettings } : {}) };
      const r = await requestJson(send, `${VIBI_BASE}/v1/text-to-speech/${encodeURIComponent(input.voiceId)}`, { method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify(body) }, timeout);
      if (r.type !== "response" || r.status < 200 || r.status >= 300) return null;
      const d = asRecord(r.body); return asString(d?.["history_id"]) ?? asString(d?.["id"]) ?? asString(asRecord(d?.["data"])?.["history_id"]);
    },
    async getTask(historyId: string): Promise<VibiOutcome> {
      const r = await requestJson(send, `${VIBI_BASE}/v1/history/${encodeURIComponent(historyId)}`, { method: "GET", headers }, timeout);
      if (r.type !== "response" || r.status < 200 || r.status >= 300) return { state: "uncertain" };
      const d = asRecord(r.body); const status = String(d?.["status"] ?? "").toLowerCase();
      if (["pending", "processing"].includes(status)) return { state: "pending" };
      if (status === "failed") return { state: "failed" };
      const result = asRecord(d?.["result"]) ?? asRecord(d?.["data"]) ?? d;
      const audioUrl = safeAudioUrl(asString(result?.["audio_url"]) ?? "");
      if (status !== "completed" || !audioUrl) return { state: "uncertain" };
      const seconds = Number(result?.["audio_seconds"] ?? result?.["duration"]);
      return { state: "completed", audioUrl, seconds: Number.isFinite(seconds) && seconds > 0 ? seconds : null };
    },
    async downloadAudio(url: string, maxBytes = 100 * 1024 * 1024) {
      const valid = safeAudioUrl(url); if (!valid) return null;
      try {
        let current = valid;
        for (let hop = 0; hop <= 2; hop++) {
          const r = await send(current, { method: "GET", redirect: "manual", signal: AbortSignal.timeout(timeout) });
          if (r.status >= 300 && r.status < 400) {
            const location = r.headers.get("location");
            if (!location || hop === 2) return null;
            const next = safeAudioUrl(new URL(location, current).toString());
            if (!next) return null;
            current = next;
            continue;
          }
          const type = (r.headers.get("content-type") ?? "").split(";")[0]!.toLowerCase();
          if (!r.ok || !["audio/mpeg", "audio/mp3", "application/octet-stream"].includes(type)) return null;
          const bytes = new Uint8Array(await r.arrayBuffer());
          return bytes.length > 0 && bytes.length <= maxBytes ? bytes : null;
        }
        return null;
      } catch { return null; }
    },
  };
}
