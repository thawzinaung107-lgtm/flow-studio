import { expect, it } from "vitest";
import { MODELS } from "@/lib/premium-models";
import { finalPrompt, makePreset, restorePreset } from "@/lib/premium-composer";

it("normalizes and deduplicates direction and preserves Burmese text", () => {
  const dir = {
    lens: "50mm lens",
    camera: "zoom in",
    avoid: "  blur   and  text.  ",
    light: "not a choice",
  };
  const prompt = finalPrompt("မနက်ခင်း", dir, "video");
  expect(prompt).toBe("မနက်ခင်း Direction: zoom in, 50mm lens. Avoid: blur and text.");
  expect(finalPrompt(prompt, dir, "video")).toBe(prompt);
  expect(finalPrompt("  ", dir, "video")).toBe("");
  expect(finalPrompt("မနက်ခင်း", dir, "image")).toBe(
    "မနက်ခင်း Direction: 50mm lens. Avoid: blur and text.",
  );
});
it("rejects stored model and mode mismatches and never restores media or prompts", () => {
  const model = MODELS.find((m) => m.key === "seedance")!;
  const settings = { model, mode: "t2v", duration: 5, resolution: "720p", ratio: "9:16" };
  const p = makePreset("Vertical", settings, { grade: "warm tones" });
  const unsafe = { ...p, images: ["secret"], prompt: "untrusted", motionId: "stale" };
  expect(restorePreset(unsafe)).toEqual({ settings, direction: { grade: "warm tones" } });
  for (const change of [
    { mode: "i2v" },
    { modelKey: "seedance-pro" },
    { resolution: "4k" },
    { ratio: "auto" },
    { duration: 300 },
  ]) {
    expect(restorePreset({ ...p, ...change })).toBeNull();
  }
});
