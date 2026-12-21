import { useMutation, useQuery, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { Copy, FlaskConical, Info, MessageCircle, Send } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { GuestState } from "@/components/guest-state";
import { ProofDialog } from "@/components/proof-dialog";
import { LoadingRows, PageHeader, RouteError, StatusPill, timeAgo } from "@/components/states";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { useAuth } from "@/hooks/use-auth";
import { STARTER, STARTER_PACK, creditLabel, modelReady } from "@/lib/catalog";
import {
  formatMmk,
  isPaymentMethod,
  MAX_PROOF_BYTES,
  METHOD_LABEL,
  orderMessage,
  PROOF_ACCEPT,
  referenceOk,
  sniffImageType,
  type PaymentMethodKey,
} from "@/lib/payments";
import { billingQuery, catalogQuery } from "@/lib/queries";
import { SAMPLE_RECEIPT_BASE64, sampleReceiptBytes } from "@/lib/sample-receipt";
import {
  cancelOrderFn,
  createOrderFn,
  getMyProofLink,
  getOrderInstructions,
  redeemCodeFn,
  submitProofFn,
} from "@/lib/studio.functions";

export const Route = createFileRoute("/credits")({
  head: () => ({
    meta: [
      { title: "Credits and plans · Scene Flow" },
      {
        name: "description",
        content:
          "Scene Flow credits in MMK, paid by KBZPay, WavePay or AYA Pay transfer and checked by an operator. Nothing renews automatically.",
      },
      { property: "og:title", content: "Credits and plans · Scene Flow" },
      {
        property: "og:description",
        content:
          "Credits in MMK, paid by KBZPay, WavePay or AYA Pay transfer. Nothing renews automatically.",
      },
      { property: "og:type", content: "website" },
    ],
  }),
  loader: ({ context }) => context.queryClient.ensureQueryData(catalogQuery),
  pendingMs: 0,
  pendingComponent: () => <LoadingRows label="Loading credits and plans" />,
  errorComponent: RouteError,
  notFoundComponent: () => <p className="text-sm text-muted-foreground">Not found.</p>,
  component: Credits,
});

const LEDGER_LABEL: Record<string, string> = {
  grant: "Added",
  reserve: "Reserved",
  settle: "Charged",
  refund: "Returned",
  redeem: "Redeemed",
  adjust: "Adjusted",
};
type Flow = { step: "method"; planId: string } | { step: "proof"; orderId: string } | null;

function TestTag() {
  return (
    <span className="rounded bg-warning/15 px-1.5 py-0.5 text-[11px] font-medium text-warning">
      test
    </span>
  );
}

async function copy(text: string, what: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(`${what} copied`);
  } catch {
    toast.error("Copying isn't available here. Select the text and copy it yourself.");
  }
}

