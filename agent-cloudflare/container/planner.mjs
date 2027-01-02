import { executeStep, getTool, TOOL_MANIFEST } from "./tools.mjs";

export const MAX_PLAN_STEPS = 12;
export const DEFAULT_MAX_CREDITS = 20;

/** Deterministic fallback plan, also used by the container's local smoke runner. */
export function buildDeterministicPlan(
  brief,
  { maxCredits = DEFAULT_MAX_CREDITS, includePaid = false } = {},
) {
  const text = typeof brief === "string" ? brief.trim() : "Untitled brief";
  const scenes = Math.min(6, Math.max(1, Math.ceil(text.length / 240) || 1));
  const steps = [
    { tool: "extract_brief", args: { text: text.slice(0, 4000), scenes } },
    {
      tool: "plan_storyboard",
      args: { title: text.slice(0, 80) || "Untitled", scenes, tone: "cinematic" },
    },
    { tool: "estimate_budget", args: { scenes, imagesPerScene: 1, creditsPerImage: 5 } },
    {
      tool: "render_summary",
      args: { title: text.slice(0, 80) || "Untitled", sceneCount: scenes },
    },
  ];
  if (includePaid) {
    steps.splice(3, 0, {
      tool: "generate_image",
      args: { prompt: text.slice(0, 400), style: "cinematic" },
    });
  }
  return normalizePlan({ steps });
}

/** Allowlist + cap steps for both AI-generated and deterministic plans.
 *  Budget enforcement happens in the executor so overruns are visible in the timeline. */
export function normalizePlan(plan) {
  const raw = Array.isArray(plan?.steps) ? plan.steps : Array.isArray(plan) ? plan : [];
  const steps = [];
  let skipped = 0;
  for (const candidate of raw.slice(0, MAX_PLAN_STEPS * 2)) {
    if (steps.length >= MAX_PLAN_STEPS) break;
    const tool = getTool(candidate?.tool ?? candidate?.name);
    if (!tool) {
      skipped += 1;
      continue;
    }
    const args = candidate.args ?? candidate.arguments ?? {};
    steps.push({ tool: tool.name, args, cost: tool.cost, requiresApproval: tool.requiresApproval });
  }
  const estimatedCredits = steps.reduce((total, step) => total + step.cost, 0);
  return { steps, estimatedCredits, skipped };
}

/**
 * Local runner mirroring DO orchestration for container-only smoke tests.
 * No AI, no persistence, no network.
 */
export function runLocal(brief, { maxCredits = DEFAULT_MAX_CREDITS, autoApprove = false } = {}) {
  const { steps } = buildDeterministicPlan(brief, { maxCredits, includePaid: true });
  const events = [];
  let spent = 0;
  let status = "completed";
  const results = [];

  const record = (type, detail) => events.push({ seq: events.length + 1, type, ...detail });

  for (const step of steps) {
    const tool = getTool(step.tool);
    if (tool.requiresApproval && !autoApprove) {
      status = "awaiting_approval";
      record("approval_required", { tool: step.tool });
      break;
    }
    if (spent + tool.cost > maxCredits) {
      status = "budget_exceeded";
      record("budget_exceeded", { tool: step.tool, spent, maxCredits });
      break;
    }
    const outcome = executeStep(step.tool, step.args);
    spent += outcome.cost ?? 0;
    record("step", {
      tool: step.tool,
      status: outcome.ok ? "ok" : "error",
      cost: outcome.cost ?? 0,
    });
    results.push(outcome);
  }
  return {
    status,
    spentCredits: spent,
    estimatedCredits: steps.reduce((t, s) => t + s.cost, 0),
    events,
    results,
  };
}

export function toolNames() {
  return TOOL_MANIFEST.map((tool) => tool.name);
}
