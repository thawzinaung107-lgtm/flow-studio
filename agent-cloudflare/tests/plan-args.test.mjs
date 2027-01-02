import assert from "node:assert/strict";
import test from "node:test";
import { briefDefaults, normalizeToolArgs } from "../src/plan-args.ts";

const brief = "A Burmese tea shop launch video";
const tool = (required, properties) => ({
  name: "extract_brief",
  cost: 0,
  requiresApproval: false,
  parameters: { type: "object", required, properties },
});
const string = { type: "string", description: "x" };
const number = { type: "number", description: "x" };

test("strips unknown keys invented by the model", () => {
  const out = normalizeToolArgs(
    tool(["text"], { text: string, scenes: number }),
    {
      text: "hello",
      brief: "ignored synonym",
      extra: 1,
    },
    brief,
  );
  assert.deepEqual(out, { text: "hello", scenes: 3 });
});

test("fills missing required keys from the brief", () => {
  const out = normalizeToolArgs(
    tool(["title", "scenes"], { title: string, scenes: number }),
    {},
    brief,
  );
  assert.deepEqual(out, { title: brief.slice(0, 80), scenes: 3 });
});

test("coerces stringified numbers and numeric strings", () => {
  const out = normalizeToolArgs(tool(["scenes"], { scenes: number }), { scenes: "4" }, brief);
  assert.deepEqual(out, { scenes: 4 });
  const text = normalizeToolArgs(tool(["text"], { text: string }), { text: 42 }, brief);
  assert.deepEqual(text, { text: "42" });
});

test("drops values of the wrong type instead of sending them to the container", () => {
  const out = normalizeToolArgs(tool(["scenes"], { scenes: number }), { scenes: { n: 3 } }, brief);
  assert.deepEqual(out, { scenes: 3 });
  assert.equal(
    normalizeToolArgs(tool(["scenes"], { scenes: number }), { scenes: "abc" }, brief).scenes,
    3,
  );
});

test("returns null when a required key cannot be satisfied", () => {
  const out = normalizeToolArgs(tool(["unknown_key"], { text: string }), { text: "hello" }, brief);
  assert.equal(out, null);
  assert.deepEqual(normalizeToolArgs(tool(["text"], { text: string }), { text: "x" }, ""), {
    text: "x",
  });
});

test("brief defaults are bounded and never empty", () => {
  const d = briefDefaults("");
  assert.equal(typeof d.text, "string");
  assert.ok(d.text.length > 0);
  assert.equal(d.scenes, 3);
});
