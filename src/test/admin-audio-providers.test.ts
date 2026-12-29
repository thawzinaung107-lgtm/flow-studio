import { expect, it, vi } from "vitest";
import { audioProviderAction } from "@/lib/server/admin.server";

const rpc = vi.hoisted(() => vi.fn());
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: { rpc } }));

it.each([
  ["vibi", "eleven_v3"],
  ["mysandbox_suno", "v6-mini"],
] as const)("saves %s using only the seven declared RPC arguments", async (provider, model) => {
  rpc.mockReset().mockResolvedValue({ data: { ok: true }, error: null });
  await audioProviderAction("actor", {
    action: "save",
    provider,
    key: "  synthetic-test-key  ",
    enabled: true,
    voice: "example-voice",
    version: 3,
    musicPrimary: "topapi",
    fallback: false,
  });
  expect(rpc.mock.calls).toStrictEqual([
    [
      "save_audio_provider_secret",
      {
        _actor: "actor",
        _provider: provider,
        _secret: "synthetic-test-key",
        _enabled: true,
        _voice: "example-voice",
        _model: model,
        _version: 3,
      },
    ],
  ]);
});
