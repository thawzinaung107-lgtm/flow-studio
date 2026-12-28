import { describe, expect, it } from "vitest";
import {
  composeScenePromptWithAssets,
  parseStoryboard,
  storyboardPrompt,
} from "@/lib/editor-storyboard";
import { MAX_PROMPT_CHARS } from "@/lib/catalog";

it("preserves optional asset tags and composes only tagged assets and project styles", () => {
  const scene = parseStoryboard(
    JSON.stringify({ scenes: [{ narration: "Hello", assetIds: ["a", 3] }] }),
    5,
  )!.scenes[0]!;
  expect(scene.assetIds).toEqual(["a"]);
  const prompt = composeScenePromptWithAssets(scene, [
    { id: "a", kind: "character", name: "Ada", description: "A pilot" },
    { id: "b", kind: "prop", name: "Key", description: "Gold" },
    { id: "s", kind: "style", name: "Look", description: "Watercolor" },
  ]);
  expect(prompt).toContain("Character: Ada — A pilot");
  expect(prompt).toContain("Style: Look — Watercolor");
  expect(prompt).not.toContain("Key");
  expect(prompt).toContain("no letters, no numbers");
  expect(
    composeScenePromptWithAssets({ ...scene, visualPrompt: "x".repeat(5000) }, []).length,
  ).toBe(MAX_PROMPT_CHARS);
});

describe("parseStoryboard", () => {
  it("parses scenes and clamps times to the duration", () => {
    const board = parseStoryboard(
      JSON.stringify({
        title: "T",
        summary: "S",
        scenes: [
          {
            start: 0,
            end: 4,
            narration: "a",
            visualPrompt: "v",
            onScreenText: "x",
            motion: "zoom",
          },
          { start: 4, end: 99, narration: "b", visual_prompt: "w" },
        ],
      }),
      10,
    );
    expect(board?.scenes).toHaveLength(2);
    expect(board?.scenes[1]?.end).toBe(10);
    expect(board?.scenes[1]?.visualPrompt).toBe("w");
  });

  it("rejects unusable output", () => {
    expect(parseStoryboard("no json here", 10)).toBeNull();
    expect(parseStoryboard('{"scenes":[]}', 10)).toBeNull();
  });
});

describe("storyboardPrompt", () => {
  it("includes style, ratio and timed transcript", () => {
    const prompt = storyboardPrompt({
      styleLabel: "Professional Motion",
      aspectRatio: "9:16",
      durationSeconds: 12,
      segments: [{ start: 0, end: 5, text: "မင်္ဂလာပါ" }],
      scriptDraft: "၁၅၀,၀၀၀",
    });
    expect(prompt).toContain("Professional Motion");
    expect(prompt).toContain("9:16");
    expect(prompt).toContain("#0 [0.00-5.00s] မင်္ဂလာပါ");
    expect(prompt).toContain("၁၅၀,၀၀၀");
    expect(prompt).toContain("authoritative spelling reference");
    expect(prompt).toContain("never invent unvoiced lines");
    expect(prompt).toContain("no text, no letters, no numbers");
  });
});

it("aligns frame boundaries and covers the end of the recording", () => {
  const board = parseStoryboard(
    JSON.stringify({
      scenes: [
        { start: 0.4, end: 3, narration: "one" },
        { start: 4.5, end: 6, narration: "two" },
        { start: 13, end: 14, narration: "outside" },
      ],
    }),
    8,
  );
  expect(board?.scenes.map((s) => [s.start, s.end])).toEqual([
    [0, 4.5],
    [4.5, 8],
  ]);
});

describe("transcript alignment", () => {
  const segments = [
    { start: 0.3, end: 2.3, text: "one" },
    { start: 2.5, end: 5, text: "two" },
    { start: 5.76, end: 9, text: "three" },
  ];
  const raw = (ids: (number | undefined)[]) =>
    JSON.stringify({
      scenes: ids.map((startSegment, i) => ({
        startSegment,
        start: i * 4,
        narration: "corrected " + i,
      })),
    });

  it("uses actual speech cues even when the model estimates are off", () => {
    const input = raw([0, 2]);
    const scenes = parseStoryboard(input, 10, segments)?.scenes;
    expect(scenes?.map((s) => [s.start, s.end])).toEqual([
      [0, 5.76],
      [5.76, 10],
    ]);
    expect(scenes?.[1]?.narration).toBe("corrected 1");
    expect(parseStoryboard(input, 10)?.scenes[1]?.start).toBe(4);
  });

  it("rejects missing, duplicate, reversed and out-of-range references", () => {
    for (const ids of [[1], [0, undefined], [0, 0], [0, 2, 1], [0, 3], [0, 1.5]])
      expect(parseStoryboard(raw(ids), 10, segments)).toBeNull();
  });
});
