// Manual KBZPay / WavePay / AYA Pay transfers. Amounts, modes and credits are decided by database
// functions; this file only moves the receipt image and never trusts a number from the browser.
import type { SupabaseClient } from "@supabase/supabase-js";
import { supabaseAdmin } from "@/integrations/supabase/client.server";

// The Lovable-managed generated schema may lag the manually applied test-only columns.
const db = supabaseAdmin as unknown as SupabaseClient;
import { checkProof, MAX_PROOF_BYTES, PROOF_EXT, purchaseUrl } from "../payments";
import { sampleReceiptBytes } from "../sample-receipt";

const BUCKET = "payment-proofs";
const LINK_SECONDS = 60;

function field<T>(obj: unknown, key: string): T | undefined {
  return obj && typeof obj === "object"
    ? ((obj as Record<string, unknown>)[key] as T | undefined)
    : undefined;
}
const filled = (v: string) => v.trim() !== "";

/** Safe for anyone: the mode and which methods can be picked. Never a recipient. */
export async function paymentsPublic() {
  const [settings, methods] = await Promise.all([
    db
      .from("app_settings")
      .select("payments_mode, chat_purchase_enabled, telegram_purchase_url, messenger_purchase_url")
      .single(),
    db
      .from("payment_methods")
      .select("key, label, account_name, account_number, enabled")
      .order("sort"),
  ]);
  if (settings.error || methods.error) throw new Error("Payment settings unavailable");
  const mode = settings.data["payments_mode"] === "live" ? ("live" as const) : ("test" as const);
  return {
    mode,
    methods: methods.data.map((m) => ({
      key: m.key,
      label: m.label,
      // Test orders are simulations, so they never need a real recipient.
      available:
        mode === "test" || (m.enabled && filled(m.account_name) && filled(m.account_number)),
    })),
    chatPurchase: {
      enabled: settings.data["chat_purchase_enabled"] === true,
      telegram: purchaseUrl("telegram", settings.data["telegram_purchase_url"]),
      messenger: purchaseUrl("messenger", settings.data["messenger_purchase_url"]),
    },
  };
}

export async function createTransferOrder(
  userId: string,
  email: string,
  planId: string,
  method: string,
) {
  const res = await supabaseAdmin.rpc("create_transfer_order", {
    _user: userId,
    _email: email,
    _plan: planId,
    _method: method,
  });
  if (res.error) throw new Error("The order could not be created");
  const orderId = field<string>(res.data, "order_id");
  return field<boolean>(res.data, "ok") === true && orderId
    ? { ok: true as const, orderId }
    : { ok: false as const, code: field<string>(res.data, "code") ?? "bad_request" };
}

/** What the buyer needs to pay one of their own orders. The recipient appears only for a live, payable order. */
export async function orderInstructions(userId: string, orderId: string) {
  const { data: o } = await supabaseAdmin
    .from("payment_orders")
    .select(
      "id, plan_name, credits, mode, method, amount_mmk, status, proof_uploaded_at",
    )
    .eq("id", orderId)
    .eq("user_id", userId)
    .maybeSingle();
  if (!o || !o.method) return null;
  const { data: m } = await supabaseAdmin
    .from("payment_methods")
    .select("label, account_name, account_number, enabled")
    .eq("key", o.method)
    .maybeSingle();
  const payable =
    o.mode === "live" &&
    o.status === "pending" &&
    !!m &&
    m.enabled &&
    filled(m.account_name) &&
    filled(m.account_number);
  return {
    orderId: o.id,
    planName: o.plan_name,
    credits: o.credits,
    mode: o.mode === "live" ? ("live" as const) : ("test" as const),
    method: o.method,
    methodLabel: m?.label ?? o.method,
    amountMmk: o.amount_mmk,
    status: o.status,
    hasProof: o.proof_uploaded_at !== null,
    recipient: payable && m ? { name: m.account_name, number: m.account_number } : null,
  };
}

export type ProofResult = { ok: true } | { ok: false; code: string };

export async function submitProof(
  userId: string,
  orderId: string,
  file: File,
): Promise<ProofResult> {
  if (file.size > MAX_PROOF_BYTES) return { ok: false, code: "too_large" };
  const { data: o } = await supabaseAdmin
    .from("payment_orders")
    .select("mode, status, method, proof_path")
    .eq("id", orderId)
    .eq("user_id", userId)
    .maybeSingle();
  if (!o) return { ok: false, code: "not_found" };
  if (o.status !== "pending") return { ok: false, code: "not_pending" };
  if (!o.method) return { ok: false, code: "legacy_order" };

  const bytes = new Uint8Array(await file.arrayBuffer());
  const checked = checkProof(bytes, o.mode === "live" ? "live" : "test", sampleReceiptBytes());
  if (!checked.ok) return checked;

  // Only the server derives the receipt identifier. A renamed copy has the same digest.
  const reference = checked.synthetic
    ? `sample:${orderId}`
    : "receipt:" + Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)))
        .map((byte) => byte.toString(16).padStart(2, "0"))
        .join("");
  const path = `${userId}/${orderId}-${crypto.randomUUID()}.${PROOF_EXT[checked.mime]}`;
  const up = await supabaseAdmin.storage
    .from(BUCKET)
    .upload(path, bytes, { contentType: checked.mime, upsert: false });
  if (up.error) throw new Error("The receipt could not be stored");

  const res = await supabaseAdmin.rpc("submit_payment_proof", {
    _user: userId,
    _order: orderId,
    _reference: reference,
    _path: path,
    _mime: checked.mime,
    _bytes: bytes.length,
    _synthetic: checked.synthetic,
  });
  if (res.error || field<boolean>(res.data, "ok") !== true) {
    await supabaseAdmin.storage.from(BUCKET).remove([path]);
    if (res.error) throw new Error("The receipt could not be saved");
    return { ok: false, code: field<string>(res.data, "code") ?? "bad_proof" };
  }
  if (o.proof_path) await supabaseAdmin.storage.from(BUCKET).remove([o.proof_path]);
  return { ok: true };
}

/** `ownerId` null means the caller was already proven to be an operator. */
export async function proofLink(orderId: string, ownerId: string | null): Promise<string | null> {
  let q = supabaseAdmin.from("payment_orders").select("proof_path").eq("id", orderId);
  if (ownerId) q = q.eq("user_id", ownerId);
  const { data } = await q.maybeSingle();
  if (!data?.proof_path) return null;
  const signed = await supabaseAdmin.storage
    .from(BUCKET)
    .createSignedUrl(data.proof_path, LINK_SECONDS);
  return signed.data?.signedUrl ?? null;
}

export async function cancelOrder(userId: string, orderId: string): Promise<boolean> {
  const { data: o } = await supabaseAdmin
    .from("payment_orders")
    .select("proof_path")
    .eq("id", orderId)
    .eq("user_id", userId)
    .maybeSingle();
  const res = await supabaseAdmin.rpc("cancel_payment_order", { _user: userId, _order: orderId });
  if (res.error) throw new Error("The order could not be canceled");
  if (res.data === true && o?.proof_path)
    await supabaseAdmin.storage.from(BUCKET).remove([o.proof_path]);
  return res.data === true;
}
