import { describe, expect, it } from "vitest";
import { presignGet, s3Encode } from "@/lib/server/r2.server";

const cfg = { accountId: "abc123abc123abc123abc123abc12345", accessKeyId: "AKIDEXAMPLE", secretAccessKey: "secret", bucket: "flow-studio-media" };

describe("R2 presigned links", () => {
  it("signs a private object link with expiry and scope", () => {
    const url = new URL(presignGet(cfg, "user-1/job-1.mp4", 3600, { now: new Date("2026-12-20T00:00:00Z") }));
    expect(url.host).toBe(`${cfg.accountId}.r2.cloudflarestorage.com`);
    expect(url.pathname).toBe("/flow-studio-media/user-1/job-1.mp4");
    expect(url.searchParams.get("X-Amz-Expires")).toBe("3600");
    expect(url.searchParams.get("X-Amz-Credential")).toContain("AKIDEXAMPLE/20261220/auto/s3/aws4_request");
    expect(url.searchParams.get("X-Amz-Signature")).toMatch(/^[0-9a-f]{64}$/);
  });
  it("is deterministic for the same inputs and changes with the key", () => {
    const now = new Date("2026-12-20T00:00:00Z");
    expect(presignGet(cfg, "a/b.png", 60, { now })).toBe(presignGet(cfg, "a/b.png", 60, { now }));
    expect(presignGet(cfg, "a/b.png", 60, { now })).not.toBe(presignGet(cfg, "a/c.png", 60, { now }));
  });
  it("adds a download disposition when asked", () => {
    const url = new URL(presignGet(cfg, "a/b.png", 120, { downloadName: "flow-studio-b.png" }));
    expect(url.searchParams.get("response-content-disposition")).toBe('attachment; filename="flow-studio-b.png"');
  });
  it("encodes reserved characters the S3 way", () => {
    expect(s3Encode("a b(c)")).toBe("a%20b%28c%29");
  });
});
