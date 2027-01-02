import { createServer } from "node:http";
import { randomUUID } from "node:crypto";

const PORT = Number(process.env.PORT ?? 8080);
const VERSION = "0.1.0-phase1";
const MAX_BODY_BYTES = 1024 * 1024;

// Phase 1 skeleton: in-memory run registry only. Supabase stays the source of
// truth; the planner/executor loop and tool registry land in Phase 2.
/** @type {Map<string, { sessionId: string, status: string, createdAt: string }>} */
const runs = new Map();

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(body);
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

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", `http://localhost:${PORT}`);

  if (req.method === "GET" && url.pathname === "/health") {
    sendJson(res, 200, { status: "ok", service: "flow-studio-agent-runtime", version: VERSION });
    return;
  }

  if (req.method === "POST" && url.pathname === "/run") {
    let payload;
    try {
      payload = await readJson(req);
    } catch (error) {
      const message = error instanceof Error ? error.message : "invalid_json";
      sendJson(res, message === "payload_too_large" ? 413 : 400, { error: message });
      return;
    }
    const sessionId = req.headers["x-agent-session"];
    if (typeof sessionId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(sessionId)) {
      sendJson(res, 400, { error: "invalid_session" });
      return;
    }
    if (typeof payload.brief !== "string" || payload.brief.trim().length === 0) {
      sendJson(res, 400, { error: "brief_required" });
      return;
    }
    const runId = randomUUID();
    runs.set(runId, {
      sessionId,
      status: "accepted",
      createdAt: new Date().toISOString(),
    });
    sendJson(res, 202, { runId, sessionId, status: "accepted", version: VERSION });
    return;
  }

  if (req.method === "GET" && url.pathname.startsWith("/status/")) {
    const runId = url.pathname.slice("/status/".length);
    const run = runs.get(runId);
    if (!run) {
      sendJson(res, 404, { error: "run_not_found" });
      return;
    }
    sendJson(res, 200, { runId, ...run });
    return;
  }

  sendJson(res, 404, { error: "not_found" });
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`agent runtime ${VERSION} listening on ${PORT}`);
});

// Containers stop with SIGTERM; close cleanly so in-flight requests can finish.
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
