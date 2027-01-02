import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import {
  agentArtifactPath,
  agentCall,
  agentGatewayConfigured,
  agentSessionPath,
  AgentGatewayError,
  type AgentCall,
} from "./server/agent-gateway.server";
import { executeAgentImageTool } from "./server/agent-provider.server";

const runId = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const key = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const brief = z.string().trim().min(1).max(4000);

export type JsonValue =
  string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };
export type JsonRecord = { [key: string]: JsonValue };

export interface Relay {
  ok: boolean;
  status: number;
  data: JsonRecord | null;
}

/** Gateway JSON is untrusted input; keep only bounded, serializable values before it reaches the browser. */
function jsonRecord(value: unknown): JsonRecord | null {
  const convert = (v: unknown, depth: number): JsonValue => {
    if (v === null || typeof v === "string" || typeof v === "boolean") return v;
    if (typeof v === "number") return Number.isFinite(v) ? v : null;
    if (depth <= 0) return null;
    if (Array.isArray(v)) return v.slice(0, 200).map((item) => convert(item, depth - 1));
    if (typeof v === "object") {
      const out: JsonRecord = {};
      for (const [k, item] of Object.entries(v as Record<string, unknown>).slice(0, 200)) {
        if (item !== undefined) out[k] = convert(item, depth - 1);
      }
      return out;
    }
    return null;
  };
  const out = convert(value, 6);
  return out !== null && typeof out === "object" && !Array.isArray(out) ? out : null;
}

type CallInput = Omit<AgentCall, "path"> & { path: () => string };

/** Fixed error categories only: gateway responses and secrets never go to the browser unwrapped. */
async function relay(call: CallInput): Promise<Relay> {
  try {
    const result = await agentCall({ method: call.method, path: call.path(), body: call.body });
    return {
      ok: result.status >= 200 && result.status < 300,
      status: result.status,
      data: jsonRecord(result.body),
    };
  } catch (error) {
    return {
      ok: false,
      status: 502,
      data: { error: error instanceof AgentGatewayError ? error.code : "gateway_unavailable" },
    };
  }
}

function session(userId: string, subpath: string, query = ""): string {
  return agentSessionPath(userId, subpath, query);
}

export const agentStatusFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => ({ configured: agentGatewayConfigured() }));

export const agentToolsFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) =>
    relay({ method: "GET", path: () => session(context.userId, "/tools") }),
  );

export const agentRunsFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) =>
    relay({ method: "GET", path: () => session(context.userId, "/runs") }),
  );

export const agentRunFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z
      .object({
        brief,
        maxCredits: z.number().int().min(0).max(100).optional(),
        skill: key.optional(),
        autoApprove: z.boolean().optional(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) =>
    relay({
      method: "POST",
      path: () => session(context.userId, "/run"),
      body: data,
    }),
  );

export const agentRunStatusFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ runId }).parse(d))
  .handler(async ({ data, context }) =>
    relay({
      method: "GET",
      path: () => session(context.userId, `/status/${data.runId}`),
    }),
  );

export const agentTimelineFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z.object({ runId, after: z.number().int().min(0).max(1_000_000).optional() }).parse(d),
  )
  .handler(async ({ data, context }) =>
    relay({
      method: "GET",
      path: () => session(context.userId, `/timeline/${data.runId}`, `?after=${data.after ?? 0}`),
    }),
  );

export const agentResumeFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ runId, approve: z.boolean() }).parse(d))
  .handler(async ({ data, context }) =>
    relay({
      method: "POST",
      path: () => session(context.userId, `/resume/${data.runId}`),
      body: { approve: data.approve },
    }),
  );

export const agentMemoryFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) =>
    relay({ method: "GET", path: () => session(context.userId, "/memory") }),
  );

export const agentMemoryPutFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z
      .object({
        entries: z.record(key, z.string().max(2000)).refine((e) => Object.keys(e).length <= 20),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) =>
    relay({
      method: "PUT",
      path: () => session(context.userId, "/memory"),
      body: data,
    }),
  );

export const agentMemoryDeleteFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ key }).parse(d))
  .handler(async ({ data, context }) =>
    relay({
      method: "DELETE",
      path: () => session(context.userId, `/memory/${data.key}`),
    }),
  );

export const agentSkillsFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) =>
    relay({ method: "GET", path: () => session(context.userId, "/skills") }),
  );

export const agentSkillPutFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ name: key, tools: z.array(key).max(10) }).parse(d))
  .handler(async ({ data, context }) =>
    relay({
      method: "PUT",
      path: () => session(context.userId, `/skills/${data.name}`),
      body: { tools: data.tools },
    }),
  );

export const agentArtifactsFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ prefix: z.string().max(200).optional() }).parse(d))
  .handler(async ({ data, context }) =>
    relay({
      method: "GET",
      path: () => agentArtifactPath("list", data.prefix ?? ""),
    }),
  );

export const agentArtifactFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ artifactKey: z.string().max(300) }).parse(d))
  .handler(async ({ data, context }) =>
    relay({ method: "GET", path: () => agentArtifactPath("get", data.artifactKey) }),
  );

/**
 * Executes the agent's paid tool on the app server (create_jobs / service client) and reports the
 * outcome back to the Durable Object with a signed request. The browser never sees provider keys.
 */
export const agentExternalToolFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ runId, prompt: z.string().trim().min(1).max(400) }).parse(d))
  .handler(async ({ data, context }): Promise<Relay> => {
    const tool = await executeAgentImageTool({
      userId: context.userId,
      runId: data.runId,
      prompt: data.prompt,
    });
    const report = tool.ok
      ? {
          ok: true,
          result: {
            status: "queued",
            provider: "topapi",
            jobIds: tool.jobIds,
            credits: tool.total,
            balance: tool.balance,
            replayed: tool.replayed,
          },
        }
      : { ok: false, error: tool.code ?? "queue_unavailable" };
    const relayed = await relay({
      method: "POST",
      path: () => session(context.userId, `/report/${data.runId}`),
      body: report,
    });
    return {
      ok: relayed.ok && tool.ok,
      status: relayed.status,
      data: {
        ...(relayed.data ?? {}),
        tool: {
          ok: tool.ok,
          code: tool.code ?? null,
          credits: tool.total,
          replayed: tool.replayed,
        },
      },
    };
  });
