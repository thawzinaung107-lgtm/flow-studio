import { DurableObject } from "cloudflare:workers";
import type { Env } from "./env.ts";
import type { AiToolDefinition, PlannedCall } from "./ai.ts";
import { planWithAi } from "./ai.ts";
import { containerJson, ensureContainer } from "./container-utils.ts";
import { normalizeToolArgs } from "./plan-args.ts";

const INACTIVITY_TIMEOUT_MS = 10 * 60 * 1000;
const MAX_STEPS_PER_ITERATION = 6;
const MAX_CALLS_FROM_AI = 8;
const MAX_MEMORY_ENTRIES = 50;
const MAX_VALUE_LENGTH = 2000;
const MAX_SKILL_STEPS = 12;
const KEY_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
// Paid tools execute on the app server (create_jobs), never inside the network-off container.
const EXTERNAL_TOOLS = new Set(["generate_image"]);

interface ToolMeta {
  name: string;
  description: string;
  cost: number;
  requiresApproval: boolean;
  parameters: AiToolDefinition["parameters"];
}

interface Manifest {
  version: string;
  tools: ToolMeta[];
  aiTools: AiToolDefinition[];
}

interface RunRow extends Record<string, SqlStorageValue> {
  id: string;
  session_id: string;
  status: string;
  brief: string;
  created_at: string;
  updated_at: string;
  max_credits: number;
  spent_credits: number;
  iterations: number;
  opts_json: string | null;
  pending_json: string | null;
  result_json: string | null;
}

interface EventRow extends Record<string, SqlStorageValue> {
  seq: number;
  ts: string;
  type: string;
  tool: string | null;
  status: string;
  detail: string | null;
  cost: number;
}

interface RunOptions {
  brief: string;
  maxCredits: number;
  autoApprove: boolean;
  skill: string | null;
}

interface Step {
  name: string;
  args: Record<string, unknown>;
  cost: number;
  requiresApproval: boolean;
}

interface StepOutcome {
  ok?: boolean;
  error?: string;
  cost?: number;
  result?: unknown;
  durationMs?: number;
}

function json(payload: unknown, status = 200): Response {
  return Response.json(payload, { status });
}

