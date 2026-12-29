import { afterEach, describe, expect, it, vi } from "vitest";
import { presignGet, r2List, r2Put, s3Encode } from "@/lib/server/r2.server";

const cfg = {
  accountId: "abc123abc123abc123abc123abc12345",
  accessKeyId: "AKIDEXAMPLE",
  secretAccessKey: "secret",
  bucket: "flow-studio-media",
};

describe("R2 presigned links", () => {
  it("signs a private object link with expiry and scope", () => {
    const url = new URL(
      presignGet(cfg, "user-1/job-1.mp4", 3600, { now: new Date("2026-12-20T00:00:00Z") }),
    );
    expect(url.host).toBe(`${cfg.accountId}.r2.cloudflarestorage.com`);
    expect(url.pathname).toBe("/flow-studio-media/user-1/job-1.mp4");
    expect(url.searchParams.get("X-Amz-Expires")).toBe("3600");
    expect(url.searchParams.get("X-Amz-Credential")).toContain(
      "AKIDEXAMPLE/20261220/auto/s3/aws4_request",
    );
    expect(url.searchParams.get("X-Amz-Signature")).toBe(
      "4becd9edd20d5170adf0fa149940ae7e739c8f0721bf940e95957d0572761638",
    );
  });
  it("is deterministic for the same inputs and changes with the key", () => {
    const now = new Date("2026-12-20T00:00:00Z");
    expect(presignGet(cfg, "a/b.png", 60, { now })).toBe(presignGet(cfg, "a/b.png", 60, { now }));
    expect(presignGet(cfg, "a/b.png", 60, { now })).not.toBe(
      presignGet(cfg, "a/c.png", 60, { now }),
    );
  });
  it("adds a download disposition when asked", () => {
    const url = new URL(presignGet(cfg, "a/b.png", 120, { downloadName: "flow-studio-b.png" }));
    expect(url.searchParams.get("response-content-disposition")).toBe(
      'attachment; filename="flow-studio-b.png"',
    );
  });
  it("encodes reserved characters the S3 way", () => {
    expect(s3Encode("a b(c)")).toBe("a%20b%28c%29");
  });
});

describe("R2 requests", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("uploads only the bytes in the selected view", async () => {
    const send = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 200 }));
    vi.stubGlobal("fetch", send);
    const view = Uint8Array.from([0, 1, 2, 255]).subarray(1, 3);
    expect(await r2Put(cfg, "a/b.png", view, "image/png")).toBe(true);
    expect(send.mock.calls[0]?.[1]?.body).toEqual(Uint8Array.of(1, 2));
  });

  it("lists valid keys in order, skips empty entries and sends no GET body", async () => {
    const xml =
      "<ListBucketResult><Contents></Contents><Contents><Size>9</Size></Contents>" +
      "<Contents><Key>a&amp;b.png</Key><Size>0</Size></Contents><Contents><Key>c.mp4</Key></Contents></ListBucketResult>";
    const send = vi.fn<typeof fetch>().mockResolvedValue(new Response(xml));
    vi.stubGlobal("fetch", send);
    expect(await r2List(cfg, "folder name/")).toEqual([
      { key: "a&b.png", size: 0, lastModified: null },
      { key: "c.mp4", size: null, lastModified: null },
    ]);
    expect(send.mock.calls[0]?.[0]).toContain("?list-type=2&max-keys=200&prefix=folder%20name%2F");
    expect(send.mock.calls[0]?.[1]).not.toHaveProperty("body");
  });
});
