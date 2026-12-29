// Run explicitly on the operator's machine. Never part of the automated test suite.
// The same Scene Flow client and media checks as the worker, without any customer wallet.
import {
  createFlowClient,
  FLOW_IMAGES,
  type FlowOptions,
} from "../../src/lib/server/flow2api.server";
import { downloadMedia, validateBytes } from "../../src/lib/server/media.server";
import { writeFileSync, readFileSync, existsSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
const dir = process.env.CK2!;
const base = "https://flow2.uiuiufs.site";
const client = createFlowClient({
  baseUrl: base + "/studio",
  apiKey: readFileSync(join(process.env.HOME!, ".config/scene-flow/fpi02.key"), "utf8").trim(),
});
const prompt =
  "Editorial photograph of a red ceramic teapot with a white painted crescent on a light oak table in a quiet sunlit studio. Pale blue backdrop. No words or people.";
const flash = "omni-1.2-flash";
const source = randomUUID();
async function make(model: string, text: string, options: FlowOptions) {
  const path = join(dir, model);
  if (existsSync(path + ".once")) throw new Error("Already submitted");
  const health = await fetch(base + "/health", {
    redirect: "error",
    signal: AbortSignal.timeout(15000),
  }).then((r) => r.json());
  const live = await client.listModels();
  if (!health.backend_running || !live.ok || !live.models.includes(model)) {
    console.log(model, "unavailable");
    return;
  }
  writeFileSync(path + ".once", options.job, { flag: "wx" });
  const start = Date.now();
  console.log(model, "dispatch");
  const result = await client.generate(model, text, options);
  if (result.kind !== "accepted") {
    console.log(model, result.kind, result.kind === "rejected" ? result.code : "");
    return;
  }
  const kind = model.startsWith("omni") ? "video" : "image";
  const data = result.value;
  if (data.type === "url") console.log(model, "host", new URL(data.url).hostname);
  const checked =
    data.type === "inline"
      ? validateBytes(Buffer.from(data.base64, "base64"), kind)
      : await downloadMedia(data.url, {
          kind,
          allowedHosts: ["flow-content.google", new URL(base).hostname],
        });
  if (!checked.ok) {
    console.log(model, "unusable", checked.code);
    return;
  }
  writeFileSync(path + ".media", checked.bytes, { mode: 0o600, flag: "wx" });
  console.log(
    model,
    "PASS",
    checked.mime,
    checked.bytes.length,
    Math.round((Date.now() - start) / 1000),
  );
  return checked;
}
let ref;
for (const model of FLOW_IMAGES) {
  const img = await make(model, prompt, { job: randomUUID(), ratio: "16:9" });
  if (img && !ref && img.bytes.length <= 8388608)
    ref = { mimeType: img.mime, data: Buffer.from(img.bytes).toString("base64") };
}
const clip = await make(
  flash,
  "A slow camera orbit around the red ceramic teapot. Afternoon light moves over the glaze. Soft ambient breeze.",
  {
    job: source,
    ratio: "16:9",
    mode: ref ? "reference" : "text",
    seconds: 5,
    size: "720p",
    pictures: ref ? [ref] : [],
  },
);
if (clip)
  await make(
    flash + "-extend",
    "Continue the orbit smoothly and move closer to the painted white crescent.",
    {
      job: randomUUID(),
      ratio: "16:9",
      mode: "text",
      seconds: 3,
      size: "720p",
      source,
    },
  );
