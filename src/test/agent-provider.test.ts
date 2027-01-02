import { describe, expect, it, vi } from "vitest";
import {
  AGENT_IMAGE_ASPECT,
  AGENT_IMAGE_MODEL,
  agentBatchKey,
  executeAgentImageTool,
  sanitizeAgentPrompt,
} from "@/lib/server/agent-provider.server";

const RUN = "914fc3bd-3732-4119-ae88-7025e0ca47e2";
const USER = "user-1";

describe("agent paid tool inputs", () => {
  it("derives an idempotent batch key within create_jobs' 8..64 limit", () => {
    expect(agentBatchKey(RUN)).toBe(`agent-${RUN}`);
    expect(agentBatchKey(RUN)!.length).toBeLessThanOrEqual(64);
    expect(agentBatchKey("../escape")).toBeNull();
    expect(agentBatchKey("x".repeat(100))).toBeNull();
    expect(agentBatchKey("")).toBeNull();
  });

  it("bounds and trims the prompt", () => {
    expect(sanitizeAgentPrompt("  a tea shop  ")).toBe("a tea shop");
    expect(sanitizeAgentPrompt("x".repeat(500))?.length).toBe(400);
    expect(sanitizeAgentPrompt("   ")).toBeNull();
    expect(sanitizeAgentPrompt(42)).toBeNull();
  });
});

describe("executeAgentImageTool", () => {
  const input = { userId: USER, runId: RUN, prompt: "A Burmese tea shop" };

  it("queues exactly one allowlisted model through create_jobs' server path", async () => {
    const submit = vi.fn(async () => ({
      ok: true as const,
      replayed: false,
      jobIds: ["job-1"],
      total: 1,
      balance: 99,
    }));
    const result = await executeAgentImageTool(input, { submit });
    expect(submit).toHaveBeenCalledTimes(1);
    expect(submit).toHaveBeenCalledWith(USER, `agent-${RUN}`, [
      {
        modelKey: AGENT_IMAGE_MODEL,
        prompt: "A Burmese tea shop",
        aspectRatio: AGENT_IMAGE_ASPECT,
      },
    ]);
    expect(result).toEqual({
      ok: true,
      replayed: false,
      jobIds: ["job-1"],
      total: 1,
      balance: 99,
    });
  });

  it("preserves the database rejection code and spends nothing", async () => {
    const submit = vi.fn(async () => ({ ok: false as const, code: "insufficient_credits" }));
    const result = await executeAgentImageTool(input, { submit });
    expect(result).toMatchObject({ ok: false, code: "insufficient_credits", total: 0 });
  });

  it("never queues on invalid input", async () => {
    const submit = vi.fn();
    expect(await executeAgentImageTool({ ...input, runId: "../bad" }, { submit })).toMatchObject({
      ok: false,
      code: "bad_request",
    });
    expect(await executeAgentImageTool({ ...input, prompt: "" }, { submit })).toMatchObject({
      ok: false,
      code: "bad_request",
    });
    expect(submit).not.toHaveBeenCalled();
  });

  it("classifies a queue failure without leaking provider details", async () => {
    const submit = vi.fn(async () => {
      throw new Error("TOPAPI_API_KEY=secret");
    });
    const result = await executeAgentImageTool(input, { submit });
    expect(result).toMatchObject({ ok: false, code: "queue_unavailable" });
    expect(JSON.stringify(result)).not.toContain("secret");
  });
});
