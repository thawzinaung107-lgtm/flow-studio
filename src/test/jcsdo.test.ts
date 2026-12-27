import { afterEach, expect, it, vi } from "vitest";
import { customerLedgerNote, customerModelLabel } from "@/lib/catalog";
import { checkJcsdo, createJcsdo, jcsdoConfig, JPI_MODEL } from "@/lib/server/jcsdo.server";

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

// Public /v1/models sample. Keep its ID independent of the adapter constant.
const catalog = {
  models: [
    {
      id: "model-5c508b68-dfb0-463c-bc6f-5753459b7141",
      name: "Google Nano Banana 2",
      type: "image",
      is_active: 1,
      is_maintenance: 0,
      caps: {
        modes: ["t2i"],
        durations: [],
        resolutions: ["1k", "2k", "4k"],
        aspectRatios: [
          "1:1",
          "2:3",
          "3:2",
          "1:4",
          "4:1",
          "3:4",
          "4:3",
          "4:5",
          "5:4",
          "1:8",
          "8:1",
          "9:16",
          "16:9",
          "21:9",
        ],
        maxRefs: 0,
        livePricing: true,
        selectable: { duration: false, resolution: true, aspectRatio: true },
      },
    },
  ],
  pricing: [
    {
      id: 9772,
      service_type: "image",
      model: "model-5c508b68-dfb0-463c-bc6f-5753459b7141",
      input_mode: null,
      duration: null,
      resolution: "1k",
      price_unit: "per_generation",
      sell_price: 1696,
    },
    {
      id: 9773,
      service_type: "image",
      model: "model-5c508b68-dfb0-463c-bc6f-5753459b7141",
      input_mode: null,
      duration: null,
      resolution: "2k",
      price_unit: "per_generation",
      sell_price: 2544,
    },
    {
      id: 9774,
      service_type: "image",
      model: "model-5c508b68-dfb0-463c-bc6f-5753459b7141",
      input_mode: null,
      duration: null,
      resolution: "4k",
      price_unit: "per_generation",
      sell_price: 3816,
    },
  ],
};
function fixture(response: () => Response, maxCredits = 1696) {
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
it("stops before MCP when the live price is one credit over budget", async () => {
  const { send, client } = fixture(() => Response.json({}), 1695);
  expect((await client.generate("hill", "9:16")).kind).toBe("rejected");
  expect(send).toHaveBeenCalledTimes(1);
});
it("rejects a ratio outside the Editor before any request", async () => {
  const { send, client } = fixture(() => Response.json({}));
  expect((await client.generate("hill", "4:3")).kind).toBe("rejected");
  expect(send).not.toHaveBeenCalled();
});

const model = catalog.models[0]!;
const price = catalog.pricing[0]!;
it.each([
  { pricing: [] },
  { pricing: [price, price] },
  { pricing: [{ ...price, input_mode: "i2i" }] },
  { pricing: [{ ...price, price_unit: "per_second" }] },
  { pricing: [{ ...price, sell_price: 0 }] },
  { pricing: [{ ...price, resolution: "2k" }] },
  { models: [{ ...model, caps: { ...model.caps, modes: ["i2i", "t2i"] } }] },
  { models: [{ ...model, caps: { ...model.caps, aspectRatios: ["16:9"] } }] },
  { models: [{ ...model, is_maintenance: 1 }] },
  { models: [{ ...model, id: "google/nano-banana-2" }] },
  { models: [model, model] },
])("blocks ambiguous or unsupported catalog entry %#", async (changes) => {
  const send = vi.fn(async () => Response.json({ ...catalog, ...changes }));
  const client = createJcsdo({ key: "test", maxCredits: 1696 }, send);
  expect(await client.generate("hill", "9:16")).toMatchObject({
    kind: "rejected",
    code: "jpi_price_or_model_unavailable",
  });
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

it("hides the recovery routing code in queue and ledger", () => {
  const label = "Editor image recovery · JPI";
  expect(customerModelLabel(label, "topapi")).toBe("Editor image recovery");
  expect(customerLedgerNote("Returned for " + label)).toBe("Returned for Editor image recovery");
});

it("verifies the live integration without requesting generation or logging wallet data", async () => {
  const responses = [
    catalog,
    { wallet: { credits: 42 } },
    { jsonrpc: "2.0", id: 1, result: { protocolVersion: "2025-06-18" } },
    null,
    { jsonrpc: "2.0", id: 3, result: { tools: [{ name: "generate_image" }] } },
  ];
  const methods: string[] = [];
  const status = await checkJcsdo({ key: "test", maxCredits: 1696 }, async (url, init) => {
    methods.push(init?.body ? JSON.parse(String(init.body)).method : new URL(url).pathname);
    return Response.json(responses.shift());
  });
  expect(status).toBe("catalog, wallet and image tool ready");
  expect(methods).toEqual([
    "/v1/models",
    "/v1/wallet",
    "initialize",
    "notifications/initialized",
    "tools/list",
  ]);
});
