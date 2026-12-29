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
const text = (value: unknown) => asString(value)?.trim() || null;

export function createVibiTts(opts: { apiKey: string; fetchImpl?: FetchLike; timeoutMs?: number }) {
  const send = opts.fetchImpl ?? ((input, init) => fetch(input, init));
  const timeout = opts.timeoutMs ?? 30_000;
  const headers = { "xi-api-key": opts.apiKey, Accept: "application/json" };

  async function catalog(path: string, field: "models" | "voices"): Promise<unknown[]> {
    const r = await requestJson(send, `${VIBI_BASE}/v1/${path}`, { method: "GET", headers }, timeout);
    if (r.type !== "response" || r.status !== 200) throw new Error("Catalog unavailable");
    const body = asRecord(r.body);
    const rows = Array.isArray(r.body) ? r.body : body?.[field] ?? body?.["data"];
    if (!Array.isArray(rows)) throw new Error("Catalog unavailable");
    return rows;
  }

  return {
    async listModels(provider?: "elevenlabs" | "minimax" | "capcut") {
      const rows = await catalog(`models${provider ? `?provider=${provider}` : ""}`, "models");
      return rows.flatMap((row) => {
        const model = asRecord(row);
        const id = text(model?.["model_id"]) ?? text(model?.["id"]) ?? text(row);
        if (!id) return [];
        return [{ id, name: text(model?.["name"]) ?? id, description: text(model?.["description"]) }];
      });
    },
    async listVoices({ search, includeShared = true, pageSize = 100 }: {
      search?: string; includeShared?: boolean; pageSize?: number;
    } = {}) {
      const query = search?.trim() ? `&search=${encodeURIComponent(search.trim())}` : "";
      const [defaults, shared] = await Promise.all([
        catalog(`default-voices?page_size=${pageSize}${query}`, "voices"),
        includeShared ? catalog(`shared-voices?page_size=50&sort=trending${query}`, "voices") : [],
      ]);
      const seen = new Set<string>();
      return [...defaults, ...shared].flatMap((row) => {
        const voice = asRecord(row);
        if (!voice) return [];
        const voiceId = text(voice["voice_id"]) ?? text(voice["id"]);
        if (!voiceId || seen.has(voiceId)) return [];
        seen.add(voiceId);
        const labels = asRecord(voice["labels"]);
        return [{
          voiceId,
          name: text(voice["name"]) ?? voiceId,
          description: text(voice["description"]),
          previewUrl: safeAudioUrl(text(voice["preview_url"]) ?? ""),
          gender: text(voice["gender"]) ?? text(labels?.["gender"]),
          accent: text(voice["accent"]) ?? text(labels?.["accent"]),
          category: text(voice["category"]),
        }];
      });
    },
    async test() { const r = await requestJson(send, `${VIBI_BASE}/v1/models`, { method: "GET", headers }, timeout); return r.type === "response" && r.status === 200; },
    async createTask(input: { voiceId: string; text: string; modelId: string; languageCode?: "my" | "en"; voiceSettings?: Record<string, unknown> }) {
      const modelId = input.modelId.trim();
      if (!modelId) return null;
      const provider = modelId.startsWith("speech-") ? "minimax" : modelId === "capcut" ? "capcut" : "elevenlabs";
      const body = { text: input.text, model_id: modelId, provider, export_transcript: true,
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
