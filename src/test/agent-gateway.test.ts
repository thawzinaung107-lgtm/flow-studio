import { createHmac } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { agentGatewayEnv } from "@/lib/server/env.server";
import {
  agentArtifactPath,
  agentFetch,
  agentSessionId,
  agentSessionPath,
  AgentGatewayError,
  signAgentRequest,
} from "@/lib/server/agent-gateway.server";
import type { FetchLike } from "@/lib/server/http.server";

const SECRET = "test-gateway-secret";
const CONFIG = { baseUrl: "https://gateway.example.workers.dev", secret: SECRET };
const UID = "2a4e7f71-8371-4a10-9f8d-1f73e2b9c001";

interface Call {
  url: string;
  init: RequestInit | undefined;
}
function fakeFetch(handler: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const fetchImpl: FetchLike = async (url, init) => {
    calls.push({ url, init });
    return handler(url, init);
  };
  return { fetchImpl, calls };
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

afterEach(() => {
  delete process.env["AGENT_GATEWAY_SECRET"];
  delete process.env["AGENT_GATEWAY_URL"];
});

describe("agent gateway configuration", () => {
  it("is disabled until the shared secret is configured", () => {
    expect(agentGatewayEnv()).toBeNull();
    process.env["AGENT_GATEWAY_SECRET"] = SECRET;
    expect(agentGatewayEnv()).toEqual({
      baseUrl: "https://flow-studio-agent-gateway.thawzinaung16931693.workers.dev",
      secret: SECRET,
    });
  });
  it("rejects non-https or credential-bearing base urls", () => {
    process.env["AGENT_GATEWAY_SECRET"] = SECRET;
    process.env["AGENT_GATEWAY_URL"] = "https://user:pass@gateway.example/";
    expect(agentGatewayEnv()).toBeNull();
    process.env["AGENT_GATEWAY_URL"] = "http://gateway.example/";
    expect(agentGatewayEnv()).toBeNull();
    process.env["AGENT_GATEWAY_URL"] = "https://gateway.example/base/";
    expect(agentGatewayEnv()?.baseUrl).toBe("https://gateway.example/base");
  });
});

describe("session identity and signing", () => {
  it("derives a stable opaque session id that the gateway accepts", () => {
    const id = agentSessionId(UID);
    expect(id).toBe(agentSessionId(UID));
    expect(id).toMatch(/^[A-Za-z0-9_-]{1,128}$/);
    expect(id).not.toContain(UID);
    expect(agentSessionId("other-user")).not.toBe(id);
  });
  it("signs timestamp, method, path and body", () => {
    const path = `/v1/sessions/${agentSessionId(UID)}/run`;
    const body = '{"brief":"hello"}';
    const expected = createHmac("sha256", SECRET)
      .update(`1700000000000.POST.${path}.${body}`)
      .digest("hex");
    expect(signAgentRequest(SECRET, "1700000000000", "POST", path, body)).toEqual({
      "x-agent-timestamp": "1700000000000",
      "x-agent-signature": expected,
    });
    expect(
      signAgentRequest(SECRET, "1700000000000", "GET", path, body)["x-agent-signature"],
    ).not.toBe(expected);
    expect(
      signAgentRequest(SECRET, "1700000000000", "POST", path, "{}")["x-agent-signature"],
    ).not.toBe(expected);
  });
});

describe("path allowlist", () => {
  it("accepts only known DO routes", () => {
    for (const sub of [
      "/health",
      "/tools",
      "/runs",
      "/memory",
      "/skills",
      "/run",
      "/status/abc-123",
      "/timeline/abc-123",
      "/resume/abc-123",
      "/report/abc-123",
      "/memory/brand_tone",
      "/skills/storyboard",
    ]) {
      expect(agentSessionPath(UID, sub)).toContain(`/v1/sessions/${agentSessionId(UID)}${sub}`);
    }
  });
  it("rejects traversal, unknown routes and unexpected queries", () => {
    for (const sub of [
      "/../memory",
      "/memory/../secrets",
      "/step",
      "/v1/artifacts",
      "/runs?x=1",
      "/run/",
    ])
      expect(() => agentSessionPath(UID, sub)).toThrow(AgentGatewayError);
    expect(() => agentSessionPath(UID, "/timeline/abc", "?after=1&limit=999")).toThrow(
      AgentGatewayError,
    );
    expect(() => agentSessionPath(UID, "/timeline/abc", "?after=1;drop")).toThrow(
      AgentGatewayError,
    );
    expect(agentSessionPath(UID, "/timeline/abc", "?after=12")).toMatch(/\?after=12$/);
  });
  it("prefix-locks artifact routes", () => {
    expect(agentArtifactPath("list", "runs/")).toBe("/v1/artifacts?prefix=runs%2F");
    expect(agentArtifactPath("get", "agent/runs/a.json")).toBe(
      "/v1/artifact?key=agent%2Fruns%2Fa.json",
    );
    for (const bad of ["../../etc/passwd", "a\\b", "a//b"])
      expect(() => agentArtifactPath("list", bad)).toThrow(AgentGatewayError);
    expect(() => agentArtifactPath("get", "agent/a.txt")).toThrow(AgentGatewayError);
  });
});

describe("signed request", () => {
  const path = agentSessionPath(UID, "/run");

  it("sends the canonical signature and never leaks the secret", async () => {
    const { fetchImpl, calls } = fakeFetch(() => json({ runId: "r1" }, 202));
    const result = await agentFetch(
      fetchImpl,
      CONFIG,
      { method: "POST", path, body: { brief: "hi" } },
      1700000000000,
    );
    expect(result).toEqual({ status: 202, body: { runId: "r1" } });
    const { url, init } = calls[0]!;
    expect(url).toBe(CONFIG.baseUrl + path);
    const headers = init!.headers as Record<string, string>;
    expect(headers["x-agent-timestamp"]).toBe("1700000000000");
    expect(headers["x-agent-signature"]).toBe(
      signAgentRequest(SECRET, "1700000000000", "POST", path, '{"brief":"hi"}')[
        "x-agent-signature"
      ],
    );
    expect(init?.body).toBe('{"brief":"hi"}');
    expect(JSON.stringify(calls)).not.toContain(SECRET);
  });
  it("signs GET requests with an empty body", async () => {
    const { fetchImpl, calls } = fakeFetch(() => json({ entries: {} }));
    await agentFetch(fetchImpl, CONFIG, { method: "GET", path }, 1700000000000);
    expect(calls[0]!.init?.body).toBeUndefined();
    expect((calls[0]!.init!.headers as Record<string, string>)["x-agent-signature"]).toBe(
      signAgentRequest(SECRET, "1700000000000", "GET", path, "")["x-agent-signature"],
    );
  });
  it("classifies timeout, network and oversize without leaking details", async () => {
    const timedOut = fakeFetch(
      (_u, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
        }),
    );
    await expect(
      agentFetch(timedOut.fetchImpl, CONFIG, { method: "GET", path }, Date.now(), 20),
    ).rejects.toMatchObject({ code: "gateway_timeout", status: 504 });
    const broken = fakeFetch(() => Promise.reject(new Error("super-secret-network-detail")));
    await expect(
      agentFetch(broken.fetchImpl, CONFIG, { method: "GET", path }),
    ).rejects.toMatchObject({
      code: "gateway_unavailable",
    });
    const none = fakeFetch(() => json({}));
    await expect(
      agentFetch(none.fetchImpl, CONFIG, {
        method: "POST",
        path,
        body: { x: "a".repeat(1024 * 1024) },
      }),
    ).rejects.toMatchObject({ code: "payload_too_large", status: 413 });
  });
});
