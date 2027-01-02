import test from "node:test";
import assert from "node:assert/strict";
import { containerJson } from "../src/container-utils.ts";

function fakeContainer(calls, { status = 200, body = '{"ok":true}' } = {}) {
  return {
    getTcpPort: () => ({
      fetch: async (url, init) => {
        calls.push({ url, init });
        return new Response(body, {
          status,
          headers: { "content-type": "application/json" },
        });
      },
    }),
  };
}

test("POST /step forwards x-agent-session alongside content-type", async () => {
  const calls = [];
  const result = await containerJson(
    fakeContainer(calls),
    8080,
    "/step",
    { tool: "extract_brief", args: { text: "hello" } },
    "s-abc123",
  );
  assert.deepEqual(result, { ok: true });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "http://container/step");
  assert.equal(calls[0].init.method, "POST");
  assert.equal(calls[0].init.headers["x-agent-session"], "s-abc123");
  assert.equal(calls[0].init.headers["content-type"], "application/json");
  assert.equal(calls[0].init.body, '{"tool":"extract_brief","args":{"text":"hello"}}');
});

test("GET /tools forwards session when provided and sends no body", async () => {
  const calls = [];
  await containerJson(fakeContainer(calls), 8080, "/tools", undefined, "s-xyz");
  assert.equal(calls[0].init.method, "GET");
  assert.equal(calls[0].init.body, undefined);
  assert.equal(calls[0].init.headers["x-agent-session"], "s-xyz");
});

test("omitting session id leaves the header unset", async () => {
  const calls = [];
  await containerJson(fakeContainer(calls), 8080, "/tools");
  assert.equal(calls[0].init.headers, undefined);
});

test("non-2xx throws with a bounded body detail", async () => {
  const calls = [];
  await assert.rejects(
    containerJson(
      fakeContainer(calls, { status: 400, body: '{"error":"invalid_session"}' }),
      8080,
      "/step",
      {},
      "s-abc",
    ),
    /container \/step returned 400: \{"error":"invalid_session"\}/,
  );
});
