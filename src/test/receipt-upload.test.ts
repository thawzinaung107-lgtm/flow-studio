import { webcrypto } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { submitProof } from "@/lib/server/payments.server";
import { sampleReceiptBytes } from "@/lib/sample-receipt";

const { rpc, maybeSingle, upload, remove } = vi.hoisted(() => ({
  rpc: vi.fn(),
  maybeSingle: vi.fn(),
  upload: vi.fn(),
  remove: vi.fn(),
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from: () => ({
      select() {
        return this;
      },
      eq() {
        return this;
      },
      maybeSingle,
    }),
    storage: { from: () => ({ upload, remove }) },
    rpc,
  },
}));

const live = { mode: "live", status: "pending", method: "wavepay", proof_path: null };
const picture = Uint8Array.from([255, 216, 255, 224, 0, 16, 74, 70, 73, 70, 0, 1, 1, 0, 0, 1]);
const receipt = (bytes = picture, name = "receipt.jpg") =>
  ({ name, size: bytes.length, arrayBuffer: async () => bytes.slice().buffer }) as File;

describe("receipt uploads without customer-entered references", () => {
  beforeEach(() => {
    vi.stubGlobal("crypto", webcrypto);
    maybeSingle.mockResolvedValue({ data: live });
    upload.mockResolvedValue({ error: null });
    rpc.mockResolvedValue({ data: { ok: true } });
  });
  afterEach(() => {
    vi.resetAllMocks();
    vi.unstubAllGlobals();
  });

  it("identifies the same bytes across names, orders and buyers", async () => {
    expect(await submitProof("one", "first", receipt())).toEqual({ ok: true });
    await submitProof("two", "second", receipt(picture, "copy.jpg"));
    const [first, second] = rpc.mock.calls;
    if (!first || !second) throw new Error("Expected both receipt submissions");
    const key = first[1]._reference;
    expect(key).toMatch(/^receipt:[0-9a-f]{64}$/);
    expect(second[1]._reference).toBe(key);
    expect(first[1]._path).toMatch(/^one\/first-.*\.jpg$/);
  });

  it("discards only the new file if a replacement is a duplicate", async () => {
    maybeSingle.mockResolvedValue({ data: { ...live, proof_path: "one/old.jpg" } });
    rpc.mockResolvedValue({ data: { ok: false, code: "duplicate_receipt" } });
    expect(await submitProof("one", "first", receipt())).toEqual({
      ok: false,
      code: "duplicate_receipt",
    });
    expect(remove).toHaveBeenCalledTimes(1);
    const [uploaded] = upload.mock.calls;
    if (!uploaded) throw new Error("Expected a replacement upload");
    expect(remove).toHaveBeenCalledWith([uploaded[0]]);
  });

  it("only accepts the built-in receipt in test mode and scopes it to the order", async () => {
    maybeSingle.mockResolvedValue({ data: { ...live, mode: "test" } });
    expect(await submitProof("one", "first", receipt())).toEqual({
      ok: false,
      code: "test_requires_sample",
    });
    expect(upload).not.toHaveBeenCalled();
    expect(await submitProof("one", "first", receipt(sampleReceiptBytes()))).toEqual({ ok: true });
    expect(rpc).toHaveBeenNthCalledWith(
      1,
      "submit_payment_proof",
      expect.objectContaining({ _reference: "sample:first" }),
    );
  });
});
