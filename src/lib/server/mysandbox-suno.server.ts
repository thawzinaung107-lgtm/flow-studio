import type { MusicOptions } from "../editor-audio";
import { fetchSafeAudio, safeAudioUrl, isDefiniteAudioRejection } from "./safe-audio-fetch.server";
import { asRecord, asString, requestJson, type FetchLike } from "./http.server";
export const SUNO_BASE = "https://global-api.mysandbox.vip/v1/suno";
export type SunoSubmit =
  | { state: "accepted"; taskId: string }
  | { state: "failed"; fallbackEligible: true }
  | { state: "uncertain"; fallbackEligible: false };
export type SunoPoll =
  | { state: "pending" }
  | { state: "completed"; audioUrl: string }
  | { state: "failed"; fallbackEligible: true }
  | { state: "uncertain"; fallbackEligible: false };
export function createMySandboxSuno(opts: {
  apiKey: string;
  fetchImpl?: FetchLike;
  timeoutMs?: number;
}) {
  const send = opts.fetchImpl ?? ((i, init) => fetch(i, init));
  const timeout = opts.timeoutMs ?? 30_000;
  const headers = { Authorization: `Bearer ${opts.apiKey}`, Accept: "application/json" };
  return {
    async test() {
      const r = await requestJson(
        send,
        `${SUNO_BASE}/pricing`,
        { method: "GET", headers },
        timeout,
      );
      return r.type === "response" && r.status >= 200 && r.status < 300;
    },
    async submit(
      req: MusicOptions & {
        orderId: string;
        prompt: string;
        model: string;
        instrumental?: boolean;
      },
    ): Promise<SunoSubmit> {
      if (!/^[A-Za-z0-9._:-]{8,128}$/.test(req.orderId))
        return { state: "uncertain", fallbackEligible: false };
      const { model, prompt, title, tags, negativeTags, lyrics } = req;
      const instrumental = req.instrumental ?? true;
      const body =
        req.mode === "custom"
          ? {
              mode: "custom",
              model,
              ...(title ? { title: title.slice(0, 100) } : {}),
              tags: (tags || prompt).slice(0, 1000),
              ...(negativeTags ? { negative_tags: negativeTags.slice(0, 1000) } : {}),
              instrumental,
              ...(!instrumental && lyrics ? { lyrics: lyrics.slice(0, 5000) } : {}),
            }
          : { mode: "simple", model, description: prompt.slice(0, 3000), instrumental };
      const r = await requestJson(
        send,
        `${SUNO_BASE}/generate`,
        {
          method: "POST",
          headers: {
            ...headers,
            "Content-Type": "application/json",
            "Idempotency-Key": req.orderId,
          },
          body: JSON.stringify(body),
        },
        timeout,
      );
      if (r.type !== "response") return { state: "uncertain", fallbackEligible: false };
      if (isDefiniteAudioRejection(r.status)) return { state: "failed", fallbackEligible: true };
      if (r.status !== 202) return { state: "uncertain", fallbackEligible: false };
      const id = asString(asRecord(r.body)?.["task_id"]);
      return id
        ? { state: "accepted", taskId: id }
        : { state: "uncertain", fallbackEligible: false };
    },
    async poll(taskId: string): Promise<SunoPoll> {
      const r = await requestJson(
        send,
        `${SUNO_BASE}/tasks/${encodeURIComponent(taskId)}`,
        { method: "GET", headers },
        timeout,
      );
      if (r.type !== "response" || r.status < 200 || r.status >= 300)
        return { state: "uncertain", fallbackEligible: false };
      const row = asRecord(r.body);
      const status = String(row?.["status"] ?? "").toLowerCase();
      if (["queued", "submitting", "processing"].includes(status)) return { state: "pending" };
      if (status === "failed") return { state: "failed", fallbackEligible: true };
      if (status === "submission_unknown") return { state: "uncertain", fallbackEligible: false };
      if (["completed", "partial"].includes(status) && Array.isArray(row?.["clips"])) {
        for (const clip of row["clips"]) {
          const url = safeAudioUrl(asString(asRecord(clip)?.["audio_url"]) ?? "");
          if (url) return { state: "completed", audioUrl: url };
        }
      }
      return { state: "uncertain", fallbackEligible: false };
    },
    async downloadAudio(url: string, maxBytes?: number) {
      return fetchSafeAudio(url, {
        ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}),
        timeoutMs: timeout,
        ...(maxBytes === undefined ? {} : { maxBytes }),
      });
    },
  };
}
