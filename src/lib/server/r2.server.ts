// Cloudflare R2 (S3-compatible) media storage. Server-only: keys come from env,
// the bucket stays private, and browsers only ever receive short-lived presigned links
// that the server issued after checking the file belongs to the signed-in owner.
import { createHash, createHmac } from "node:crypto";

export interface R2Config {
  accountId: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucket: string;
}

const REGION = "auto";
const SERVICE = "s3";

function sha256Hex(data: string | Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}
function hmac(key: Buffer | string, data: string): Buffer {
  return createHmac("sha256", key).update(data).digest();
}
function signingKey(secret: string, date: string): Buffer {
  return hmac(hmac(hmac(hmac("AWS4" + secret, date), REGION), SERVICE), "aws4_request");
}
/** RFC3986 encoding as S3 expects (encodeURIComponent leaves !'()* unescaped). */
export function s3Encode(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase(),
  );
}
function canonicalUri(key: string): string {
  return "/" + key.split("/").map(s3Encode).join("/");
}
function canonicalQuery(params: Record<string, string>): string {
  return Object.entries(params)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([name, value]) => `${s3Encode(name)}=${s3Encode(value)}`)
    .join("&");
}
function host(cfg: R2Config): string {
  return `${cfg.accountId}.r2.cloudflarestorage.com`;
}
function amzDate(now: Date): { date: string; stamp: string } {
  const stamp = now
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}/, "");
  return { date: stamp.slice(0, 8), stamp };
}

/** Presigned GET link for one private object. */
export function presignGet(
  cfg: R2Config,
  key: string,
  expiresSeconds: number,
  opts: { downloadName?: string; now?: Date } = {},
): string {
  const now = opts.now ?? new Date();
  const { date, stamp } = amzDate(now);
  const scope = `${date}/${REGION}/${SERVICE}/aws4_request`;
  const params: Record<string, string> = {
    "X-Amz-Algorithm": "AWS4-HMAC-SHA256",
    "X-Amz-Credential": `${cfg.accessKeyId}/${scope}`,
    "X-Amz-Date": stamp,
    "X-Amz-Expires": String(Math.min(Math.max(expiresSeconds, 1), 604800)),
    "X-Amz-SignedHeaders": "host",
  };
  if (opts.downloadName)
    params["response-content-disposition"] =
      `attachment; filename="${opts.downloadName.replace(/"/g, "")}"`;
  const query = canonicalQuery(params);
  const uri = `/${cfg.bucket}${canonicalUri(key)}`;
  const canonical = ["GET", uri, query, `host:${host(cfg)}\n`, "host", "UNSIGNED-PAYLOAD"].join(
    "\n",
  );
  const toSign = ["AWS4-HMAC-SHA256", stamp, scope, sha256Hex(canonical)].join("\n");
  const signature = createHmac("sha256", signingKey(cfg.secretAccessKey, date))
    .update(toSign)
    .digest("hex");
  return `https://${host(cfg)}${uri}?${query}&X-Amz-Signature=${signature}`;
}

async function signedFetch(
  cfg: R2Config,
  method: string,
  key: string,
  init: { body?: Uint8Array; contentType?: string; query?: Record<string, string> } = {},
): Promise<Response> {
  const { date, stamp } = amzDate(new Date());
  const scope = `${date}/${REGION}/${SERVICE}/aws4_request`;
  const payloadHash = sha256Hex(init.body ?? "");
  const query = canonicalQuery(init.query ?? {});
  const uri = `/${cfg.bucket}${key ? canonicalUri(key) : ""}`;
  const headers: Record<string, string> = {
    host: host(cfg),
    "x-amz-content-sha256": payloadHash,
    "x-amz-date": stamp,
  };
  if (init.contentType) headers["content-type"] = init.contentType;
  const signedHeaders = Object.keys(headers).sort().join(";");
  const canonicalHeaders = Object.keys(headers)
    .sort()
    .map((k) => `${k}:${headers[k]}\n`)
    .join("");
  const canonical = [method, uri, query, canonicalHeaders, signedHeaders, payloadHash].join("\n");
  const toSign = ["AWS4-HMAC-SHA256", stamp, scope, sha256Hex(canonical)].join("\n");
  const signature = createHmac("sha256", signingKey(cfg.secretAccessKey, date))
    .update(toSign)
    .digest("hex");
  const { host: _host, ...sendHeaders } = headers;
  return fetch(`https://${host(cfg)}${uri}${query ? "?" + query : ""}`, {
    method,
    headers: {
      ...sendHeaders,
      Authorization: `AWS4-HMAC-SHA256 Credential=${cfg.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
    },
    ...(init.body !== undefined ? { body: new Uint8Array(init.body) } : {}),
  });
}

export async function r2Put(
  cfg: R2Config,
  key: string,
  bytes: Uint8Array,
  contentType: string,
): Promise<boolean> {
  const res = await signedFetch(cfg, "PUT", key, { body: bytes, contentType });
  return res.ok;
}

/** Presigned PUT link so the owner's browser can upload one object directly to R2. */
export function presignPut(cfg: R2Config, key: string, expiresSeconds: number): string {
  const now = new Date();
  const { date, stamp } = amzDate(now);
  const scope = `${date}/${REGION}/${SERVICE}/aws4_request`;
  const params: Record<string, string> = {
    "X-Amz-Algorithm": "AWS4-HMAC-SHA256",
    "X-Amz-Credential": `${cfg.accessKeyId}/${scope}`,
    "X-Amz-Date": stamp,
    "X-Amz-Expires": String(Math.min(Math.max(expiresSeconds, 1), 604800)),
    "X-Amz-SignedHeaders": "host",
  };
  const query = canonicalQuery(params);
  const uri = `/${cfg.bucket}${canonicalUri(key)}`;
  const canonical = ["PUT", uri, query, `host:${host(cfg)}\n`, "host", "UNSIGNED-PAYLOAD"].join(
    "\n",
  );
  const toSign = ["AWS4-HMAC-SHA256", stamp, scope, sha256Hex(canonical)].join("\n");
  const signature = createHmac("sha256", signingKey(cfg.secretAccessKey, date))
    .update(toSign)
    .digest("hex");
  return `https://${host(cfg)}${uri}?${query}&X-Amz-Signature=${signature}`;
}

/** Object size in bytes, or null when the object is not there. */
export async function r2Head(cfg: R2Config, key: string): Promise<number | null> {
  const res = await signedFetch(cfg, "HEAD", key);
  if (!res.ok) return null;
  const size = Number(res.headers.get("content-length"));
  return Number.isFinite(size) ? size : null;
}

export interface R2Object {
  key: string;
  size: number | null;
  lastModified: string | null;
}

export async function r2List(cfg: R2Config, prefix: string, startAfter = ""): Promise<R2Object[]> {
  const res = await signedFetch(cfg, "GET", "", {
    query: {
      "list-type": "2",
      prefix,
      "max-keys": "200",
      ...(startAfter ? { "start-after": startAfter } : {}),
    },
  });
  if (!res.ok) throw new Error(`R2 list failed (${res.status})`);
  const xml = await res.text();
  const out: R2Object[] = [];
  for (const m of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
    const block = m[1];
    if (!block) continue;
    const key = block.match(/<Key>([^<]*)<\/Key>/)?.[1];
    if (!key) continue;
    const size = Number(block.match(/<Size>(\d+)<\/Size>/)?.[1]);
    out.push({
      key: key.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">"),
      size: Number.isFinite(size) ? size : null,
      lastModified: block.match(/<LastModified>([^<]*)<\/LastModified>/)?.[1] ?? null,
    });
  }
  return out;
}
