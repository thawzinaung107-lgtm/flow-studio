import { describe, expect, it } from "vitest";
import { AUDIO_MIME_EXT, EDITOR_RATIO_IDS, EDITOR_STYLE_IDS, editorStyleLabel } from "@/lib/editor";
import { presignPut } from "@/lib/server/r2.server";

describe("editor constants", () => {
  it("offers the fourteen skill styles and four ratios", () => {
    expect(EDITOR_STYLE_IDS).toHaveLength(14);
    expect(EDITOR_STYLE_IDS).toContain("custom");
    expect(EDITOR_RATIO_IDS).toEqual(["16:9", "9:16", "1:1", "4:5"]);
    expect(editorStyleLabel("fast-social")).toContain("TikTok");
  });

  it("accepts only Astra audio formats", () => {
    expect(Object.values(AUDIO_MIME_EXT)).toEqual(
      expect.arrayContaining(["mp3", "wav", "m4a", "webm", "ogg"]),
    );
    expect(AUDIO_MIME_EXT["audio/flac"]).toBeUndefined();
  });
});

describe("presignPut", () => {
  it("signs a PUT for exactly one object key", () => {
    const url = new URL(
      presignPut(
        {
          accountId: "abc123",
          accessKeyId: "key",
          secretAccessKey: "secret",
          bucket: "flow-studio-media",
        },
        "user/editor/project/voice-over.mp3",
        900,
      ),
    );
    expect(url.hostname).toBe("abc123.r2.cloudflarestorage.com");
    expect(url.pathname).toBe("/flow-studio-media/user/editor/project/voice-over.mp3");
    expect(url.searchParams.get("X-Amz-Expires")).toBe("900");
    expect(url.searchParams.get("X-Amz-Signature")).toMatch(/^[0-9a-f]{64}$/);
  });
});
