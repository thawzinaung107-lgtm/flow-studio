import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { aiToolDefinitions, executeStep, TOOL_MANIFEST, TOOL_VERSION } from "./tools.mjs";
import { DEFAULT_MAX_CREDITS, runLocal } from "./planner.mjs";

const PORT = Number(process.env.PORT ?? 8080);
const MAX_BODY_BYTES = 1024 * 1024;

// Stateless executor: the Durable Object owns runs, memory and the timeline.
/** @type {Map<string, object>} */
const localRuns = new Map();

function sendJson(res, status, payload) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(payload));
}

async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new Error("payload_too_large");
    chunks.push(chunk);
  }
  if (chunks.length === 0) return {};
  const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("invalid_json");
  }
  return parsed;
}

function sessionIdOf(req) {
  const value = req.headers["x-agent-session"];
  return typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value) ? value : null;
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", `http://localhost:${PORT}`);

  if (req.method === "GET" && url.pathname === "/health") {
    sendJson(res, 200, {
      status: "ok",
      service: "flow-studio-agent-runtime",
      version: TOOL_VERSION,
      tools: TOOL_MANIFEST.length,
    });
    return;
  }

  if (req.method === "GET" && url.pathname === "/tools") {
    sendJson(res, 200, {
      version: TOOL_VERSION,
      tools: TOOL_MANIFEST,
      aiTools: aiToolDefinitions(),
    });
    return;
  }

  if (req.method === "POST" && url.pathname === "/step") {
    if (!sessionIdOf(req)) {
      sendJson(res, 400, { error: "invalid_session" });
      return;
    }
    let payload;
    try {
      payload = await readJson(req);
    } catch (error) {
      const message = error instanceof Error ? error.message : "invalid_json";
      sendJson(res, message === "payload_too_large" ? 413 : 400, { error: message });
      return;
    }
    const outcome = executeStep(payload.tool, payload.args ?? {});
    sendJson(res, outcome.ok ? 200 : 400, outcome);
    return;
  }

  // Phase 1 compatibility + container-only smoke runner (deterministic, no AI).
  if (req.method === "POST" && url.pathname === "/run") {
    if (!sessionIdOf(req)) {
      sendJson(res, 400, { error: "invalid_session" });
      return;
    }
    let payload;
    try {
      payload = await readJson(req);
    } catch (error) {
      const message = error instanceof Error ? error.message : "invalid_json";
      sendJson(res, message === "payload_too_large" ? 413 : 400, { error: message });
      return;
    }
    if (typeof payload.brief !== "string" || payload.brief.trim().length === 0) {
      sendJson(res, 400, { error: "brief_required" });
      return;
    }
    const maxCredits = Number.isInteger(payload.maxCredits)
      ? Math.min(100, Math.max(0, payload.maxCredits))
      : DEFAULT_MAX_CREDITS;
    const runId = randomUUID();
    const outcome = runLocal(payload.brief, {
      maxCredits,
      autoApprove: payload.autoApprove === true,
    });
    localRuns.set(runId, {
      runId,
      sessionId: sessionIdOf(req),
      status: outcome.status,
      spentCredits: outcome.spentCredits,
      createdAt: new Date().toISOString(),
      events: outcome.events,
      results: outcome.results,
    });
    sendJson(res, 202, {
      runId,
      sessionId: sessionIdOf(req),
      status: outcome.status,
      spentCredits: outcome.spentCredits,
      version: TOOL_VERSION,
    });
    return;
  }

  if (req.method === "GET" && url.pathname.startsWith("/status/")) {
    const run = localRuns.get(url.pathname.slice("/status/".length));
    if (!run) {
      sendJson(res, 404, { error: "run_not_found" });
      return;
    }
    sendJson(res, 200, run);
    return;
  }

  sendJson(res, 404, { error: "not_found" });
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`agent runtime ${TOOL_VERSION} listening on ${PORT}`);
});

let shuttingDown = false;
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`received ${signal}, shutting down`);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 5000).unref();
}
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
