import { it, expect, vi } from "vitest";
import { catalog, editorVoices } from "@/lib/server/voice-catalog.server";
const mocks = vi.hoisted(() => ({ vault: vi.fn(), voices: vi.fn(), models: vi.fn() }));
vi.mock("@/lib/server/vault-rpc.server", () => ({ vaultRpc: mocks.vault }));
vi.mock("@/lib/server/vibi-tts.server", () => ({
  createVibiTts: () => ({ listVoices: mocks.voices, listModels: mocks.models }),
}));
it("projects only neutral voice metadata and partitions cached searches by Vault version", async () => {
  const config = {
    version: 1,
    vibi: { enabled: true, secret: "mock-credential", default_voice_id: "a" },
  };
  mocks.vault.mockResolvedValue(config);
  mocks.voices.mockResolvedValue([
    {
      voiceId: "a",
      name: "ElevenLabs · Aria",
      gender: "Female",
      accent: "American",
      description: "Vibi MiniMax CapCut",
      category: "provider-private",
      previewUrl: null,
    },
  ]);
  const safe = await editorVoices("Aria");
  expect(safe).toEqual({
    defaultVoiceId: "a",
    voices: [
      {
        id: "a",
        name: "Aria",
        gender: "Female",
        accent: "American",
        description: null,
        previewUrl: null,
      },
    ],
  });
  await editorVoices(" Aria ");
  expect(mocks.voices).toHaveBeenCalledTimes(1);
  await editorVoices("other");
  config.version++;
  await editorVoices("Aria");
  expect(mocks.voices).toHaveBeenCalledTimes(3);
  const draft = catalog({ apiKey: "unsaved-test", version: null }, "Aria");
  await draft.voices();
  await draft.voices();
  expect(mocks.voices).toHaveBeenCalledTimes(5);
  mocks.voices.mockRejectedValueOnce(new Error("private upstream error"));
  expect(await editorVoices("failed")).toEqual({ voices: [], defaultVoiceId: null });
  expect(await editorVoices("failed")).toEqual(safe);
  config.vibi.enabled = false;
  expect(await editorVoices("Aria")).toEqual({ voices: [], defaultVoiceId: null });
});
