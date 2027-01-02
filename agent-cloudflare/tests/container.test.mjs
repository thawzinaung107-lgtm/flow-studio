import test from "node:test";
import assert from "node:assert/strict";
import {
  aiToolDefinitions,
  executeStep,
  getTool,
  TOOL_MANIFEST,
  validateArgs,
} from "../container/tools.mjs";
import { buildDeterministicPlan, normalizePlan, runLocal } from "../container/planner.mjs";

test("manifest is well formed and unique", () => {
  assert.equal(TOOL_MANIFEST.length, 6);
  assert.equal(new Set(TOOL_MANIFEST.map((tool) => tool.name)).size, TOOL_MANIFEST.length);
  for (const tool of TOOL_MANIFEST) {
    assert.equal(tool.parameters.type, "object");
    assert.ok(Array.isArray(tool.parameters.required));
    assert.ok(Number.isInteger(tool.cost) && tool.cost >= 0);
    assert.equal(typeof tool.requiresApproval, "boolean");
    for (const key of tool.parameters.required) {
      assert.ok(Object.hasOwn(tool.parameters.properties, key));
    }
  }
  assert.equal(aiToolDefinitions().length, TOOL_MANIFEST.length);
  assert.ok(!("cost" in aiToolDefinitions()[0]));
});

test("validateArgs rejects unknown tools, unknown keys, missing and bad values", () => {
  assert.deepEqual(validateArgs("nope", {}).error, "unknown_tool");
  assert.equal(validateArgs("extract_brief", ["x"]).error, "invalid_arguments");
  assert.equal(validateArgs("extract_brief", {}).error, "missing_argument");
  assert.equal(validateArgs("extract_brief", { text: "hi", extra: 1 }).error, "unknown_argument");
  assert.equal(validateArgs("extract_brief", { text: 42 }).error, "invalid_argument");
  assert.equal(validateArgs("extract_brief", { text: "x".repeat(4001) }).error, "invalid_argument");
  assert.equal(
    validateArgs("estimate_budget", { scenes: 0, creditsPerImage: 5 }).error,
    "invalid_argument",
  );
  assert.equal(
    validateArgs("estimate_budget", { scenes: 2, creditsPerImage: 5.5 }).error,
    "invalid_argument",
  );
  assert.equal(
    validateArgs("estimate_budget", { scenes: 2, creditsPerImage: 101 }).error,
    "invalid_argument",
  );
});

test("validateArgs trims strings and passes valid numbers", () => {
  const check = validateArgs("estimate_budget", {
    scenes: 3,
    imagesPerScene: 2,
    creditsPerImage: 5,
  });
  assert.equal(check.ok, true);
  assert.deepEqual(check.value, { scenes: 3, imagesPerScene: 2, creditsPerImage: 5 });
  assert.equal(validateArgs("draft_scene_prompt", { scene: "  a shot  " }).value.scene, "a shot");
});

test("executeStep is deterministic and reports cost", () => {
  const first = executeStep("extract_brief", {
    text: "A Burmese tea shop launch video",
    scenes: 2,
  });
  const second = executeStep("extract_brief", {
    text: "A Burmese tea shop launch video",
    scenes: 2,
  });
  assert.equal(first.ok, true);
  assert.deepEqual(first.result, second.result);
  assert.equal(first.cost, 0);
  assert.equal(first.result.sceneCount, 2);
  assert.equal(executeStep("plan_storyboard", { title: "T", scenes: 3 }).result.length, 3);
  assert.equal(
    executeStep("estimate_budget", { scenes: 3, creditsPerImage: 5 }).result.estimatedCredits,
    15,
  );
  assert.equal(getTool("generate_image").requiresApproval, true);
});

test("executeStep never throws on bad arguments", () => {
  for (const args of [null, undefined, "text", 3, { prompt: 1 }, { tool: "x" }]) {
    const outcome = executeStep("generate_image", args);
    assert.equal(outcome.ok, false);
    assert.equal(outcome.cost, 0);
  }
});

test("normalizePlan allowlists tools and caps step count", () => {
  const plan = normalizePlan({
    steps: [
      { tool: "extract_brief", args: { text: "hello" } },
      { tool: "rm_rf", args: {} },
      ...Array.from({ length: 20 }, () => ({
        tool: "render_summary",
        args: { title: "T", sceneCount: 1 },
      })),
    ],
  });
  assert.equal(plan.steps.length, 12);
  assert.equal(plan.skipped, 1);
  assert.ok(plan.steps.every((step) => getTool(step.tool)));
});

test("normalizePlan reports estimated credits without silently dropping paid steps", () => {
  const plan = normalizePlan({
    steps: [
      { tool: "extract_brief", args: { text: "hello" } },
      ...Array.from({ length: 5 }, () => ({ tool: "generate_image", args: { prompt: "x" } })),
    ],
  });
  assert.equal(plan.steps.length, 6);
  assert.equal(plan.estimatedCredits, 25);
});

test("deterministic plan stays within the allowlist", () => {
  const plan = buildDeterministicPlan("A short brief about a tea shop", { includePaid: true });
  assert.ok(plan.steps.length >= 4);
  assert.ok(plan.steps.every((step) => getTool(step.tool)));
  assert.ok(plan.steps.some((step) => step.requiresApproval));
});

test("runLocal enforces approval gates and budget caps", () => {
  const blocked = runLocal("A short brief about a tea shop");
  assert.equal(blocked.status, "awaiting_approval");
  assert.equal(blocked.events.at(-1).type, "approval_required");

  const approved = runLocal("A short brief about a tea shop", {
    autoApprove: true,
    maxCredits: 20,
  });
  assert.equal(approved.status, "completed");
  assert.equal(approved.spentCredits, 6); // plan_storyboard 1 + generate_image 5

  const capped = runLocal("A short brief about a tea shop", { autoApprove: true, maxCredits: 3 });
  assert.equal(capped.status, "budget_exceeded");
  assert.equal(capped.events.at(-1).type, "budget_exceeded");
});