/** One DO per session: owns the container instance, run timeline, memory and skills. */
export class AgentContainer extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS runs (
          id TEXT PRIMARY KEY,
          session_id TEXT NOT NULL,
          status TEXT NOT NULL,
          brief TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          max_credits INTEGER NOT NULL,
          spent_credits INTEGER NOT NULL DEFAULT 0,
          iterations INTEGER NOT NULL DEFAULT 0,
          opts_json TEXT,
          pending_json TEXT,
          result_json TEXT
        );
        CREATE TABLE IF NOT EXISTS run_events (
          run_id TEXT NOT NULL,
          seq INTEGER NOT NULL,
          ts TEXT NOT NULL,
          type TEXT NOT NULL,
          tool TEXT,
          status TEXT NOT NULL,
          detail TEXT,
          cost INTEGER NOT NULL DEFAULT 0,
          PRIMARY KEY (run_id, seq)
        );
        CREATE TABLE IF NOT EXISTS memory (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS skills (
          name TEXT PRIMARY KEY,
          tool_names TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS manifest_cache (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          payload TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
      `);
    });
  }

  private get sql() {
    return this.ctx.storage.sql;
  }

  private get port(): number {
    return Number(this.env.AGENT_CONTAINER_PORT);
  }

  private get maxIterations(): number {
    const configured = Number(this.env.AGENT_MAX_ITERATIONS);
    return Number.isInteger(configured) ? Math.min(8, Math.max(1, configured)) : 4;
  }

  private get defaultMaxCredits(): number {
    const configured = Number(this.env.AGENT_MAX_CREDITS);
    return Number.isInteger(configured) ? Math.min(100, Math.max(0, configured)) : 20;
  }

  private now(): string {
    return new Date().toISOString();
  }

  private async body(request: Request): Promise<Record<string, unknown>> {
    const text = await request.text();
    if (text.length > 256 * 1024) throw new Error("payload_too_large");
    if (!text) return {};
    const parsed: unknown = JSON.parse(text);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("invalid_json");
    }
    return parsed as Record<string, unknown>;
  }

  private getRun(runId: string): RunRow | null {
    return this.sql.exec<RunRow>("SELECT * FROM runs WHERE id = ?", runId).toArray()[0] ?? null;
  }

  /** Rebuild bounded options from the stored run; never trust a caller-supplied copy. */
  private runOptions(run: RunRow): RunOptions {
    let stored: Partial<RunOptions> = {};
    try {
      stored = JSON.parse(run.opts_json ?? "{}") as Partial<RunOptions>;
    } catch {
      stored = {};
    }
    return {
      brief: typeof stored.brief === "string" ? stored.brief.slice(0, 4000) : run.brief,
      maxCredits: Number.isInteger(stored.maxCredits)
        ? Math.min(100, Math.max(0, Number(stored.maxCredits)))
        : run.max_credits,
      autoApprove: stored.autoApprove === true,
      skill:
        typeof stored.skill === "string" && KEY_PATTERN.test(stored.skill) ? stored.skill : null,
    };
  }

  private addEvent(
    runId: string,
    type: string,
    fields: { tool?: string; status?: string; detail?: unknown; cost?: number } = {},
  ): void {
    const next =
      this.sql
        .exec<{ seq: number }>(
          "SELECT COALESCE(MAX(seq), 0) + 1 AS seq FROM run_events WHERE run_id = ?",
          runId,
        )
        .toArray()[0]?.seq ?? 1;
    this.sql.exec(
      "INSERT INTO run_events (run_id, seq, ts, type, tool, status, detail, cost) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      runId,
      next,
      this.now(),
      type,
      fields.tool ?? null,
      fields.status ?? "ok",
      fields.detail === undefined ? null : JSON.stringify(fields.detail),
      fields.cost ?? 0,
    );
  }

  private patchRun(
    runId: string,
    patch: Partial<Record<keyof RunRow, string | number | null>>,
  ): void {
    const allowed = new Set([
      "status",
      "updated_at",
      "max_credits",
      "spent_credits",
      "iterations",
      "opts_json",
      "pending_json",
      "result_json",
    ]);
    for (const [key, value] of Object.entries(patch)) {
      if (!allowed.has(key)) continue;
      this.sql.exec(`UPDATE runs SET ${key} = ? WHERE id = ?`, value, runId);
    }
  }

  private memory(): Record<string, string> {
    const rows = this.sql
      .exec<{ key: string; value: string }>("SELECT key, value FROM memory")
      .toArray();
    return Object.fromEntries(rows.map((row) => [row.key, row.value]));
  }

  /** Keep the planner prompt bounded regardless of how much memory is stored. */
  private compactMemory(): Record<string, string> {
    return Object.fromEntries(
      Object.entries(this.memory())
        .slice(0, 10)
        .map(([key, value]) => [key, value.slice(0, 200)]),
    );
  }

  private remember(key: string, value: string): void {
    this.sql.exec(
      "INSERT INTO memory (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
      key,
      value,
      this.now(),
    );
  }

  private skill(name: string): string[] | null {
    const row = this.sql
      .exec<{ tool_names: string }>("SELECT tool_names FROM skills WHERE name = ?", name)
      .toArray()[0];
    if (!row) return null;
    try {
      const parsed: unknown = JSON.parse(row.tool_names);
      return Array.isArray(parsed)
        ? parsed.filter((item): item is string => typeof item === "string")
        : null;
    } catch {
      return null;
    }
  }

  /** Container is the source of truth for the tool registry; SQLite caches the last good manifest. */
  private async manifest(sessionId?: string): Promise<Manifest | null> {
    try {
      await ensureContainer(this.ctx.container!, {
        port: this.port,
        inactivityTimeout: INACTIVITY_TIMEOUT_MS,
      });
      const fresh = await containerJson<Manifest>(
        this.ctx.container!,
        this.port,
        "/tools",
        undefined,
        sessionId,
      );
      if (Array.isArray(fresh?.tools)) {
        this.sql.exec(
          "INSERT INTO manifest_cache (id, payload, updated_at) VALUES (1, ?, ?) ON CONFLICT(id) DO UPDATE SET payload = excluded.payload, updated_at = excluded.updated_at",
          JSON.stringify(fresh),
          this.now(),
        );
        return fresh;
      }
    } catch {
      // Container cold start can fail locally; fall back to the cached manifest.
    }
    const row = this.sql
      .exec<{ payload: string }>("SELECT payload FROM manifest_cache WHERE id = 1")
      .toArray()[0];
    return row ? (JSON.parse(row.payload) as Manifest) : null;
  }

  private async callStep(step: Step, sessionId: string): Promise<StepOutcome> {
    return containerJson<StepOutcome>(
      this.ctx.container!,
      this.port,
      "/step",
      { tool: step.name, args: step.args },
      sessionId,
    );
  }

  /** Strip any argument key not declared by the tool's schema before it reaches the container. */
  private sanitizeArgs(tool: ToolMeta, input: Record<string, unknown>): Record<string, unknown> {
    const declared = new Set(Object.keys(tool.parameters?.properties ?? {}));
    return Object.fromEntries(Object.entries(input).filter(([key]) => declared.has(key)));
  }

  /** Fill a saved skill's tool sequence with brief-derived defaults, per schema. */
  private skillArgs(tool: ToolMeta, brief: string): Record<string, unknown> {
    const values: Record<string, unknown> = {
      text: brief.slice(0, 4000),
      title: brief.slice(0, 80),
      scenes: 3,
      sceneCount: 3,
      scene: brief.slice(0, 400),
      creditsPerImage: 5,
      imagesPerScene: 1,
      prompt: brief.slice(0, 400),
      style: "cinematic",
      tone: "cinematic",
      highlights: "",
    };
    return Object.fromEntries(
      Object.keys(tool.parameters?.properties ?? {})
        .map((key) => [key, values[key]])
        .filter(([, value]) => value !== undefined),
    );
  }

  private validateCalls(calls: PlannedCall[], manifest: Manifest, brief: string): Step[] {
    const byName = new Map(manifest.tools.map((tool) => [tool.name, tool]));
    return calls
      .slice(0, MAX_CALLS_FROM_AI)
      .flatMap((call) => {
        const tool = byName.get(call?.name);
        if (!tool) return [];
        const raw =
          call.arguments && typeof call.arguments === "object" && !Array.isArray(call.arguments)
            ? call.arguments
            : {};
        const args = normalizeToolArgs(tool, this.sanitizeArgs(tool, raw), brief);
        if (!args) return [];
        return [
          {
            name: tool.name,
            args,
            cost: tool.cost,
            requiresApproval: tool.requiresApproval,
          },
        ];
      })
      .slice(0, MAX_STEPS_PER_ITERATION);
  }

  private async persistArtifact(runId: string): Promise<void> {
    const run = this.getRun(runId);
    if (!run) return;
    const events = this.sql
      .exec<EventRow>("SELECT * FROM run_events WHERE run_id = ? ORDER BY seq", runId)
      .toArray();
    const body = JSON.stringify({ run, timeline: events, memory: this.memory() });
    const key = `${this.env.AGENT_R2_PREFIX}runs/${run.session_id}/${runId}.json`;
    try {
      await this.env.AGENT_MEDIA.put(key, body, {
        httpMetadata: { contentType: "application/json" },
      });
      this.addEvent(runId, "artifact_written", { detail: { key } });
    } catch (error) {
      this.addEvent(runId, "artifact_failed", {
        status: "error",
        detail: { error: error instanceof Error ? error.message : String(error) },
      });
    }
  }

  private async finish(runId: string, status: string, result: unknown): Promise<void> {
    this.patchRun(runId, {
      status,
      updated_at: this.now(),
      pending_json: null,
      result_json: JSON.stringify(result),
    });
    this.addEvent(runId, status === "completed" ? "run_completed" : "run_finished", {
      status,
      detail: result,
    });
    await this.persistArtifact(runId);
    this.remember("last_run", JSON.stringify({ runId, status, at: this.now() }));
  }

  private async executeStep(
    runId: string,
    step: Step,
    sessionId: string,
  ): Promise<{ ok: boolean; cost: number; result: unknown }> {
    try {
      const outcome = await this.callStep(step, sessionId);
      const cost = outcome.cost ?? step.cost;
      this.addEvent(runId, "step", {
        tool: step.name,
        status: outcome.ok ? "ok" : "error",
        detail: outcome.ok ? outcome.result : { error: outcome.error ?? "tool_failed" },
        cost,
      });
      return {
        ok: outcome.ok === true,
        cost,
        result: outcome.ok ? outcome.result : { error: outcome.error },
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.addEvent(runId, "step", {
        tool: step.name,
        status: "error",
        detail: { error: message },
      });
      return { ok: false, cost: 0, result: { error: message } };
    }
  }

  /** Park the run until the app server reports the real provider result. */
  private async requestExternal(runId: string, step: Step, options: RunOptions): Promise<void> {
    this.patchRun(runId, {
      status: "awaiting_external",
      updated_at: this.now(),
      pending_json: JSON.stringify(step),
      opts_json: JSON.stringify(options),
    });
    this.addEvent(runId, "external_required", {
      tool: step.name,
      detail: { cost: step.cost, args: step.args },
    });
    await this.persistArtifact(runId);
  }

  /** Planner/executor loop. Every decision and step is persisted before moving on. */
  private async executeRun(
    runId: string,
    options: RunOptions,
    resume?: Step,
    seedFeedback: string[] = [],
  ): Promise<void> {
    const run = this.getRun(runId);
    if (
      !run ||
      (run.status !== "running" &&
        run.status !== "awaiting_approval" &&
        run.status !== "awaiting_external")
    )
      return;

    const manifest = await this.manifest(run.session_id);
    if (!manifest || manifest.tools.length === 0 || !Array.isArray(manifest.aiTools)) {
      await this.finish(runId, "failed", { error: "manifest_unavailable" });
      return;
    }

    this.patchRun(runId, { status: "running", updated_at: this.now(), pending_json: null });
    let spent = run.spent_credits;
    let iteration = run.iterations;
    const feedback: string[] = seedFeedback.slice(0, 20);

    if (resume) {
      this.addEvent(runId, "approval_granted", { tool: resume.name });
      if (EXTERNAL_TOOLS.has(resume.name)) {
        await this.requestExternal(runId, resume, options);
        return;
      }
      const outcome = await this.executeStep(runId, resume, run.session_id);
      spent += outcome.cost;
      this.patchRun(runId, { spent_credits: spent, updated_at: this.now() });
      feedback.push(`${resume.name}: ${JSON.stringify(outcome.result).slice(0, 400)}`);
    }

    const skillSteps = options.skill ? this.skill(options.skill) : null;

    while (iteration < this.maxIterations) {
      iteration += 1;
      this.patchRun(runId, { iterations: iteration, updated_at: this.now() });

      let calls: PlannedCall[];
      if (skillSteps && iteration === 1 && !resume) {
        const byName = new Map(manifest.tools.map((tool) => [tool.name, tool]));
        calls = skillSteps.flatMap((name) => {
          const tool = byName.get(name);
          return tool ? [{ name, arguments: this.skillArgs(tool, options.brief) }] : [];
        });
        this.addEvent(runId, "plan", {
          status: "skill",
          detail: { skill: options.skill, calls: calls.length },
        });
      } else {
        const outcome = await planWithAi(this.env, {
          brief: options.brief,
          memory: this.compactMemory(),
          tools: manifest.aiTools,
          feedback,
          maxCredits: options.maxCredits,
        });
        calls = outcome.calls;
        this.addEvent(runId, "plan", {
          status: outcome.source,
          detail: { source: outcome.source, calls: calls.length, error: outcome.error },
        });
      }

      const steps = this.validateCalls(calls, manifest, options.brief);
      if (steps.length === 0) {
        this.addEvent(runId, "plan_empty");
        break;
      }

      for (const step of steps) {
        if (step.requiresApproval && !options.autoApprove) {
          this.patchRun(runId, {
            status: "awaiting_approval",
            updated_at: this.now(),
            pending_json: JSON.stringify(step),
            opts_json: JSON.stringify(options),
          });
          this.addEvent(runId, "approval_required", {
            tool: step.name,
            detail: { cost: step.cost },
          });
          await this.persistArtifact(runId);
          return;
        }
        if (spent + step.cost > options.maxCredits) {
          this.addEvent(runId, "budget_exceeded", {
            tool: step.name,
            status: "error",
            detail: { spent, maxCredits: options.maxCredits, cost: step.cost },
          });
          await this.finish(runId, "budget_exceeded", { spentCredits: spent, feedback });
          return;
        }
        if (EXTERNAL_TOOLS.has(step.name)) {
          await this.requestExternal(runId, step, options);
          return;
        }
        const outcome = await this.executeStep(runId, step, run.session_id);
        spent += outcome.cost;
        this.patchRun(runId, { spent_credits: spent, updated_at: this.now() });
        feedback.push(`${step.name}: ${JSON.stringify(outcome.result).slice(0, 400)}`);
      }
      this.addEvent(runId, "iteration_complete", { detail: { iteration, spentCredits: spent } });
    }

    await this.finish(runId, "completed", { spentCredits: spent, iterations: iteration, feedback });
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method;
    const sessionId = request.headers.get("x-agent-session") || "session";

    if (method === "GET" && path === "/health") {
      return json({ status: "ok", service: "flow-studio-agent-session", session: sessionId });
    }

    if (method === "GET" && path === "/memory") {
      return json({ entries: this.memory() });
    }
    if (method === "PUT" && path === "/memory") {
      let body;
      try {
        body = await this.body(request);
      } catch (error) {
        const message = error instanceof Error ? error.message : "invalid_json";
        return json({ error: message }, message === "payload_too_large" ? 413 : 400);
      }
      const entries =
        body.entries && typeof body.entries === "object"
          ? (body.entries as Record<string, unknown>)
          : { [String(body.key ?? "")]: body.value };
      for (const [key, value] of Object.entries(entries)) {
        if (
          !KEY_PATTERN.test(key) ||
          typeof value !== "string" ||
          value.length > MAX_VALUE_LENGTH
        ) {
          return json({ error: "invalid_memory_entry", detail: key }, 400);
        }
      }
      const keys = new Set([...Object.keys(this.memory()), ...Object.keys(entries)]);
      if (keys.size > MAX_MEMORY_ENTRIES) {
        return json({ error: "memory_limit" }, 400);
      }
      for (const [key, value] of Object.entries(entries)) this.remember(key, value as string);
      return json({ entries: this.memory() });
    }
    if (method === "DELETE" && path.startsWith("/memory/")) {
      const key = decodeURIComponent(path.slice("/memory/".length));
      if (!KEY_PATTERN.test(key)) return json({ error: "invalid_key" }, 400);
      this.sql.exec("DELETE FROM memory WHERE key = ?", key);
      return json({ entries: this.memory() });
    }

    if (method === "GET" && path === "/skills") {
      const rows = this.sql
        .exec<{ name: string; tool_names: string; updated_at: string }>(
          "SELECT * FROM skills ORDER BY name",
        )
        .toArray();
      return json({ skills: rows.map((row) => ({ ...row, tools: JSON.parse(row.tool_names) })) });
    }
    if (method === "PUT" && path.startsWith("/skills/")) {
      const name = decodeURIComponent(path.slice("/skills/".length));
      let body;
      try {
        body = await this.body(request);
      } catch {
        return json({ error: "invalid_json" }, 400);
      }
      if (
        !KEY_PATTERN.test(name) ||
        !Array.isArray(body.tools) ||
        body.tools.length > MAX_SKILL_STEPS
      ) {
        return json({ error: "invalid_skill" }, 400);
      }
      if (!body.tools.every((tool) => typeof tool === "string" && KEY_PATTERN.test(tool))) {
        return json({ error: "invalid_skill_tool" }, 400);
      }
      this.sql.exec(
        "INSERT INTO skills (name, tool_names, updated_at) VALUES (?, ?, ?) ON CONFLICT(name) DO UPDATE SET tool_names = excluded.tool_names, updated_at = excluded.updated_at",
        name,
        JSON.stringify(body.tools),
        this.now(),
      );
      return json({ name, tools: body.tools });
    }
    if (method === "DELETE" && path.startsWith("/skills/")) {
      const name = decodeURIComponent(path.slice("/skills/".length));
      this.sql.exec("DELETE FROM skills WHERE name = ?", name);
      return json({ skills: this.sql.exec("SELECT name FROM skills").toArray() });
    }

    if (method === "GET" && path === "/tools") {
      const manifest = await this.manifest(sessionId);
      return manifest ? json(manifest) : json({ error: "manifest_unavailable" }, 503);
    }

    if (method === "GET" && path === "/runs") {
      const limit = Math.min(50, Math.max(1, Number(url.searchParams.get("limit")) || 20));
      return json({
        runs: this.sql
          .exec<RunRow>("SELECT * FROM runs ORDER BY created_at DESC LIMIT ?", limit)
          .toArray(),
      });
    }

    if (method === "POST" && path === "/run") {
      let body;
      try {
        body = await this.body(request);
      } catch (error) {
        return json({ error: error instanceof Error ? error.message : "invalid_json" }, 400);
      }
      const brief = typeof body.brief === "string" ? body.brief.trim().slice(0, 4000) : "";
      if (!brief) return json({ error: "brief_required" }, 400);
      const requested = Number.isInteger(body.maxCredits)
        ? Number(body.maxCredits)
        : this.defaultMaxCredits;
      const options: RunOptions = {
        brief,
        maxCredits: Math.min(100, Math.max(0, requested)),
        autoApprove: body.autoApprove === true,
        skill: typeof body.skill === "string" && KEY_PATTERN.test(body.skill) ? body.skill : null,
      };
      const runId = crypto.randomUUID();
      const now = this.now();
      this.sql.exec(
        "INSERT INTO runs (id, session_id, status, brief, created_at, updated_at, max_credits, spent_credits, iterations, opts_json) VALUES (?, ?, 'running', ?, ?, ?, ?, 0, 0, ?)",
        runId,
        sessionId,
        brief,
        now,
        now,
        options.maxCredits,
        JSON.stringify(options),
      );
      this.addEvent(runId, "run_started", {
        detail: { maxCredits: options.maxCredits, skill: options.skill },
      });
      this.ctx.waitUntil(
        this.executeRun(runId, options).catch(async (error) => {
          await this.finish(runId, "failed", {
            error: error instanceof Error ? error.message : String(error),
          });
        }),
      );
      return json({ runId, sessionId, status: "running", maxCredits: options.maxCredits }, 202);
    }

    if (method === "GET" && path.startsWith("/status/")) {
      const run = this.getRun(decodeURIComponent(path.slice("/status/".length)));
      return run ? json(run) : json({ error: "run_not_found" }, 404);
    }
    if (method === "GET" && path.startsWith("/timeline/")) {
      const runId = decodeURIComponent(path.slice("/timeline/".length));
      if (!this.getRun(runId)) return json({ error: "run_not_found" }, 404);
      const after = Math.max(0, Number(url.searchParams.get("after")) || 0);
      const limit = Math.min(200, Math.max(1, Number(url.searchParams.get("limit")) || 100));
      const events = this.sql
        .exec<EventRow>(
          "SELECT * FROM run_events WHERE run_id = ? AND seq > ? ORDER BY seq LIMIT ?",
          runId,
          after,
          limit,
        )
        .toArray()
        .map((event) => ({ ...event, detail: event.detail ? JSON.parse(event.detail) : null }));
      return json({ runId, events });
    }
    if (method === "POST" && path.startsWith("/resume/")) {
      const runId = decodeURIComponent(path.slice("/resume/".length));
      const run = this.getRun(runId);
      if (!run) return json({ error: "run_not_found" }, 404);
      if (run.status !== "awaiting_approval")
        return json({ error: "not_awaiting_approval", status: run.status }, 409);
      let body;
      try {
        body = await this.body(request);
      } catch {
        return json({ error: "invalid_json" }, 400);
      }
      if (body.approve !== true) {
        await this.finish(runId, "cancelled", { reason: "approval_denied" });
        return json({ runId, status: "cancelled" });
      }
      const options = this.runOptions(run);
      const pending = JSON.parse(run.pending_json ?? "null") as Step | null;
      if (!pending || typeof pending.name !== "string")
        return json({ error: "pending_step_missing" }, 409);
      this.addEvent(runId, "resumed", { tool: pending.name });
      this.patchRun(runId, { status: "running", updated_at: this.now() });
      this.ctx.waitUntil(
        this.executeRun(runId, options, pending).catch(async (error) => {
          await this.finish(runId, "failed", {
            error: error instanceof Error ? error.message : String(error),
          });
        }),
      );
      return json({ runId, status: "running" }, 202);
    }

    if (method === "POST" && path.startsWith("/report/")) {
      const runId = decodeURIComponent(path.slice("/report/".length));
      const run = this.getRun(runId);
      if (!run) return json({ error: "run_not_found" }, 404);
      if (run.status !== "awaiting_external")
        return json({ error: "not_awaiting_external", status: run.status }, 409);
      let body;
      try {
        body = await this.body(request);
      } catch {
        return json({ error: "invalid_json" }, 400);
      }
      let pending: Step | null = null;
      try {
        pending = JSON.parse(run.pending_json ?? "null") as Step | null;
      } catch {
        pending = null;
      }
      if (!pending || typeof pending.name !== "string" || !EXTERNAL_TOOLS.has(pending.name))
        return json({ error: "pending_step_missing" }, 409);

      const ok = body.ok === true;
      const detail = ok
        ? (body.result ?? null)
        : { error: typeof body.error === "string" ? body.error.slice(0, 200) : "tool_failed" };
      const bounded = JSON.stringify(detail).slice(0, 600);
      let storedDetail: unknown;
      try {
        storedDetail = JSON.parse(bounded);
      } catch {
        storedDetail = { truncated: bounded.slice(0, 400) };
      }
      const cost = ok ? pending.cost : 0;
      this.addEvent(runId, "step", {
        tool: pending.name,
        status: ok ? "ok" : "error",
        detail: storedDetail,
        cost,
      });
      this.addEvent(runId, "external_reported", {
        tool: pending.name,
        status: ok ? "ok" : "error",
      });
      const spent = run.spent_credits + cost;
      const options = this.runOptions(run);
      this.patchRun(runId, {
        status: "running",
        updated_at: this.now(),
        pending_json: null,
        spent_credits: spent,
      });
      this.ctx.waitUntil(
        this.executeRun(runId, options, undefined, [
          `${pending.name}: ${bounded.slice(0, 400)}`,
        ]).catch(async (error) => {
          await this.finish(runId, "failed", {
            error: error instanceof Error ? error.message : String(error),
          });
        }),
      );
      return json({ runId, status: "running", spentCredits: spent }, 202);
    }

    return json({ error: "not_found" }, 404);
  }
}
