import { musicSettings, type MusicOptions } from "../editor-audio";
import { reserveHarnessAttempt } from "./harness-rate-guard.server";
import { fetchSafeAudio, isDefiniteAudioRejection } from "./safe-audio-fetch.server";
import { createTopApi } from "./topapi.server";
import { createMySandboxSuno } from "./mysandbox-suno.server";
import { vaultRpc } from "./vault-rpc.server";
import { r2Env } from "./env.server";
import { r2Put } from "./r2.server";
import { resolveProviderKey } from "./vault-secrets.server";
import { changeProject, loadProject } from "./editor-project.server";

/** Safe result: only stable state codes cross the customer boundary. */
export async function generateProjectBgm(
  userId: string,
  projectId: string,
  prompt: string,
  instrumental = true,
  options: MusicOptions = {},
) {
  const project = await loadProject(userId, projectId);
  if (!project) return { ok: false as const, code: "not_found" };
  const guard = await reserveHarnessAttempt(userId, "bgm");
  if (!guard.ok) return guard;
  const config = await vaultRpc("get_audio_provider_secret", {});
  const settings = config as Record<string, unknown> | null;
  const version = Number(settings?.["version"] ?? 0);
  const primary = settings?.["music_primary"] === "topapi" ? "topapi" : "mysandbox_suno";
  const fallback = settings?.["music_fallback_enabled"] === true;
  const order = primary === "topapi" ? ["topapi", "mysandbox_suno"] : ["mysandbox_suno", "topapi"];
  const trace: Array<{ provider: string; state: string }> = [];
  const r2 = r2Env();
  if (!r2) return { ok: false as const, code: "unavailable" };
  const topKey = await resolveProviderKey("topapi");
  for (let i = 0; i < order.length; i++) {
    const provider = order[i]!;
    let audioUrl: string | null = null;
    if (provider === "mysandbox_suno") {
      const row = settings?.["mysandbox_suno"] as Record<string, unknown> | undefined;
      if (!row?.["enabled"] || !row["secret"]) {
        trace.push({ provider, state: "disabled" });
        if (i === 0 && !fallback) break;
        continue;
      }
      const api = createMySandboxSuno({ apiKey: String(row["secret"]) });
      const sent = await api.submit({
        ...options,
        orderId: crypto.randomUUID(),
        prompt,
        instrumental,
        model: String(row["default_model"] ?? "v6-mini"),
      });
      if (sent.state === "uncertain") {
        trace.push({ provider, state: "uncertain" });
        const changed = await changeProject(project, {
          harness_meta: { ...project.harness_meta, musicTrace: trace },
        });
        return { ok: false as const, code: changed ? "pending_review" : "conflict" };
      }
      if (sent.state === "failed") {
        trace.push({ provider, state: "failed" });
        if (i === 0 && fallback) continue;
        break;
      }
      let result = await api.poll(sent.taskId);
      for (let n = 0; n < 60 && result.state === "pending"; n++) {
        await new Promise((r) => setTimeout(r, 5000));
        result = await api.poll(sent.taskId);
      }
      if (result.state === "completed") audioUrl = result.audioUrl;
      else if (result.state === "uncertain" || result.state === "pending") {
        trace.push({ provider, state: "uncertain" });
        const changed = await changeProject(project, {
          harness_meta: { ...project.harness_meta, musicTrace: trace },
        });
        return { ok: false as const, code: changed ? "pending_review" : "conflict" };
      } else {
        trace.push({ provider, state: "failed" });
        if (i === 0 && fallback) continue;
        break;
      }
      const bytes = await api.downloadAudio(audioUrl);
      if (!bytes) {
        trace.push({ provider, state: "download_failed" });
        const changed = await changeProject(project, {
          harness_meta: { ...project.harness_meta, musicTrace: trace },
        });
        return { ok: false as const, code: changed ? "pending_review" : "conflict" };
      }
      const path = `${userId}/editor/${projectId}/bgm-${crypto.randomUUID()}.mp3`;
      if (!(await r2Put(r2, path, bytes, "audio/mpeg"))) {
        trace.push({ provider, state: "store_failed" });
        break;
      }
      const changed = await changeProject(project, {
        bgm_path: path,
        bgm_mode: "ai",
        bgm_prompt: prompt,
        harness_meta: {
          ...project.harness_meta,
          instrumental,
          musicSettings: musicSettings(instrumental, options),
          musicTrace: [...trace, { provider, state: "completed" }],
        },
      });
      return changed ? { ok: true as const } : { ok: false as const, code: "conflict" };
    }
    if (!topKey) {
      trace.push({ provider, state: "disabled" });
      if (i === 0 && !fallback) break;
      continue;
    }
    let submitStatus: number | null = null;
    const api = createTopApi({
      apiKey: topKey,
      fetchImpl: async (input, init) => {
        const response = await fetch(input, init);
        if (init?.method === "POST") submitStatus = response.status;
        return response;
      },
    });
    const { mode, tags, negativeTags, lyrics, title } = options;
    const sent = await api.generateMusic({
      idempotencyKey: crypto.randomUUID(),
      prompt:
        mode === "custom"
          ? [
              tags || prompt,
              negativeTags ? `Avoid: ${negativeTags}` : "",
              !instrumental && lyrics ? lyrics : "",
            ]
              .filter(Boolean)
              .join("\n\n")
              .slice(0, 3000)
          : prompt,
      ...(mode === "custom" && title ? { title } : {}),
      instrumental,
    });
    if (
      (sent.kind === "uncertain" &&
        !(submitStatus !== null && isDefiniteAudioRejection(submitStatus))) ||
      (sent.kind !== "accepted" && submitStatus !== null && !isDefiniteAudioRejection(submitStatus))
    ) {
      trace.push({ provider, state: "uncertain" });
      const changed = await changeProject(project, {
        harness_meta: { ...project.harness_meta, musicTrace: trace },
      });
      return { ok: false as const, code: changed ? "pending_review" : "conflict" };
    }
    if (sent.kind !== "accepted") {
      trace.push({ provider, state: "failed" });
      if (i === 0 && fallback) continue;
      break;
    }
    let result = await api.getMusicJob(sent.value.jobId);
    for (let n = 0; n < 60 && result.state === "pending"; n++) {
      await new Promise((r) => setTimeout(r, 5000));
      result = await api.getMusicJob(sent.value.jobId);
    }
    if (
      result.state === "pending" ||
      result.state === "unknown" ||
      result.state === "unrecognized"
    ) {
      trace.push({ provider, state: "uncertain" });
      const changed = await changeProject(project, {
        harness_meta: { ...project.harness_meta, musicTrace: trace },
      });
      return { ok: false as const, code: changed ? "pending_review" : "conflict" };
    }
    if (result.state !== "completed") {
      trace.push({ provider, state: "failed" });
      if (i === 0 && fallback) continue;
      break;
    }
    const bytes = await fetchSafeAudio(result.audioUrl);
    if (!bytes) {
      trace.push({ provider, state: "download_failed" });
      const changed = await changeProject(project, {
        harness_meta: { ...project.harness_meta, musicTrace: trace },
      });
      return { ok: false as const, code: changed ? "pending_review" : "conflict" };
    }
    const path = `${userId}/editor/${projectId}/bgm-${crypto.randomUUID()}.mp3`;
    if (!(await r2Put(r2, path, bytes, "audio/mpeg"))) {
      trace.push({ provider, state: "store_failed" });
      break;
    }
    const changed = await changeProject(project, {
      bgm_path: path,
      bgm_mode: "ai",
      bgm_prompt: prompt,
      harness_meta: {
        ...project.harness_meta,
        instrumental,
        musicSettings: musicSettings(instrumental, options),
        musicTrace: [...trace, { provider, state: "completed" }],
      },
    });
    return changed ? { ok: true as const } : { ok: false as const, code: "conflict" };
  }
  const changed = await changeProject(project, {
    harness_meta: { ...project.harness_meta, musicTrace: trace, settingsVersion: version },
  });
  return { ok: false as const, code: changed ? "unavailable" : "conflict" };
}
