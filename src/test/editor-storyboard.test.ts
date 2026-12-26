import { describe, expect, it } from "vitest";
import { parseStoryboard, storyboardPrompt } from "@/lib/editor-storyboard";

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
    });
    expect(prompt).toContain("Professional Motion");
    expect(prompt).toContain("9:16");
    expect(prompt).toContain("[0.0-5.0s] မင်္ဂလာပါ");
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
