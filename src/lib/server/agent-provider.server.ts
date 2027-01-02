import type { SubmitItem, SubmitResult } from "./jobs.server";

/** The agent's only paid tool. One allowlisted model, one queue path: create_jobs. */
export const AGENT_IMAGE_MODEL = "image.grok.medium";
export const AGENT_IMAGE_ASPECT = "1:1";
const MAX_PROMPT = 400;

export interface AgentToolResult {
  ok: boolean;
  code?: string;
  replayed: boolean;
  jobIds: string[];
  total: number;
  balance: number;
}

/** create_jobs replays by (user, batch_key), so a retried report never bills twice. */
export function agentBatchKey(runId: string): string | null {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(runId)) return null;
  const key = `agent-${runId}`;
  return key.length >= 8 && key.length <= 64 ? key : null;
}

export function sanitizeAgentPrompt(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const clean = value.trim().slice(0, MAX_PROMPT);
  return clean.length > 0 ? clean : null;
}

type Submit = (userId: string, batchKey: string, items: SubmitItem[]) => Promise<SubmitResult>;

export interface AgentToolDeps {
  submit: Submit;
}

const empty = (code: string): AgentToolResult => ({
  ok: false,
  code,
  replayed: false,
  jobIds: [],
  total: 0,
  balance: 0,
});

/**
 * Credits are decided and reserved only by create_jobs (service client, one transaction).
 * Returns a bounded, secret-free result suitable for the run timeline.
 */
export async function executeAgentImageTool(
  input: { userId: string; runId: string; prompt: unknown },
  deps: AgentToolDeps = {
    submit: (...args) => import("./jobs.server").then((m) => m.submitJobs(...args)),
  },
): Promise<AgentToolResult> {
  const batchKey = agentBatchKey(input.runId);
  const prompt = sanitizeAgentPrompt(input.prompt);
  if (!batchKey || !prompt) return empty("bad_request");

  let result: SubmitResult;
  try {
    result = await deps.submit(input.userId, batchKey, [
      { modelKey: AGENT_IMAGE_MODEL, prompt, aspectRatio: AGENT_IMAGE_ASPECT },
    ]);
  } catch {
    return empty("queue_unavailable");
  }
  if (!result.ok) return empty(result.code);
  return {
    ok: true,
    replayed: result.replayed,
    jobIds: result.jobIds.slice(0, 4),
    total: result.total,
    balance: result.balance,
  };
}
