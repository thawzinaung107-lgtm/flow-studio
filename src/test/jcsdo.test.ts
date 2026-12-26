import { afterEach, expect, it, vi } from "vitest";
import { customerLedgerNote, customerModelLabel } from "@/lib/catalog";
import { createJcsdo, jcsdoConfig, JPI_MODEL } from "@/lib/server/jcsdo.server";

afterEach(() => vi.unstubAllEnvs());
it("requires an explicit enable flag, a server key and a positive price limit", () => {
  vi.stubEnv("EDITOR_JENCA_FAILOVER", "false")
    .stubEnv("JENCA_API_KEY", "test")
    .stubEnv("JENCA_IMAGE_MAX_CREDITS", "100");
  expect(jcsdoConfig()).toBeNull();
  vi.stubEnv("EDITOR_JENCA_FAILOVER", "true");
  expect(jcsdoConfig()?.maxCredits).toBe(100);
  vi.stubEnv("JENCA_IMAGE_MAX_CREDITS", "0");
  expect(jcsdoConfig()).toBeNull();
  vi.stubEnv("JENCA_IMAGE_MAX_CREDITS", "100").stubEnv("JENCA_API_KEY", "");
  expect(jcsdoConfig()).toBeNull();
});

const catalog = {
  models: [
    {
      id: JPI_MODEL,
      type: "image",
      is_active: 1,
      is_maintenance: 0,
      caps: { modes: ["t2i"], resolutions: ["1k"], aspectRatios: ["9:16"] },
    },
  ],
  pricing: [
    {
      model: JPI_MODEL,
      service_type: "image",
      input_mode: "t2i",
      resolution: "1k",
      price_unit: "per_call",
      sell_price: 95,
    },
  ],
};
function fixture(response: () => Response, maxCredits = 95) {
  const send = vi
    .fn(async (_url: string, _init?: RequestInit) => response())
    .mockResolvedValueOnce(Response.json(catalog))
    .mockResolvedValueOnce(
      Response.json(
        { jsonrpc: "2.0", id: 1, result: { protocolVersion: "2025-06-18" } },
        { headers: { "Mcp-Session-Id": "session" } },
      ),
    )
    .mockResolvedValueOnce(new Response(null, { status: 202 }));
  return { send, client: createJcsdo({ key: "test", maxCredits }, send) };
}
function reply(status: number, images: string[] = [], isError = false) {
  return {
    jsonrpc: "2.0",
    id: 2,
    result: { isError, structuredContent: { status, data: { images } } },
  };
}

it.each(["json", "sse"])(
  "uses only generate_image, passing the fixed image inputs and session (%s)",
  async (format) => {
    const body = reply(200, ["/media/images/demo.png"]);
    const { send, client } = fixture(() =>
      format === "json"
        ? Response.json(body)
        : new Response(": heartbeat\r\n\r\ndata: " + JSON.stringify(body) + "\r\n\r\n", {
            headers: { "Content-Type": "text/event-stream" },
          }),
    );
    expect(await client.generate("mountain", "9:16")).toEqual({
      kind: "accepted",
      value: "https://api.jencastudio.com/media/images/demo.png",
    });
    expect(send).toHaveBeenCalledTimes(4);
    expect(send.mock.calls[0]?.[1]?.headers).toBeUndefined();
    const [url, opts] = send.mock.calls[3]!;
    expect(url).toBe("https://api.jencastudio.com/mcp");
    expect(opts?.redirect).toBe("manual");
    expect(new Headers(opts?.headers).get("Authorization")).toBe("Bearer test");
    expect(new Headers(opts?.headers).get("Mcp-Session-Id")).toBe("session");
    expect(JSON.parse(String(opts?.body)).params).toEqual({
      name: "generate_image",
      arguments: {
        model: JPI_MODEL,
        prompt: "mountain",
        mode: "t2i",
        aspectRatio: "9:16",
        resolution: "1k",
      },
    });
  },
);
it.each([
  [94, "9:16"],
  [100, "1:1"],
] as const)("stops before MCP for a high price or unsupported ratio", async (limit, ratio) => {
  const { send, client } = fixture(() => Response.json({}), limit);
  expect((await client.generate("hill", ratio)).kind).toBe("rejected");
  expect(send).toHaveBeenCalledTimes(1);
});
it.each([
  () => {
    throw new Error("connection dropped");
  },
  () => Response.json(reply(200)),
  () => Response.json(reply(200, ["https://untrusted.example/media/x.png"])),
  () => Response.json(reply(502, [], true)),
  () => new Response(null, { status: 307 }),
])("does not replay uncertain outcomes", async (response) => {
  const { send, client } = fixture(response);
  expect((await client.generate("a", "9:16")).kind).toBe("uncertain");
  expect(send).toHaveBeenCalledTimes(4);
});
it("handles explicit rejection without exposing upstream text", async () => {
  const { client } = fixture(() => Response.json(reply(429, [], true)));
  expect(await client.generate("a", "9:16")).toMatchObject({
    kind: "rejected",
    code: "jpi_rejected_429",
  });
});

it("keeps the recovery label intact in queue and ledger", () => {
  const label = "Editor image recovery · JPI";
  expect(customerModelLabel(label, "topapi")).toBe(label);
  expect(customerLedgerNote("Returned for " + label)).toBe("Returned for " + label);
});
