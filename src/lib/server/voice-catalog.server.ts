import { createVibiTts } from "./vibi-tts.server";
import { vaultRpc } from "./vault-rpc.server";

export async function voiceSettings() {
  const row = await vaultRpc("get_audio_provider_secret", {});
  const settings = row?.["vibi"] as Record<string, unknown> | undefined;
  const text = (field: string) =>
    typeof settings?.[field] === "string" ? settings[field].trim() : "";
  return {
    version: row?.["version"],
    apiKey: text("secret"),
    enabled: settings?.["enabled"] === true,
    defaultVoiceId: text("default_voice_id") || null,
    modelId: text("default_model_id") || "eleven_v3",
  };
}
// The Vault version changes on key rotation. No secrets in identifiers or cached results.
function cache<T>() {
  const entries = new Map<string, { expires: number; value: Promise<T> }>();
  return (key: string | null, refresh: boolean, fetch: () => Promise<T>) => {
    if (!key) return fetch();
    const previous = entries.get(key);
    if (!refresh && previous && previous.expires > Date.now()) return previous.value;
    if (entries.size >= 128) entries.delete(entries.keys().next().value!);
    const value = fetch().catch((error) => {
      if (entries.get(key)?.value === value) entries.delete(key);
      throw error;
    });
    entries.set(key, { expires: Date.now() + 300000, value });
    return value;
  };
}
type Api = ReturnType<typeof createVibiTts>;
const models = cache<Awaited<ReturnType<Api["listModels"]>>>();
const voices = cache<Awaited<ReturnType<Api["listVoices"]>>>();
export function catalog(
  settings: { apiKey: string; version: unknown },
  search = "",
  refresh = false,
) {
  const api = createVibiTts({ apiKey: settings.apiKey });
  const version = typeof settings.version === "number" ? String(settings.version) : null;
  const query = search.trim();
  return {
    models: () => models(version, refresh, () => api.listModels()),
    voices: () =>
      voices(version && `${version}:${query}`, refresh, () =>
        api.listVoices({ search: query, includeShared: true, pageSize: 100 }),
      ),
  };
}
const neutral = (value: string | null) =>
  value
    ?.replace(
      /(?:vibi|eleven[\s_-]*labs?|mini[\s_-]*max|cap[\s_-]*cut|mysandbox|suno|topapi)/gi,
      "",
    )
    .replace(/^[\s|·:—-]+|[\s|·:—-]+$/g, "")
    .trim() || null;
export async function editorVoices(search = "") {
  try {
    const settings = await voiceSettings();
    if (!settings.enabled || !settings.apiKey) return { voices: [], defaultVoiceId: null };
    const rows = await catalog(settings, search).voices();
    return {
      voices: rows.map((v) => ({
        id: v.voiceId,
        name: neutral(v.name) ?? "Voice",
        gender: neutral(v.gender),
        accent: neutral(v.accent),
        description: neutral(v.description),
        previewUrl: v.previewUrl,
      })),
      defaultVoiceId: settings.defaultVoiceId,
    };
  } catch {
    return { voices: [], defaultVoiceId: null };
  }
}
