// Client-safe payment rules shared by the pages, the server and the tests.
export const PAYMENT_METHOD_KEYS = ["kbzpay", "wavepay", "ayapay"] as const;
export type PaymentMethodKey = (typeof PAYMENT_METHOD_KEYS)[number];
export const METHOD_LABEL: Record<string, string> = {
  kbzpay: "KBZPay",
  wavepay: "WavePay",
  ayapay: "AYA Pay",
};

export function isPaymentMethod(key: string): key is PaymentMethodKey {
  return PAYMENT_METHOD_KEYS.some((method) => method === key);
}

export const MAX_PROOF_BYTES = 5 * 1024 * 1024;
export const PROOF_ACCEPT = "image/jpeg,image/png,image/webp";
export type ProofMime = "image/jpeg" | "image/png" | "image/webp";
export const PROOF_EXT: Record<ProofMime, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};

/** Prices are whole kyat: no decimals anywhere. */
export function formatMmk(amount: number): string {
  return `${Math.trunc(amount).toLocaleString("en-US")} MMK`;
}

/** Public purchase buttons only link to the configured messaging service. */
export function purchaseUrl(channel: "telegram" | "messenger", value: unknown): string {
  if (typeof value !== "string") return "";
  const raw = value.trim();
  const host = channel === "telegram" ? "t.me" : "m.me";
  if (channel === "telegram" && /^@?[a-zA-Z0-9_]+$/.test(raw)) {
    return `https://t.me/${raw.replace(/^@/, "")}`;
  }
  try {
    const url = new URL(raw.startsWith(host + "/") ? "https://" + raw : raw);
    if (
      url.protocol !== "https:" ||
      url.host !== host ||
      url.username ||
      url.password ||
      url.pathname === "/"
    )
      return "";
    return url.href;
  } catch {
    return "";
  }
}

/** Decides the type from the file's first bytes, never from its name or declared type. */
export function sniffImageType(b: Uint8Array): ProofMime | null {
  const at = (i: number) => b[i] ?? -1;
  if (at(0) === 0xff && at(1) === 0xd8 && at(2) === 0xff) return "image/jpeg";
  const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (png.every((v, i) => at(i) === v)) return "image/png";
  const ascii = (from: number, text: string) =>
    [...text].every((ch, i) => at(from + i) === ch.charCodeAt(0));
  if (b.length >= 12 && ascii(0, "RIFF") && ascii(8, "WEBP")) return "image/webp";
  return null;
}

export type ProofCheck =
  { ok: true; mime: ProofMime; synthetic: boolean } | { ok: false; code: string };

/**
 * Test orders accept only the built-in sample image, so no real receipt or personal detail
 * is ever stored for a simulation. Live orders never accept the sample.
 */
export function checkProof(
  bytes: Uint8Array,
  mode: "test" | "live",
  sample: Uint8Array,
): ProofCheck {
  if (bytes.length === 0) return { ok: false, code: "bad_type" };
  if (bytes.length > MAX_PROOF_BYTES) return { ok: false, code: "too_large" };
  const mime = sniffImageType(bytes);
  if (!mime) return { ok: false, code: "bad_type" };
  const isSample = bytes.length === sample.length && bytes.every((v, i) => v === sample[i]);
  if (mode === "test" && !isSample) return { ok: false, code: "test_requires_sample" };
  if (mode === "live" && isSample) return { ok: false, code: "sample_not_allowed" };
  return { ok: true, mime, synthetic: mode === "test" };
}

const ORDER_MESSAGES: Record<string, string> = {
  too_many_pending: "You already have 3 orders waiting. Finish or cancel one first.",
  unknown_plan: "That plan is no longer available.",
  unknown_method: "Pick KBZPay, WavePay or AYA Pay.",
  method_unavailable: "That payment method isn't available right now. Pick another method.",
  price_unset: "This plan has no confirmed price yet, so it can't be ordered.",
  not_found: "That order wasn't found.",
  not_pending: "This order is already closed.",
  legacy_order: "This older order can't be continued. Cancel it and start a new one.",
  duplicate_receipt:
    "This receipt is already attached to another order. Check your orders before paying again.",
  bad_type: "The receipt has to be a JPEG, PNG or WebP image.",
  too_large: "The receipt image has to be 5 MB or smaller.",
  bad_proof: "The receipt couldn't be accepted. Try another image.",
  test_requires_sample: "Test orders only accept the built-in sample receipt.",
  test_requires_synthetic: "Test orders only accept the built-in sample receipt.",
  sample_not_allowed: "The sample receipt can't be used for a real order.",
  synthetic_not_allowed: "The sample receipt can't be used for a real order.",
};
export function orderMessage(code: string): string {
  return ORDER_MESSAGES[code] ?? "That didn't go through. Nothing was changed.";
}
