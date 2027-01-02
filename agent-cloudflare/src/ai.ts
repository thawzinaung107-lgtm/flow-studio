import type { Env } from "./env.ts";

const MODEL = "@cf/meta/llama-3.3-70b-instruct-fp8-fast" as const;

export interface AiToolDefinition {
  name: string;
  description: string;
  parameters: {
    type: string;
    required?: string[];
    properties: Record<string, { type: string; description: string }>;
  };
}

export interface PlannedCall {
  name: string;
  arguments: Record<string, unknown>;
}

export interface PlannerOutcome {
  calls: PlannedCall[];
  response?: string;
  source: "ai" | "fallback";
  error?: string;
}

interface PlanOptions {
  brief: string;
  memory: Record<string, string>;
  tools: AiToolDefinition[];
  feedback: string[];
  maxCredits: number;
}

/** Deterministic plan used when Workers AI is unavailable or returns no tool calls. */
export function fallbackCalls(brief: string): PlannedCall[] {
  const text = brief.trim().slice(0, 4000) || "Untitled brief";
  const scenes = Math.min(6, Math.max(1, Math.ceil(text.length / 240)));
  return [
    { name: "extract_brief", arguments: { text, scenes } },
    { name: "plan_storyboard", arguments: { title: text.slice(0, 80), scenes, tone: "cinematic" } },
    { name: "estimate_budget", arguments: { scenes, imagesPerScene: 1, creditsPerImage: 5 } },
    { name: "render_summary", arguments: { title: text.slice(0, 80), sceneCount: scenes } },
  ];
}

function systemPrompt(options: PlanOptions): string {
  const names = options.tools.map((tool) => tool.name).join(", ");
  return [
    "You are the planner for a creative-studio agent.",
    "Choose tool calls ONLY from the provided tools; never invent tool names or argument keys.",
    `Allowed tools: ${names}.`,
    `Credit budget: ${options.maxCredits}. Paid tools require approval; prefer free tools first.`,
    "Return tool calls to make progress, or a short final response when the brief is satisfied.",
    "Never execute code, never access files or the network, never ask for credentials.",
  ].join(" ");
}

function userPrompt(options: PlanOptions): string {
  return JSON.stringify({
    brief: options.brief.slice(0, 4000),
    memory: options.memory,
    previousToolResults: options.feedback.slice(-6),
  });
}

interface TextGenerationOutput {
  response?: string;
  tool_calls?: { name?: string; arguments?: object }[];
}

/** One function-calling inference. Any failure falls back to the deterministic plan. */
export async function planWithAi(env: Env, options: PlanOptions): Promise<PlannerOutcome> {
  const messages = [
    { role: "system", content: systemPrompt(options) },
    { role: "user", content: userPrompt(options) },
  ];
  try {
    const inputs = {
      messages,
      tools: options.tools,
      max_tokens: 512,
      temperature: 0.2,
    };
    const output = (await env.AGENT_AI.run(
      (env.AGENT_MODEL || MODEL) as typeof MODEL,
      inputs as never,
    )) as unknown as TextGenerationOutput;

    const calls = (output?.tool_calls ?? [])
      .filter(
        (call): call is { name: string; arguments?: object } => typeof call?.name === "string",
      )
      .map((call) => ({
        name: call.name,
        arguments: (call.arguments ?? {}) as Record<string, unknown>,
      }))
      .slice(0, 8);

    if (calls.length > 0) {
      return { calls, response: output.response, source: "ai" };
    }
    return { calls: fallbackCalls(options.brief), response: output.response, source: "fallback" };
  } catch (error) {
    return {
      calls: fallbackCalls(options.brief),
      source: "fallback",
      error: error instanceof Error ? error.message : String(error),
    };
  }
}
