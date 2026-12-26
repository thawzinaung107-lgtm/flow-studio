// Fixed, image-only Jcsdo MCP client. No user-controlled host, tool or model.
// The public price check is not a price lock. A generation is never replayed.
import { asRecord, requestJson, type FetchLike, type DispatchOutcome } from "./http.server";

const origin = "https://api.jencastudio.com";
export const JPI_MODEL = "model-5c508b68-dfb0-463c-bc6f-5753459b7141";
export const JPI_QUALITY = "1k";
export const JPI_HOST = "api.jencastudio.com";
const protocol = "2025-06-18";

type Config = { key: string; maxCredits: number };
export function jcsdoConfig(): Config | null {
  const key = process.env["JENCA_API_KEY"]?.trim();
  const maxCredits = Number(process.env["JENCA_IMAGE_MAX_CREDITS"]);
  return process.env["EDITOR_JENCA_FAILOVER"] === "true" &&
    key &&
    Number.isSafeInteger(maxCredits) &&
    maxCredits > 0
    ? { key, maxCredits }
    : null;
}

export interface JcsdoImageClient {
  generate(prompt: string, aspectRatio: string): Promise<DispatchOutcome<string>>;
}

function withinBudget(raw: unknown, ratio: string, limit: number) {
  const body = asRecord(raw);
  const models = body?.["models"],
    pricing = body?.["pricing"];
  if (!Array.isArray(models) || !Array.isArray(pricing)) return false;
  const matches = models.map(asRecord).filter((m) => m?.["id"] === JPI_MODEL);
  if (matches.length !== 1) return false;
  const model = matches[0];
  const caps = asRecord(model?.["caps"]);
  const supports = (name: string, value: string) => {
    const options = caps?.[name];
    return Array.isArray(options) && options.includes(value);
  };
  if (
    model?.["type"] !== "image" ||
    model["name"] !== "Google Nano Banana 2" ||
    (model["is_active"] !== 1 && model["is_active"] !== true) ||
    (model["is_maintenance"] !== 0 && model["is_maintenance"] !== false) ||
    !supports("modes", "t2i") ||
    !supports("aspectRatios", ratio) ||
    !supports("resolutions", JPI_QUALITY)
  )
    return false;
  const rows = pricing
    .map(asRecord)
    .filter(
      (p) =>
        p?.["model"] === JPI_MODEL &&
        p["service_type"] === "image" &&
        p["resolution"] === JPI_QUALITY,
    );
  // This catalog uses a default price for the model's sole supported mode.
  // Never apply a default rate from a multi-mode model to an image request.
  const row = rows[0];
  const modes = caps?.["modes"];
  const cost = row?.["sell_price"];
  return (
    rows.length === 1 &&
    row?.["duration"] === null &&
    (row["input_mode"] === "t2i" ||
      (row["input_mode"] === null && Array.isArray(modes) && modes.length === 1)) &&
    row["price_unit"] === "per_generation" &&
    typeof cost === "number" &&
    Number.isSafeInteger(cost) &&
    cost > 0 &&
    cost <= limit
  );
}

async function rpcResult(response: Response, id: number) {
  const read = (raw: string) => {
    const msg = asRecord(JSON.parse(raw));
    return msg?.["jsonrpc"] === "2.0" && msg["id"] === id ? asRecord(msg["result"]) : null;
  };
  if (!response.ok || !response.body) return null;
  if (!response.headers.get("content-type")?.includes("text/event-stream"))
    return read(await response.text());
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    for (;;) {
      const chunk = await reader.read();
      buffer += decoder.decode(chunk.value, { stream: !chunk.done });
      if (buffer.length > 1024 * 1024) return null;
      const events = buffer.split(/\r?\n\r?\n/);
      buffer = events.pop() ?? "";
      if (chunk.done) events.push(buffer);
      for (const event of events) {
        const data = event
          .split(/\r?\n/)
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).trimStart())
          .join("\n");
        if (!data) continue;
        const result = read(data);
        if (result) return result;
      }
      if (chunk.done) return null;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

const rejected = (code: string): DispatchOutcome<never> => ({
  kind: "rejected",
  code,
  message: "The image recovery provider could not accept the request.",
});
const uncertain: DispatchOutcome<never> = {
  kind: "uncertain",
  reason: "Image generation could not be confirmed. Check provider usage before any retry.",
};

