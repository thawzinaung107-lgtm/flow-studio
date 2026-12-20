import { describe, expect, it } from "vitest";
import { METHOD_LABEL, isPaymentMethod, checkProof, formatMmk, MAX_PROOF_BYTES, normalizeReference, referenceOk, sniffImageType } from "@/lib/payments";
import { sampleReceiptBytes } from "@/lib/sample-receipt";

const jpeg = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1]);
const webp = Uint8Array.from([..."RIFF"].map((c) => c.charCodeAt(0)).concat([1, 2, 3, 4], [..."WEBPVP8 "].map((c) => c.charCodeAt(0))));
const sample = sampleReceiptBytes();

describe("MMK prices", () => {
  it("are whole kyat with no decimals", () => {
    expect(formatMmk(10000)).toBe("10,000 MMK");
    expect(formatMmk(52000.9)).toBe("52,000 MMK");
  });
});

describe("transaction IDs", () => {
  it("are compared without spaces, dashes or letter case", () => {
    expect(normalizeReference(" ab-12 34_cd ")).toBe("AB1234CD");
    expect(normalizeReference("0100 2345-6789")).toBe(normalizeReference("010023456789"));
  });
  it("need 6 to 40 letters or digits", () => {
    expect(referenceOk("12-34")).toBe(false);
    expect(referenceOk("123456")).toBe(true);
    expect(referenceOk("1".repeat(41))).toBe(false);
    expect(referenceOk("------------")).toBe(false);
  });
});

describe("receipt images", () => {
  it("are recognised by their first bytes, not by name or declared type", () => {
    expect(sniffImageType(jpeg)).toBe("image/jpeg");
    expect(sniffImageType(sample)).toBe("image/png");
    expect(sniffImageType(webp)).toBe("image/webp");
    expect(sniffImageType(new TextEncoder().encode("GIF89a........"))).toBeNull();
    expect(sniffImageType(new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'/>"))).toBeNull();
    expect(sniffImageType(new TextEncoder().encode("%PDF-1.7 ......."))).toBeNull();
    expect(sniffImageType(new Uint8Array(0))).toBeNull();
  });

  it("reject anything over 5 MB or of another type", () => {
    const big = new Uint8Array(MAX_PROOF_BYTES + 1);
    big.set(jpeg);
    expect(checkProof(big, "live", sample)).toEqual({ ok: false, code: "too_large" });
    expect(checkProof(new TextEncoder().encode("<html>"), "live", sample)).toEqual({ ok: false, code: "bad_type" });
    expect(checkProof(new Uint8Array(0), "live", sample)).toEqual({ ok: false, code: "bad_type" });
  });

  it("keep test and live proof apart", () => {
    expect(checkProof(sample, "test", sample)).toEqual({ ok: true, mime: "image/png", synthetic: true });
    expect(checkProof(jpeg, "test", sample)).toEqual({ ok: false, code: "test_requires_sample" });
    expect(checkProof(jpeg, "live", sample)).toEqual({ ok: true, mime: "image/jpeg", synthetic: false });
    expect(checkProof(sample, "live", sample)).toEqual({ ok: false, code: "sample_not_allowed" });
  });
});

it("accepts all three transfer methods and rejects unknown keys", () => {
  expect(["kbzpay", "wavepay", "ayapay", "cash"].filter(isPaymentMethod).map(key => METHOD_LABEL[key]))
    .toEqual(["KBZPay", "WavePay", "AYA Pay"]);
});
