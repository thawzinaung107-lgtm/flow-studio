import { describe, expect, it } from "vitest";
import { MAX_PROMPT_CHARS, promptLength } from "@/lib/catalog";
import { EMPTY_DRAFT, sanitizeDraft } from "@/lib/draft";
import {
  capabilityOf,
  castName,
  clampOutputs,
  composePrompt,
  directionSuffix,
  EMPTY_GUIDANCE,
  enhancePrompt,
  sanitizeGuidance,
  upsertPreset,
} from "@/lib/studio-options";
import { checkInputImage, imageCountOk, imagePlan, MAX_INPUT_BYTES } from "@/lib/video-inputs";

const top = { kind: "video", provider: "topapi" } as const;
const flow = { kind: "video", provider: "flow2api" } as const;
const image = { kind: "image", provider: "topapi" } as const;
const BURMESE = "မိုးရွာပြီးစ ရန်ကုန်မြို့လယ် ညလမ်းမ";

describe("what each model can be asked for", () => {
  it("gives TopAPI Omni Flash 16:9 or 9:16, a fixed 10 seconds, sound always on, a voice and all four image modes", () => {
    expect(capabilityOf(top)).toEqual({
      shape: { type: "native", ratios: ["16:9", "9:16"] },
      length: { type: "fixed", seconds: 10 },
      resolution: "provider",
      audio: "always_on",
      voice: true,
      imageModes: ["text", "startFrame", "startAndEnd", "reference"],
    });
  });
  it("gives Flow2API video nothing but text: shape, length, resolution and sound are the provider's", () => {
    expect(capabilityOf(flow)).toEqual({
      shape: { type: "hint" },
      length: { type: "provider" },
      resolution: "provider",
      audio: "provider",
      voice: false,
      imageModes: ["text"],
    });
  });
  it("never offers a resolution, a voice or image inputs for image models", () => {
    expect(capabilityOf(image)).toMatchObject({
      resolution: "none",
      audio: "none",
      voice: false,
      imageModes: ["text"],
    });
  });
});

describe("prompt direction", () => {
  const g = {
    ...EMPTY_GUIDANCE,
    camera: "slow push-in",
    angle: "low angle",
    light: "golden hour light",
    avoid: "text, watermarks.",
  };

  it("adds the picks after the original words, once, leaving Burmese text untouched", () => {
    const suffix = directionSuffix(g, "auto", "video", capabilityOf(top));
    expect(suffix).toBe(
      "Direction: slow push-in, low angle, golden hour light. Avoid: text, watermarks.",
    );
    const once = composePrompt(BURMESE, suffix);
    expect(once).toBe(`${BURMESE} ${suffix}`);
    expect(once.startsWith(BURMESE)).toBe(true);
    expect(composePrompt(once, suffix)).toBe(once);
  });
  it("adds nothing in Standard mode or when nothing is picked", () => {
    expect(directionSuffix(null, "auto", "video", capabilityOf(top))).toBe("");
    expect(directionSuffix(EMPTY_GUIDANCE, "auto", "image", capabilityOf(image))).toBe("");
    expect(composePrompt(`  ${BURMESE} `, "")).toBe(BURMESE);
  });
  it("asks for framing in words only where the shape can't be set, never for TopAPI or images", () => {
    expect(directionSuffix(null, "portrait", "video", capabilityOf(flow))).toBe(
      "Direction: tall vertical framing.",
    );
    expect(directionSuffix(null, "landscape", "video", capabilityOf(flow))).toBe(
      "Direction: wide landscape framing.",
    );
    expect(directionSuffix(null, "portrait", "video", capabilityOf(top))).toBe("");
    expect(directionSuffix(null, "portrait", "image", capabilityOf(image))).toBe("");
  });
  it("keeps camera movement and motion out of image prompts", () => {
    expect(
      directionSuffix({ ...g, motion: "slow motion" }, "auto", "image", capabilityOf(image)),
    ).toBe("Direction: low angle, golden hour light. Avoid: text, watermarks.");
  });
  it("drops picks that aren't on the list", () => {
    expect(sanitizeGuidance({ camera: "720p", angle: "low angle", avoid: "a\nb" })).toEqual({
      ...EMPTY_GUIDANCE,
      angle: "low angle",
      avoid: "a b",
    });
  });
  it("lets the length check see the direction too", () => {
    const base = "x".repeat(MAX_PROMPT_CHARS - 5);
    expect(
      promptLength(composePrompt(base, directionSuffix(g, "auto", "video", capabilityOf(top)))),
    ).toBeGreaterThan(MAX_PROMPT_CHARS);
  });
  it("enhances on the device: original first, direction once, one quality line", () => {
    const suffix = directionSuffix(g, "auto", "video", capabilityOf(top));
    const out = enhancePrompt(BURMESE, suffix, "video");
    expect(out).toBe(`${BURMESE} ${suffix} Natural motion, consistent subject, coherent lighting.`);
    expect(enhancePrompt(out, "", "video")).toBe(out);
    expect(enhancePrompt("  ", suffix, "video")).toBe("");
  });
});