async function connect(config: Config, send: FetchLike) {
  const headers = new Headers({
    Authorization: "Bearer " + config.key,
    Accept: "application/json, text/event-stream",
    "Content-Type": "application/json",
  });
  const post = (method: string, params: object, id?: number) =>
    send(origin + "/mcp", {
      method: "POST",
      headers: new Headers(headers),
      redirect: "manual",
      signal: AbortSignal.timeout(id === 2 ? 120000 : 12000),
      body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
    });
  const init = await post(
    "initialize",
    {
      protocolVersion: protocol,
      capabilities: {},
      clientInfo: { name: "scene-flow-editor", version: "1.0" },
    },
    1,
  );
  const version = (await rpcResult(init, 1))?.["protocolVersion"];
  if (version !== protocol && version !== "2025-03-26") return null;
  headers.set("MCP-Protocol-Version", version);
  const session = init.headers.get("mcp-session-id");
  if (session) headers.set("Mcp-Session-Id", session);
  const ready = await post("notifications/initialized", {});
  if (!ready.ok) return null;
  return post;
}

// Production readiness uses only read-only calls. Never send a generation as a probe.
export async function checkJcsdo(config: Config, send: FetchLike = fetch) {
  const catalog = await requestJson(send, origin + "/v1/models", { method: "GET" }, 10000);
  if (
    catalog.type !== "response" ||
    catalog.status !== 200 ||
    !["1:1", "9:16", "16:9"].every((ratio) => withinBudget(catalog.body, ratio, config.maxCredits))
  )
    return "catalog unavailable or over budget";
  const wallet = await requestJson(
    send,
    origin + "/v1/wallet",
    {
      method: "GET",
      headers: { Authorization: "Bearer " + config.key },
    },
    10000,
  );
  if (wallet.type !== "response" || wallet.status !== 200 || !asRecord(wallet.body)?.["wallet"])
    return "wallet check failed";
  const post = await connect(config, send);
  if (!post) return "MCP initialization failed";
  const tools = (await rpcResult(await post("tools/list", {}, 3), 3))?.["tools"];
  return Array.isArray(tools) && tools.some((tool) => asRecord(tool)?.["name"] === "generate_image")
    ? "catalog, wallet and image tool ready"
    : "image tool unavailable";
}

export function createJcsdo(config: Config, send: FetchLike = fetch): JcsdoImageClient {
  return {
    async generate(prompt, aspectRatio) {
      if (!prompt.trim() || !["16:9", "9:16", "1:1"].includes(aspectRatio))
        return rejected("jpi_invalid_input");
      const catalog = await requestJson(send, origin + "/v1/models", { method: "GET" }, 10000);
      if (
        catalog.type !== "response" ||
        catalog.status !== 200 ||
        !withinBudget(catalog.body, aspectRatio, config.maxCredits)
      )
        return rejected("jpi_price_or_model_unavailable");
      let sent = false;
      try {
        const post = await connect(config, send);
        if (!post) return rejected("jpi_init");
        sent = true;
        const res = await post(
          "tools/call",
          {
            name: "generate_image",
            arguments: {
              model: JPI_MODEL,
              prompt,
              mode: "t2i",
              aspectRatio,
              resolution: JPI_QUALITY,
            },
          },
          2,
        );
        const result = await rpcResult(res, 2);
        const payload = asRecord(result?.["structuredContent"]);
        const status = payload?.["status"];
        if (
          result?.["isError"] === true &&
          typeof status === "number" &&
          [400, 401, 402, 429].includes(status)
        )
          return rejected("jpi_rejected_" + status);
        if (!result || result["isError"] || status !== 200) return uncertain;
        const images = asRecord(payload?.["data"])?.["images"];
        if (!Array.isArray(images) || typeof images[0] !== "string" || !images[0]) return uncertain;
        const url = new URL(images[0], origin);
        if (
          url.origin !== origin ||
          url.username ||
          url.password ||
          !url.pathname.startsWith("/media/")
        )
          return uncertain;
        return { kind: "accepted", value: url.href };
      } catch {
        return sent ? uncertain : rejected("jpi_init");
      }
    },
  };
}