function Credits() {
  const initialData = Route.useLoaderData();
  const { data: catalog } = useSuspenseQuery({ ...catalogQuery, initialData });
  const { user, ready } = useAuth();
  const queryClient = useQueryClient();
  const billing = useQuery({ ...billingQuery, enabled: !!user });
  const createOrder = useServerFn(createOrderFn);
  const redeemCode = useServerFn(redeemCodeFn);
  const cancelOrder = useServerFn(cancelOrderFn);
  const proofLink = useServerFn(getMyProofLink);
  const [flow, setFlow] = useState<Flow>(null);
  const [method, setMethod] = useState<PaymentMethodKey | "">("");
  const [viewProof, setViewProof] = useState<string | null>(null);
  const [redeemInput, setRedeemInput] = useState("");
  const starter = catalog.starterEnabled;
  const hasPack = catalog.plans.some((p) => p.key === STARTER_PACK);
  const remaining = billing.data?.remaining ?? STARTER;
  const test = catalog.payments.mode === "test";
  const chatPurchase = catalog.payments.chatPurchase ?? {
    enabled: false,
    telegram: "",
    messenger: "",
  };
  const plan =
    flow?.step === "method" ? catalog.plans.find((p) => p.id === flow.planId) : undefined;
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ["billing"] });
    void queryClient.invalidateQueries({ queryKey: ["account"] });
    void queryClient.invalidateQueries({ queryKey: ["catalog"] });
  };

  const orderMutation = useMutation({
    mutationFn: (v: { planId: string; method: PaymentMethodKey }) => createOrder({ data: v }),
    onSuccess: (res) => {
      refresh();
      if (!res.ok) return void toast.error(orderMessage(res.code));
      setFlow({ step: "proof", orderId: res.orderId });
    },
    onError: () => toast.error("The order couldn't be started. Try again."),
  });
  const cancelMutation = useMutation({
    mutationFn: (orderId: string) => cancelOrder({ data: { orderId } }),
    onSuccess: () => {
      refresh();
      toast.success("Order canceled");
    },
    onError: () => toast.error("Couldn't cancel the order."),
  });
  const redeemMutation = useMutation({
    mutationFn: (code: string) => redeemCode({ data: { code } }),
    onSuccess: (res: { ok: boolean; code?: string; credits?: number }) => {
      if (res.ok !== true) {
        const messages: Record<string, string> = {
          invalid: "That code isn't valid.",
          expired: "That code has expired.",
          revoked: "That code has been revoked.",
          used_up: "That code has already been fully used.",
          already_redeemed: "You have already redeemed that code.",
          rate_limited: "Too many attempts. Try again in a few minutes.",
          suspended: "Suspended accounts cannot redeem codes.",
        };
        return void toast.error(messages[res.code ?? ""] ?? "The code could not be redeemed.");
      }
      setRedeemInput("");
      refresh();
      toast.success(`${Number(res.credits).toLocaleString()} credits added`);
    },
    onError: () => toast.error("The code could not be redeemed."),
  });

  const now = Date.now();
  const current = billing.data?.subscriptions.find(
    (s) =>
      s.mode === "live" &&
      new Date(s.period_start).getTime() <= now &&
      new Date(s.period_end).getTime() > now,
  );
  const showTestCredits = !!billing.data && (test || billing.data.testBalance > 0);

  return (
    <div>
      <PageHeader
        title="Credits"
        lead={
          hasPack
            ? "One-time credit packs. No expiry or automatic renewal."
            : "Plans, packs and every credit movement."
        }
      />

      {!ready ? (
        <LoadingRows label="Checking your session" rows={1} />
      ) : !user ? (
        <GuestState section="credits" />
      ) : null}

      {(starter || hasPack) && (
        <section
          aria-label="Free outputs and prices"
          className="mb-6 rounded-xl border border-primary/30 bg-primary/5 p-4"
        >
          <h2 className="font-semibold text-primary">
            {!starter
              ? "Credits per output"
              : user
                ? "Free outputs left"
                : "Sign in for 2 free videos and 3 free images"}
          </h2>
          {starter && user && (
            <p className="mt-1 font-mono text-lg tabular-nums">
              {billing.data
                ? `${remaining.video} videos · ${remaining.image} images`
                : billing.isError
                  ? "Unavailable"
                  : "…"}
            </p>
          )}
          {starter && (
            <p className="mt-1 text-sm text-muted-foreground">
              Once per account, across all available models. Free outputs are used first. Each
              additional output costs the rate below.
            </p>
          )}
          <ul className="mt-4 grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
            {catalog.models.map((m) => (
              <li
                key={m.model_key}
                className="flex justify-between gap-3 border-t border-border pt-2"
              >
                <span>
                  {m.label}
                  {!modelReady(m, catalog.ready) && (
                    <span className="block text-xs text-muted-foreground">
                      Currently unavailable
                    </span>
                  )}
                </span>
                <span className="shrink-0 font-mono tabular-nums">{creditLabel(m.credits)}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {test ? (
        <p className="mb-6 flex gap-2.5 rounded-xl border border-warning/30 bg-warning/10 p-3.5 text-sm text-warning">
          <FlaskConical className="mt-0.5 size-4 shrink-0" aria-hidden />
          <span>
            <strong className="font-semibold">Test mode. Don't send any money.</strong> Orders here
            are simulations with a built-in sample receipt. An approved test order adds test
            credits, which can't be used to generate. Nothing renews automatically.
          </span>
        </p>
      ) : (
        <p className="mb-6 flex gap-2.5 rounded-xl border border-border bg-card p-3.5 text-sm text-muted-foreground">
          <Info className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden />
          <span>
            Pay by KBZPay, WavePay or AYA Pay transfer, then send us the transaction ID and a
            screenshot. An operator checks each transfer before credits are added. Nothing renews
            automatically.
          </span>
        </p>
      )}

      {user ? (
        <div className={`mb-8 grid gap-3 ${showTestCredits ? "sm:grid-cols-3" : "sm:grid-cols-2"}`}>
          <div className="rounded-xl border border-border bg-card p-4">
            <p className="text-xs uppercase tracking-wide text-muted-foreground">Balance</p>
            <p className="mt-1 font-mono text-3xl font-semibold tabular-nums text-primary">
              {billing.data ? billing.data.balance.toLocaleString() : "…"}
            </p>
            <p className="text-xs text-muted-foreground">credits</p>
          </div>
          {showTestCredits ? (
            <div className="rounded-xl border border-dashed border-warning/40 bg-card p-4">
              <p className="text-xs uppercase tracking-wide text-muted-foreground">Test credits</p>
              <p className="mt-1 font-mono text-3xl font-semibold tabular-nums text-warning">
                {billing.data.testBalance.toLocaleString()}
              </p>
              <p className="text-xs text-muted-foreground">from test orders · can't be spent</p>
            </div>
          ) : null}
          {hasPack && !current ? (
            <div className="rounded-xl border border-border bg-card p-4">
              <p className="text-xs uppercase tracking-wide text-muted-foreground">
                Purchased credits
              </p>
              <p className="mt-1 text-lg font-medium">No expiry</p>
              <p className="text-xs text-muted-foreground">Use your balance at any time.</p>
            </div>
          ) : (
            <div className="rounded-xl border border-border bg-card p-4">
              <p className="text-xs uppercase tracking-wide text-muted-foreground">
                Current period
              </p>
              {current ? (
                <>
                  <p className="mt-1 text-lg font-medium">{current.plan_name}</p>
                  <p className="text-xs text-muted-foreground">
                    Ends{" "}
                    {new Date(current.period_end).toLocaleDateString(undefined, {
                      day: "numeric",
                      month: "long",
                      year: "numeric",
                    })}{" "}
                    · does not renew
                  </p>
                </>
              ) : (
                <p className="mt-1 text-sm text-muted-foreground">
                  {billing.isPending ? "…" : "No active subscription period"}
                </p>
              )}
            </div>
          )}
        </div>
      ) : null}

      {user ? (
        <section
          aria-labelledby="redeem-heading"
          className="mb-8 rounded-xl border border-border bg-card p-4"
        >
          <h2 id="redeem-heading" className="text-base font-semibold tracking-tight">
            Redeem a code
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Paste a code from Messenger, Telegram or a promotion to add credits to your balance.
          </p>
          <form
            className="mt-3 flex flex-col gap-2 sm:flex-row"
            onSubmit={(e) => {
              e.preventDefault();
              if (redeemInput.trim()) redeemMutation.mutate(redeemInput.trim());
            }}
          >
            <Label htmlFor="redeem-code" className="sr-only">
              Redeem code
            </Label>
            <Input
              id="redeem-code"
              className="min-h-10 font-mono uppercase"
              value={redeemInput}
              onChange={(e) => setRedeemInput(e.target.value.toUpperCase())}
              placeholder="SF-XXXX-XXXX"
              autoComplete="off"
              maxLength={30}
            />
            <Button
              className="min-h-10 sm:shrink-0"
              type="submit"
              disabled={!redeemInput.trim() || redeemMutation.isPending}
            >
              {redeemMutation.isPending ? "Redeeming…" : "Redeem code"}
            </Button>
          </form>
        </section>
      ) : null}

      {(["subscription", "pack"] as const)
        .filter((kind) => catalog.plans.some((p) => p.kind === kind))
        .map((kind) => (
          <section key={kind} aria-labelledby={`${kind}-heading`} className="mb-8">
            <h2 id={`${kind}-heading`} className="mb-3 text-base font-semibold tracking-tight">
              {kind === "subscription" ? "30-day subscriptions" : "Credit packs"}
            </h2>
            <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {catalog.plans
                .filter((p) => p.kind === kind)
                .map((p) => {
                  const example = !p.price_mmk_confirmed;
                  return (
                    <li
                      key={p.id}
                      className="flex flex-col rounded-xl border border-border bg-card p-4"
                    >
                      <h3 className="text-sm font-medium">{p.name}</h3>
                      <p className="mt-2 font-mono text-2xl font-semibold tabular-nums">
                        {p.credits.toLocaleString()}{" "}
                        <span className="text-sm font-normal text-muted-foreground">credits</span>
                      </p>
                      <p className="mt-1 text-sm">
                        {p.price_mmk > 0 ? formatMmk(p.price_mmk) : "Price not set"}
                        {p.period_days ? ` / ${p.period_days} days` : ""}{" "}
                        {example && p.price_mmk > 0 ? (
                          <span className="rounded bg-secondary px-1.5 py-0.5 text-[11px] text-muted-foreground">
                            example price
                          </span>
                        ) : null}
                      </p>
                      <p className="mt-2 flex-1 text-xs text-muted-foreground">{p.blurb}</p>
                      {user ? (
                        <div className="mt-4 space-y-2">
                          <Button
                            className="w-full"
                            variant="outline"
                            disabled={p.price_mmk <= 0}
                            onClick={() => {
                              setMethod("");
                              setFlow({ step: "method", planId: p.id });
                            }}
                          >
                            {test ? "Try a test order" : "Buy by transfer"}
                          </Button>
                          {chatPurchase.enabled && kind === "pack" ? (
                            <div className="grid grid-cols-2 gap-2">
                              {chatPurchase.messenger ? (
                                <Button asChild className="min-h-10" size="sm" variant="secondary">
                                  <a href={chatPurchase.messenger} target="_blank" rel="noreferrer">
                                    <MessageCircle aria-hidden /> Messenger
                                  </a>
                                </Button>
                              ) : null}
                              {chatPurchase.telegram ? (
                                <Button asChild className="min-h-10" size="sm" variant="secondary">
                                  <a href={chatPurchase.telegram} target="_blank" rel="noreferrer">
                                    <Send aria-hidden /> Telegram
                                  </a>
                                </Button>
                              ) : null}
                            </div>
                          ) : null}
                        </div>
                      ) : (
                        <Button asChild className="mt-4" variant="outline">
                          <Link to="/auth">Sign in to order</Link>
                        </Button>
                      )}
                    </li>
                  );
                })}
            </ul>
          </section>
        ))}

      {user ? (
        billing.isPending ? (
          <LoadingRows label="Loading your credit history" rows={3} />
        ) : billing.isError ? (
          <div role="alert" className="rounded-xl border border-destructive/30 p-6 text-sm">
            Your credit history couldn't be loaded.{" "}
            <button
              className="focus-ring rounded underline underline-offset-4"
              onClick={() => void billing.refetch()}
            >
              Try again
            </button>
          </div>
        ) : (
          <>
            <section aria-labelledby="orders-heading" className="mb-8">
              <h2 id="orders-heading" className="mb-3 text-base font-semibold tracking-tight">
                Your orders
              </h2>
              {billing.data.orders.length === 0 ? (
                <p className="rounded-xl border border-dashed border-border p-5 text-sm text-muted-foreground">
                  No orders yet.
                </p>
              ) : (
                <ul className="divide-y divide-border rounded-xl border border-border bg-card">
                  {billing.data.orders.map((o) => {
                    const pending = o.status === "pending";
                    const hasProof = o.proof_uploaded_at !== null;
                    return (
                      <li key={o.id} className="p-3.5" data-testid="order-row">
                        <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-3">
                          <div className="min-w-0">
                            <p className="text-sm font-medium">
                              {o.plan_name} · {o.credits.toLocaleString()} credits{" "}
                              {o.mode === "test" ? <TestTag /> : null}
                            </p>
                            <p className="text-xs text-muted-foreground">
                              {o.method
                                ? `${formatMmk(o.amount_mmk)} · ${METHOD_LABEL[o.method] ?? o.method}`
                                : "Older order"}{" "}
                              · {timeAgo(o.created_at)}
                            </p>
                            {o.payer_reference ? (
                              <p className="truncate font-mono text-xs text-muted-foreground">
                                ID {o.payer_reference}
                              </p>
                            ) : null}
                          </div>
                          <StatusPill
                            status={o.status}
                            label={pending ? (hasProof ? "in review" : "needs proof") : o.status}
                          />
                        </div>
                        {o.status === "rejected" && o.review_note ? (
                          <p className="mt-2 rounded-lg bg-destructive/10 p-2.5 text-xs text-destructive">
                            Reason: {o.review_note}
                          </p>
                        ) : null}
                        {o.status === "approved" ? (
                          <p className="mt-2 text-xs text-muted-foreground">
                            {o.mode === "test" ? "Test credits added." : "Credits added."}
                          </p>
                        ) : null}
                        {pending || hasProof ? (
                          <div className="mt-2.5 flex flex-wrap gap-2">
                            {pending && o.method ? (
                              <Button
                                size="sm"
                                variant={hasProof ? "outline" : "default"}
                                onClick={() => setFlow({ step: "proof", orderId: o.id })}
                              >
                                {hasProof ? "Replace proof" : "Add proof"}
                              </Button>
                            ) : null}
                            {hasProof ? (
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() => setViewProof(o.id)}
                              >
                                View receipt
                              </Button>
                            ) : null}
                            {pending ? (
                              <Button
                                size="sm"
                                variant="ghost"
                                disabled={cancelMutation.isPending}
                                onClick={() => cancelMutation.mutate(o.id)}
                              >
                                Cancel order
                              </Button>
                            ) : null}
                          </div>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>

            <section aria-labelledby="ledger-heading">
              <h2 id="ledger-heading" className="mb-3 text-base font-semibold tracking-tight">
                Credit history
              </h2>
              {billing.data.ledger.length === 0 ? (
                <p className="rounded-xl border border-dashed border-border p-5 text-sm text-muted-foreground">
                  No credit movements yet.
                </p>
              ) : (
                <ul className="divide-y divide-border rounded-xl border border-border bg-card">
                  {billing.data.ledger.map((l) => (
                    <li
                      key={l.id}
                      className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 p-3.5"
                    >
                      <div className="min-w-0">
                        <p className="truncate text-sm">
                          {l.note.startsWith("Free ") && l.kind === "settle"
                            ? "Used"
                            : (LEDGER_LABEL[l.kind] ?? l.kind)}{" "}
                          · <span className="text-muted-foreground">{l.note}</span>
                        </p>
                        <p className="text-xs text-muted-foreground">
                          {timeAgo(l.created_at)} {l.mode === "test" ? <TestTag /> : null}
                        </p>
                      </div>
                      <div className="text-right font-mono text-sm tabular-nums">
                        <p
                          className={
                            l.mode === "test"
                              ? "text-warning"
                              : l.delta > 0
                                ? "text-primary"
                                : l.delta < 0
                                  ? "text-foreground"
                                  : "text-muted-foreground"
                          }
                        >
                          {l.delta > 0 ? "+" : ""}
                          {l.delta.toLocaleString()}
                        </p>
                        <p className="text-xs text-muted-foreground">
                          {l.balance_after.toLocaleString()}
                        </p>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </>
        )
      ) : null}

      <Dialog open={flow?.step === "method"} onOpenChange={(o) => !o && setFlow(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {test ? "Test order" : "Order"}: {plan?.name}
            </DialogTitle>
            <DialogDescription>
              {plan
                ? `${plan.credits.toLocaleString()} credits${plan.period_days ? ` · one ${plan.period_days}-day period, no renewal` : ""}`
                : ""}
            </DialogDescription>
          </DialogHeader>
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              if (plan && method) orderMutation.mutate({ planId: plan.id, method });
            }}
          >
            <fieldset>
              <legend className="mb-2 text-sm font-medium">How will you pay?</legend>
              <RadioGroup
                value={method}
                onValueChange={(v) => setMethod(isPaymentMethod(v) ? v : "")}
                className="grid gap-2"
              >
                {catalog.payments.methods.map((m) => (
                  <Label
                    key={m.key}
                    htmlFor={`method-${m.key}`}
                    className={`flex items-center gap-3 rounded-lg border border-border p-3 ${m.available ? "cursor-pointer has-[:checked]:border-primary" : "opacity-50"}`}
                  >
                    <RadioGroupItem id={`method-${m.key}`} value={m.key} disabled={!m.available} />
                    <span className="text-sm font-medium">{m.label}</span>
                    {!m.available ? (
                      <span className="ml-auto text-xs text-muted-foreground">not available</span>
                    ) : null}
                  </Label>
                ))}
              </RadioGroup>
            </fieldset>
            <div className="rounded-lg bg-secondary p-3">
              <p className="text-xs text-muted-foreground">
                {test ? "Simulated amount" : "Amount to transfer"}
              </p>
              <p className="font-mono text-xl font-semibold tabular-nums">
                {plan ? formatMmk(plan.price_mmk) : ""}
              </p>
            </div>
            <DialogFooter>
              <Button type="submit" disabled={!method || orderMutation.isPending}>
                {orderMutation.isPending ? "Starting…" : "Continue"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={flow?.step === "proof"} onOpenChange={(o) => !o && setFlow(null)}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto">
          {flow?.step === "proof" ? (
            <ProofStep
              key={flow.orderId}
              orderId={flow.orderId}
              onDone={() => {
                setFlow(null);
                refresh();
              }}
            />
          ) : null}
        </DialogContent>
      </Dialog>

      <ProofDialog
        orderId={viewProof}
        onClose={() => setViewProof(null)}
        load={(orderId) => proofLink({ data: { orderId } })}
      />
    </div>
  );
}

function sampleReference(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(4));
  return `TEST-${[...bytes]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("")
    .toUpperCase()}`;
}

function ProofStep({ orderId, onDone }: { orderId: string; onDone: () => void }) {
  const instructions = useServerFn(getOrderInstructions);
  const submitProof = useServerFn(submitProofFn);
  const info = useQuery({
    queryKey: ["order-instructions", orderId],
    queryFn: () => instructions({ data: { orderId } }),
    staleTime: 0,
  });
  const [reference, setReference] = useState<string | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [fileError, setFileError] = useState("");
  const [sample] = useState(sampleReference);

  const submit = useMutation({
    mutationFn: (v: { reference: string; file: File }) => {
      const form = new FormData();
      form.set("orderId", orderId);
      form.set("reference", v.reference);
      form.set("file", v.file);
      return submitProof({ data: form });
    },
    onSuccess: (res) => {
      if (!res.ok) return void toast.error(orderMessage(res.code));
      toast.success("Sent. An operator will review it.");
      onDone();
    },
    onError: () => toast.error("The proof couldn't be sent. Nothing was changed."),
  });

  if (info.isPending) {
    return (
      <>
        <DialogHeader>
          <DialogTitle>Loading order</DialogTitle>
          <DialogDescription>Getting the exact amount.</DialogDescription>
        </DialogHeader>
        <LoadingRows label="Loading order" rows={2} />
      </>
    );
  }
  if (info.isError || !info.data) {
    return (
      <DialogHeader>
        <DialogTitle>This order couldn't be opened</DialogTitle>
        <DialogDescription>
          Close this and open the order again from "Your orders".
        </DialogDescription>
      </DialogHeader>
    );
  }
  const o = info.data;
  const test = o.mode === "test";
  const ref = reference ?? (test ? sample : (o.reference ?? ""));
  const blocked = !test && !o.recipient;

  async function pick(f: File | null) {
    setFile(null);
    setFileError("");
    if (!f) return;
    if (f.size > MAX_PROOF_BYTES) return setFileError("That image is larger than 5 MB.");
    const head = new Uint8Array(await f.slice(0, 16).arrayBuffer());
    if (!sniffImageType(head)) return setFileError("Pick a JPEG, PNG or WebP image.");
    setFile(f);
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>
          {test ? "Test order" : "Pay"}: {o.planName}
        </DialogTitle>
        <DialogDescription>
          {o.credits.toLocaleString()} credits · {o.methodLabel}
        </DialogDescription>
      </DialogHeader>

      <div className="rounded-lg bg-secondary p-3">
        <p className="text-xs text-muted-foreground">
          {test ? "Simulated amount" : "Transfer exactly"}
        </p>
        <div className="flex items-center justify-between gap-2">
          <p className="font-mono text-2xl font-semibold tabular-nums" data-testid="order-amount">
            {formatMmk(o.amountMmk)}
          </p>
          {!test ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => void copy(String(o.amountMmk), "Amount")}
            >
              <Copy aria-hidden /> Copy
            </Button>
          ) : null}
        </div>
      </div>

      {test ? (
        <p className="flex gap-2.5 rounded-lg border border-warning/30 bg-warning/10 p-3 text-sm text-warning">
          <FlaskConical className="mt-0.5 size-4 shrink-0" aria-hidden />
          <span>
            This is a simulation. No recipient is shown and no money should be sent. A sample
            transaction ID and a built-in sample receipt are used instead of real ones.
          </span>
        </p>
      ) : o.recipient ? (
        <div className="rounded-lg border border-border p-3">
          <p className="text-xs text-muted-foreground">Send to this {o.methodLabel} account</p>
          <p className="mt-1 text-sm font-medium">{o.recipient.name}</p>
          <div className="mt-1 flex items-center justify-between gap-2">
            <p className="font-mono text-lg tabular-nums">{o.recipient.number}</p>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => void copy(o.recipient?.number ?? "", "Number")}
            >
              <Copy aria-hidden /> Copy
            </Button>
          </div>
          <ol className="mt-3 list-decimal space-y-1 pl-5 text-xs text-muted-foreground">
            <li>
              Open {o.methodLabel} and send exactly {formatMmk(o.amountMmk)} to this number.
            </li>
            <li>Check that the account name matches before you confirm.</li>
            <li>Enter the transaction ID from your receipt and attach a screenshot below.</li>
          </ol>
        </div>
      ) : (
        <p
          role="alert"
          className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm"
        >
          {o.methodLabel} isn't accepting transfers right now, so no account is shown. Don't send
          money. Cancel this order and pick another method.
        </p>
      )}

      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          const proof = test
            ? new File([sampleReceiptBytes()], "sample-receipt.png", { type: "image/png" })
            : file;
          if (proof) submit.mutate({ reference: ref, file: proof });
        }}
      >
        <div className="space-y-1.5">
          <Label htmlFor="order-ref">Transaction ID</Label>
          <Input
            id="order-ref"
            maxLength={60}
            autoComplete="off"
            className="font-mono"
            value={ref}
            onChange={(e) => setReference(e.target.value)}
            placeholder={test ? "" : "From your transfer receipt"}
          />
          <p className="text-xs text-muted-foreground">
            {test
              ? "A made-up sample. You can change it; it must not be a real one."
              : "6 to 40 letters or digits. Each ID can be used once."}
          </p>
        </div>
        {test ? (
          <div className="space-y-1.5">
            <p className="text-sm font-medium">Receipt</p>
            <img
              src={`data:image/png;base64,${SAMPLE_RECEIPT_BASE64}`}
              alt="Built-in sample receipt, not a real transfer"
              className="w-full max-w-60 rounded-lg border border-border"
            />
            <p className="text-xs text-muted-foreground">
              Built-in sample. Real screenshots aren't accepted in test mode.
            </p>
          </div>
        ) : (
          <div className="space-y-1.5">
            <Label htmlFor="order-proof">Receipt screenshot</Label>
            <Input
              id="order-proof"
              type="file"
              accept={PROOF_ACCEPT}
              disabled={blocked}
              aria-describedby="order-proof-hint"
              onChange={(e) => void pick(e.target.files?.[0] ?? null)}
            />
            <p
              id="order-proof-hint"
              className={`text-xs ${fileError ? "text-destructive" : "text-muted-foreground"}`}
              role={fileError ? "alert" : undefined}
            >
              {fileError ||
                "JPEG, PNG or WebP, up to 5 MB. Kept private: only you and our operators can open it."}
            </p>
          </div>
        )}
        <DialogFooter>
          <Button
            type="submit"
            disabled={blocked || submit.isPending || !referenceOk(ref) || (!test && !file)}
          >
            {submit.isPending
              ? "Sending…"
              : o.hasProof
                ? "Replace and send for review"
                : "Send for review"}
          </Button>
        </DialogFooter>
      </form>
    </>
  );
}