describe("outputs, presets and the stored draft", () => {
  it("keeps the output count between 1 and 4", () => {
    expect([0, 1, 4, 5, 2.5, "3", undefined].map(clampOutputs)).toEqual([1, 1, 4, 4, 1, 1, 1]);
  });
  it("makes @cast names from letters, digits and underscores and replaces a preset saved under the same name", () => {
    expect(castName(" @Old Narrator! ")).toBe("old_narrator");
    expect(castName("@@@")).toBe("");
    expect(
      upsertPreset(
        [
          { name: "a", v: 1 },
          { name: "b", v: 1 },
        ],
        { name: "a", v: 2 },
      ),
    ).toEqual([
      { name: "a", v: 2 },
      { name: "b", v: 1 },
    ]);
  });
  it("brings an older or hand-edited draft back to values the app offers", () => {
    expect(sanitizeDraft({ text: BURMESE, kind: "video", batch: true })).toEqual({
      ...EMPTY_DRAFT,
      text: BURMESE,
      kind: "video",
      batch: true,
    });
    const odd = sanitizeDraft({
      videoRatio: "1:1",
      ratio: "21:9",
      voice: "nova",
      outputs: 9,
      imageMode: "morph",
      imageIds: ["https://evil.example.com/a.png", "11111111-1111-4111-8111-111111111111"],
      inputOwner: "u1",
      composition: "4k",
    });
    expect(odd).toMatchObject({
      videoRatio: "16:9",
      ratio: "16:9",
      voice: "",
      outputs: 4,
      imageMode: "text",
      imageIds: ["11111111-1111-4111-8111-111111111111"],
      inputOwner: "u1",
      composition: "auto",
    });
    expect(sanitizeDraft({ inputOwner: "u1" }).inputOwner).toBeNull();
  });
});

describe("image inputs", () => {
  const A = "11111111-1111-4111-8111-111111111111";
  const B = "22222222-2222-4222-8222-222222222222";
  it("takes exactly 0, 1, 2 and 1 to 5 images for text, start frame, start and end, and reference", () => {
    expect([0, 1].map((n) => imageCountOk("text", n))).toEqual([true, false]);
    expect([0, 1, 2].map((n) => imageCountOk("startFrame", n))).toEqual([false, true, false]);
    expect([1, 2, 3].map((n) => imageCountOk("startAndEnd", n))).toEqual([false, true, false]);
    expect([0, 1, 5, 6].map((n) => imageCountOk("reference", n))).toEqual([
      false,
      true,
      true,
      false,
    ]);
  });
  it("reads a stored job's images as private ids only", () => {
    expect(imagePlan({ video_image_mode: "text" })).toEqual({ mode: "text", ids: [] });
    expect(imagePlan({ video_image_mode: "startAndEnd", images: [B, A] })).toEqual({
      mode: "startAndEnd",
      ids: [B, A],
    });
    expect(
      imagePlan({ video_image_mode: "startFrame", images: ["https://example.com/a.png"] }),
    ).toBeNull();
    expect(
      imagePlan({ video_image_mode: "startFrame", images: ["data:image/png;base64,AAAA"] }),
    ).toBeNull();
    expect(imagePlan({ video_image_mode: "text", images: [] })).toBeNull();
    expect(imagePlan({})).toBeNull();
  });
  it("accepts JPEG, PNG and WebP by their first bytes and refuses anything else or anything over 8 MB", () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0]);
    const webp = new Uint8Array([
      ...new TextEncoder().encode("RIFF"),
      0,
      0,
      0,
      0,
      ...new TextEncoder().encode("WEBP"),
    ]);
    expect(checkInputImage(png)).toEqual({ ok: true, mime: "image/png" });
    expect(checkInputImage(jpeg)).toEqual({ ok: true, mime: "image/jpeg" });
    expect(checkInputImage(webp)).toEqual({ ok: true, mime: "image/webp" });
    expect(checkInputImage(new TextEncoder().encode("<svg onload=alert(1)>"))).toEqual({
      ok: false,
      code: "bad_type",
    });
    expect(checkInputImage(new TextEncoder().encode("GIF89a......"))).toEqual({
      ok: false,
      code: "bad_type",
    });
    expect(checkInputImage(new Uint8Array(0))).toEqual({ ok: false, code: "bad_type" });
    const big = new Uint8Array(MAX_INPUT_BYTES + 1);
    big.set(png);
    expect(checkInputImage(big)).toEqual({ ok: false, code: "too_large" });
  });
});

it("offers only supported FPI input modes and durations", () => {
  const fpi = (name: string) =>
    ({ kind: "video", provider: "flow2api", model_key: "video." + name }) as const;
  const flash = capabilityOf(fpi("omni-1.2-flash"));
  expect(flash.imageModes).toEqual(["text", "reference"]);
  expect(flash.referenceLimit).toBe(3);
  expect(flash.durations).toEqual([3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]);
  expect(capabilityOf(fpi("omni-1.2-flash-extend"))).toMatchObject({
    extend: true,
    imageModes: ["text"],
    durations: [3, 4, 5, 6, 7, 8, 9, 10],
  });
  expect(capabilityOf(fpi("veo-3.1-lite"), "startAndEnd").durations).toEqual([4, 6]);
  expect(capabilityOf(fpi("veo-3.1-lite"), "reference").durations).toEqual([8]);
});
