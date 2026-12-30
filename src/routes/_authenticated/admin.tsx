import { useMutation, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, redirect } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { FlaskConical } from "lucide-react";
import { useState, type ReactNode } from "react";
import { toast } from "sonner";
import { z } from "zod";
import { ApiKeysPanel } from "@/components/api-keys-panel";
import { Muse2ApiPanel } from "@/components/muse2api-panel";
import { EditorLlmPanel } from "@/components/editor-llm-panel";
import { AdminCodes } from "@/components/admin-codes";
import { AdminPremiumPricing } from "@/components/admin-premium-pricing";
import { AdminUsers } from "@/components/admin-users";
import { ProofImage } from "@/components/proof-dialog";
import { LoadingRows, PageHeader, RouteError, StatusPill, timeAgo } from "@/components/states";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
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
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useAuth } from "@/hooks/use-auth";
import {
  checkSandboxFn,
  getOrderProofLink,
  resolveJobFn,
  reviewOrderFn,
  runWorkerFn,
  savePaymentMethodFn,
  saveSandboxFn,
  setPaymentsModeFn,
  setSandboxStatusFn,
  updateModelFn,
  updatePlanFn,
  updateSettingsFn,
  updateChatPurchaseSettingsFn,
} from "@/lib/admin.functions";
import { DEFAULT_VIDEO_RATES, isPerSecondVideoModel, type VideoRates } from "@/lib/catalog";
import { formatMmk, isPaymentMethod, METHOD_LABEL, type PaymentMethodKey } from "@/lib/payments";
import { accountQuery, dashboardQuery } from "@/lib/queries";

const TABS = [
  "orders",
  "jobs",
  "sandboxes",
  "payments",
  "pricing",
  "users",
  "codes",
  "api-keys",
  "settings",
];

export const Route = createFileRoute("/_authenticated/admin")({
  // /admin?tab=api-keys opens a tab directly. Only the tab name is ever in the address.
  validateSearch: z.object({ tab: z.string().optional() }),
  head: () => ({
    meta: [
      { title: "Operations · Scene Flow" },
      {
        name: "description",
        content: "Operator dashboard for payments, generation settings and API key status.",
      },
      { property: "og:title", content: "Operations · Scene Flow" },
      {
        property: "og:description",
        content: "Operator dashboard for payments, generation settings and API key status.",
      },
      { property: "og:type", content: "website" },
      { name: "robots", content: "noindex" },
    ],
  }),
  beforeLoad: async ({ context }) => {
    const account = await context.queryClient.fetchQuery(accountQuery);
    if (!account.isAdmin) throw redirect({ to: "/" });
  },
  loader: ({ context }) => context.queryClient.ensureQueryData(dashboardQuery),
  pendingComponent: () => <LoadingRows label="Loading operations" />,
  errorComponent: RouteError,
  notFoundComponent: () => <p className="text-sm text-muted-foreground">Not found.</p>,
  component: Admin,
});

const REVIEW_ERRORS: Record<string, string> = {
  self_review: "You can't review your own order. Another operator has to.",
  not_pending: "This order was already reviewed.",
  forbidden: "Operator role required.",
  proof_required: "Wait for the customer to upload a receipt before approving.",
  note_required: "Write the reason for rejecting, so the customer can see it.",
  legacy_order: "This older order can only be rejected.",
};
const BLOCKERS: Record<string, string> = {
  no_method: "Add a recipient name and number to KBZPay, WavePay or AYA Pay and switch it on.",
  no_plan: "Make at least one plan available.",
  unconfirmed_price: "Set and confirm the MMK price of every available plan.",
};
const METHOD_ERRORS: Record<string, string> = {
  incomplete: "A method needs both an account name and a number before it can be switched on.",
  bad_number: "The number can only have digits, spaces, + and -, 6 to 20 characters.",
  bad_name: "The account name is too long.",
  live_requires:
    "Live payments are on and need this method. Switch payments back to test mode first.",
};
type PendingOrder = {
  id: string;
  user_id: string;
  user_email: string;
  plan_name: string;
  credits: number;
  mode: string;
  method: string | null;
  amount_mmk: number;
  payer_reference: string | null;
  proof_uploaded_at: string | null;
  created_at: string;
};

function ModeTag({ mode }: { mode: string }) {
  return mode === "test" ? (
    <span className="rounded bg-warning/15 px-1.5 py-0.5 text-[11px] font-medium text-warning">
      test
    </span>
  ) : (
    <span className="rounded bg-primary/15 px-1.5 py-0.5 text-[11px] font-medium text-primary">
      live
    </span>
  );
}

function Card({
  title,
  children,
  aside,
}: {
  title: string;
  children: ReactNode;
  aside?: ReactNode;
}) {
  return (
    <section className="rounded-xl border border-border bg-card p-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">{title}</h2>
        {aside}
      </div>
      {children}
    </section>
  );
}

function Stat({ label, value, warn }: { label: string; value: string; warn?: boolean }) {
  return (
    <div className="rounded-xl border border-border bg-card p-3.5">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p
        className={`mt-1 font-mono text-xl font-semibold tabular-nums ${warn ? "text-destructive" : ""}`}
      >
        {value}
      </p>
    </div>
  );
}

function Admin() {
  const { data } = useSuspenseQuery({ ...dashboardQuery, refetchInterval: 20_000 });
  const { user } = useAuth();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const tab = search.tab && TABS.includes(search.tab) ? search.tab : "orders";
  const queryClient = useQueryClient();
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ["admin"] });
    void queryClient.invalidateQueries({ queryKey: ["catalog"] });
  };
  const fail = () => toast.error("That didn't go through. Nothing was changed.");

  const reviewOrder = useServerFn(reviewOrderFn);
  const saveSandbox = useServerFn(saveSandboxFn);
  const setStatus = useServerFn(setSandboxStatusFn);
  const checkSandbox = useServerFn(checkSandboxFn);
  const updateSettings = useServerFn(updateSettingsFn);
  const updateModel = useServerFn(updateModelFn);
  const updatePlan = useServerFn(updatePlanFn);
  const resolveJob = useServerFn(resolveJobFn);
  const runWorker = useServerFn(runWorkerFn);

  const savePaymentMethod = useServerFn(savePaymentMethodFn);
  const setPaymentsMode = useServerFn(setPaymentsModeFn);
  const updateChatPurchase = useServerFn(updateChatPurchaseSettingsFn);
  const orderProof = useServerFn(getOrderProofLink);
  const [reviewId, setReviewId] = useState<string | null>(null);

  const review = useMutation({
    mutationFn: (v: { orderId: string; approve: boolean; note: string }) =>
      reviewOrder({ data: v }),
    onSuccess: (res, v) => {
      if (res.ok) {
        toast.success(v.approve ? "Approved. Credits added once." : "Rejected");
        setReviewId(null);
      } else toast.error(REVIEW_ERRORS[res.code] ?? "Couldn't review this order");
      refresh();
    },
    onError: fail,
  });
  const settings = useMutation({
    mutationFn: (patch: Record<string, boolean | number>) => updateSettings({ data: patch }),
    onSuccess: () => {
      toast.success("Saved");
      refresh();
    },
    onError: fail,
  });
  const sandboxStatus = useMutation({
    mutationFn: (v: { id: string; status: "active" | "draining" | "offline" }) =>
      setStatus({ data: v }),
    onSuccess: () => {
      toast.success("Sandbox updated");
      refresh();
    },
    onError: fail,
  });
  const sandboxCheck = useMutation({
    mutationFn: (id: string) => checkSandbox({ data: { id } }),
    onSuccess: () => {
      toast.success("Health check done");
      refresh();
    },
    onError: fail,
  });
  const sandboxSave = useMutation({
    mutationFn: (v: {
      alias: string;
      envKey: string;
      maxConcurrency: number;
      dailyJobBudget: number | null;
      id?: string;
    }) => saveSandbox({ data: { ...v, notes: "" } }),
    onSuccess: (res) => {
      if (res.ok) toast.success("Sandbox saved");
      else toast.error(res.message);
      refresh();
    },
    onError: () =>
      toast.error(
        "Check the alias (lowercase letters, digits, dashes) and env key (capitals, digits, underscores).",
      ),
  });
  const model = useMutation({
    mutationFn: (v: {
      modelKey: string;
      active: boolean;
      credits?: number;
      videoRates?: VideoRates;
    }) => updateModel({ data: v }),
    onSuccess: () => {
      toast.success("Price saved");
      refresh();
    },
    onError: () => toast.error("Price not saved. Check your connection and try again."),
  });
  const plan = useMutation({
    mutationFn: (v: {
      id: string;
      credits: number;
      priceMmk: number;
      confirmed: boolean;
      active: boolean;
    }) => updatePlan({ data: v }),
    onSuccess: (res) => {
      if (res.ok) toast.success("Plan saved");
      else toast.error(res.message);
      refresh();
    },
    onError: fail,
  });
  const payMethod = useMutation({
    mutationFn: (v: {
      key: PaymentMethodKey;
      accountName: string;
      accountNumber: string;
      enabled: boolean;
    }) => savePaymentMethod({ data: v }),
    onSuccess: (res) => {
      if (res.ok) toast.success("Payment method saved");
      else toast.error(METHOD_ERRORS[res.code] ?? "Couldn't save this method");
      refresh();
    },
    onError: () => toast.error("Check the account name and number, then try again."),
  });
  const payMode = useMutation({
    mutationFn: (mode: "test" | "live") => setPaymentsMode({ data: { mode } }),
    onSuccess: (res, mode) => {
      if (res.ok) toast.success(mode === "live" ? "Live payments are on" : "Back in test mode");
      else toast.error("Live payments aren't ready yet. See the list.");
      refresh();
    },
    onError: fail,
  });
  const chatPurchase = useMutation({
    mutationFn: (v: { enabled: boolean; telegram: string; messenger: string }) =>
      updateChatPurchase({ data: v }),
    onSuccess: (res: { ok?: boolean }) => {
      if (res.ok === false) toast.error("Chat purchase settings could not be saved");
      else {
        toast.success("Chat purchase settings saved");
        refresh();
      }
    },
    onError: fail,
  });
  const reviewing = data.pendingOrders.find((o) => o.id === reviewId);
  const job = useMutation({
    mutationFn: (v: { jobId: string; action: "refund" | "recheck" }) => resolveJob({ data: v }),
    onSuccess: (res) => {
      if (res.ok) toast.success("Done");
      else toast.error(res.message);
      refresh();
    },
    onError: fail,
  });
  const worker = useMutation({
    mutationFn: () => runWorker(),
    onSuccess: (r) => {
      toast.success(`Worker pass: ${r.claimed} job(s) picked up, ${r.recovered} recovered`);
      refresh();
    },
    onError: fail,
  });

  const stats = data.stats;
  const s = data.settings;
  const [newSb, setNewSb] = useState({ alias: "", envKey: "", maxConcurrency: "1", budget: "" });

  return (
    <div>
      <PageHeader
        title="Operations"
        lead="Visible to operators only."
        action={
          <Button variant="outline" disabled={worker.isPending} onClick={() => worker.mutate()}>
            {worker.isPending ? "Running…" : "Run worker now"}
          </Button>
        }
      />

      <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Orders to review" value={String(data.pendingOrders.length)} />
        <Stat
          label="Jobs held for review"
          value={String(data.reviewJobs.length)}
          warn={data.reviewJobs.length > 0}
        />
        <Stat label="Jobs in last 24 h" value={stats.jobs24h.toLocaleString()} />
        <Stat
          label="Ledger vs wallets drift"
          value={stats.ledgerDrift.toLocaleString()}
          warn={stats.ledgerDrift !== 0}
        />
      </div>

      <Tabs
        value={tab}
        onValueChange={(v) => void navigate({ to: ".", search: { tab: v }, replace: true })}
      >
        <TabsList className="mb-4 h-auto w-full flex-wrap justify-start">
          <TabsTrigger value="orders">Orders</TabsTrigger>
          <TabsTrigger value="jobs">Jobs</TabsTrigger>
          <TabsTrigger value="sandboxes">Video sandboxes</TabsTrigger>
          <TabsTrigger value="payments">Payments</TabsTrigger>
          <TabsTrigger value="pricing">Pricing</TabsTrigger>
          <TabsTrigger value="users">Users</TabsTrigger>
          <TabsTrigger value="codes">Redeem codes</TabsTrigger>
          <TabsTrigger value="api-keys">API Keys</TabsTrigger>
          <TabsTrigger value="settings">Switches</TabsTrigger>
        </TabsList>

        <TabsContent value="orders" className="space-y-4">
          <Card
            title="Waiting for review"
            aside={
              <span className="text-xs text-muted-foreground">
                Check your own wallet statement before approving
              </span>
            }
          >
            {data.pendingOrders.length === 0 ? (
              <p className="text-sm text-muted-foreground">No orders are waiting.</p>
            ) : (
              <ul className="divide-y divide-border">
                {data.pendingOrders.map((o) => (
                  <li
                    key={o.id}
                    className="grid gap-2 py-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center"
                    data-testid="pending-order"
                  >
                    <div className="min-w-0">
                      <p className="text-sm font-medium">
                        {o.method ? formatMmk(o.amount_mmk) : "Older order"} ·{" "}
                        {o.method ? (METHOD_LABEL[o.method] ?? o.method) : "no method"}{" "}
                        <ModeTag mode={o.mode} />
                      </p>
                      <p className="truncate text-xs text-muted-foreground">
                        {o.plan_name} · {o.credits.toLocaleString()} credits ·{" "}
                        {o.user_email || o.user_id} · {timeAgo(o.created_at)}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <StatusPill
                        status={o.proof_uploaded_at ? "pending" : "canceled"}
                        label={o.proof_uploaded_at ? "receipt sent" : "no receipt yet"}
                      />
                      <Button size="sm" variant="outline" onClick={() => setReviewId(o.id)}>
                        Review
                      </Button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Card>
          <Card title="Recently reviewed">
            {data.reviewedOrders.length === 0 ? (
              <p className="text-sm text-muted-foreground">Nothing reviewed yet.</p>
            ) : (
              <ul className="divide-y divide-border">
                {data.reviewedOrders.map((o) => (
                  <li
                    key={o.id}
                    className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 py-2.5"
                  >
                    <div className="min-w-0">
                      <p className="truncate text-sm">
                        {o.method
                          ? `${formatMmk(o.amount_mmk)} · ${METHOD_LABEL[o.method] ?? o.method} · `
                          : ""}
                        {o.plan_name} <ModeTag mode={o.mode} />
                      </p>
                      <p className="truncate text-xs text-muted-foreground">
                        {o.user_email || o.user_id}
                        {o.review_note ? ` · “${o.review_note}”` : ""}
                      </p>
                    </div>
                    <StatusPill status={o.status} />
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </TabsContent>

        <TabsContent value="jobs" className="space-y-4">
          <Card
            title="Held for review"
            aside={
              <span className="text-xs text-muted-foreground">Never resent automatically</span>
            }
          >
            {data.reviewJobs.length === 0 ? (
              <p className="text-sm text-muted-foreground">No jobs are held.</p>
            ) : (
              <ul className="divide-y divide-border">
                {data.reviewJobs.map((j) => (
                  <li
                    key={j.id}
                    className="grid gap-2 py-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center"
                  >
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium">
                        {j.model_label} · {j.credits === 0 ? "Free" : j.credits + " cr"} ·{" "}
                        {j.error_code}
                      </p>
                      <p className="text-xs text-muted-foreground">{j.error_message}</p>
                      <p className="truncate font-mono text-[11px] text-muted-foreground">
                        {j.id}
                        {j.provider_job_id ? ` · provider ${j.provider_job_id}` : ""}
                      </p>
                    </div>
                    <div className="flex gap-2">
                      {j.provider_job_id ? (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={job.isPending}
                          onClick={() => job.mutate({ jobId: j.id, action: "recheck" })}
                        >
                          Check provider again
                        </Button>
                      ) : null}
                      <Button
                        size="sm"
                        disabled={job.isPending}
                        onClick={() => job.mutate({ jobId: j.id, action: "refund" })}
                      >
                        {j.credits === 0 ? "Return free output" : "Return credits"}
                      </Button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Card>
          <Card title="By status">
            <div className="flex flex-wrap gap-2">
              {stats.byStatus.length === 0 ? (
                <p className="text-sm text-muted-foreground">No jobs yet.</p>
              ) : (
                stats.byStatus.map((b) => (
                  <StatusPill key={b.status} status={b.status} label={`${b.status}: ${b.count}`} />
                ))
              )}
            </div>
          </Card>
          <Card title="Latest jobs">
            {data.recentJobs.length === 0 ? (
              <p className="text-sm text-muted-foreground">No jobs yet.</p>
            ) : (
              <ul className="divide-y divide-border">
                {data.recentJobs.map((j) => (
                  <li
                    key={j.id}
                    className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 py-2.5"
                  >
                    <p className="truncate text-sm">
                      {j.model_label}{" "}
                      <span className="text-muted-foreground">
                        · {j.credits} cr · {timeAgo(j.created_at)}
                        {j.error_code ? ` · ${j.error_code}` : ""}
                      </span>
                    </p>
                    <StatusPill status={j.status} />
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </TabsContent>

        <TabsContent value="sandboxes" className="space-y-4">
          <Card
            title="Registered sandboxes"
            aside={
              <span className="text-xs text-muted-foreground">
                Addresses and keys live in server settings, never here
              </span>
            }
          >
            {data.sandboxes.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                No sandboxes registered. Video stays off until one is active and healthy.
              </p>
            ) : (
              <ul className="divide-y divide-border">
                {data.sandboxes.map((sb) => (
                  <li key={sb.id} className="py-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-sm font-medium">{sb.alias}</span>
                      <StatusPill
                        status={
                          sb.status === "active"
                            ? "succeeded"
                            : sb.status === "draining"
                              ? "pending"
                              : "canceled"
                        }
                        label={sb.status}
                      />
                      <StatusPill
                        status={
                          sb.health === "healthy"
                            ? "succeeded"
                            : sb.health === "unhealthy"
                              ? "failed"
                              : "canceled"
                        }
                        label={sb.health}
                      />
                      {!sb.configured ? (
                        <StatusPill status="failed" label="server settings missing" />
                      ) : null}
                    </div>
                    <p className="mt-1 text-xs text-muted-foreground">
                      Load {sb.live}/{sb.max_concurrency} · daily budget{" "}
                      {sb.daily_job_budget ?? "none"} · env key {sb.env_key} · last check{" "}
                      {sb.last_heartbeat_at ? timeAgo(sb.last_heartbeat_at) : "never"}
                      {sb.models.length ? ` · models: ${sb.models.join(", ")}` : ""}
                    </p>
                    {sb.last_error ? (
                      <p className="mt-1 text-xs text-destructive">
                        {sb.last_error} ({sb.consecutive_failures} in a row)
                      </p>
                    ) : null}
                    <div className="mt-2 flex flex-wrap gap-2">
                      {(["active", "draining", "offline"] as const)
                        .filter((st) => st !== sb.status)
                        .map((st) => (
                          <Button
                            key={st}
                            size="sm"
                            variant="outline"
                            disabled={sandboxStatus.isPending}
                            onClick={() => sandboxStatus.mutate({ id: sb.id, status: st })}
                          >
                            {st === "active"
                              ? "Activate"
                              : st === "draining"
                                ? "Drain"
                                : "Take offline"}
                          </Button>
                        ))}
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={sandboxCheck.isPending}
                        onClick={() => sandboxCheck.mutate(sb.id)}
                      >
                        Check health
                      </Button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Card>
          <Card title="Register a sandbox">
            <form
              className="grid gap-3 sm:grid-cols-2 lg:grid-cols-[1fr_1fr_auto_auto_auto] lg:items-end"
              onSubmit={(e) => {
                e.preventDefault();
                sandboxSave.mutate({
                  alias: newSb.alias.trim(),
                  envKey: newSb.envKey.trim(),
                  maxConcurrency: Number(newSb.maxConcurrency) || 1,
                  dailyJobBudget: newSb.budget.trim() ? Number(newSb.budget) : null,
                });
              }}
            >
              <div className="space-y-1.5">
                <Label htmlFor="sb-alias">Alias</Label>
                <Input
                  id="sb-alias"
                  placeholder="flow-a1"
                  value={newSb.alias}
                  onChange={(e) => setNewSb({ ...newSb, alias: e.target.value })}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="sb-env">Env key</Label>
                <Input
                  id="sb-env"
                  placeholder="A1"
                  value={newSb.envKey}
                  onChange={(e) => setNewSb({ ...newSb, envKey: e.target.value.toUpperCase() })}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="sb-conc">Max at once</Label>
                <Input
                  id="sb-conc"
                  type="number"
                  min={1}
                  max={50}
                  className="lg:w-24"
                  value={newSb.maxConcurrency}
                  onChange={(e) => setNewSb({ ...newSb, maxConcurrency: e.target.value })}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="sb-budget">Daily budget</Label>
                <Input
                  id="sb-budget"
                  type="number"
                  min={1}
                  placeholder="none"
                  className="lg:w-28"
                  value={newSb.budget}
                  onChange={(e) => setNewSb({ ...newSb, budget: e.target.value })}
                />
              </div>
              <Button
                type="submit"
                disabled={!newSb.alias || !newSb.envKey || sandboxSave.isPending}
              >
                Register
              </Button>
            </form>
            <p className="mt-3 text-xs text-muted-foreground">
              A new sandbox starts offline. The env key points at server settings named
              FLOW2API_URL_&lt;key&gt; and FLOW2API_KEY_&lt;key&gt;.
            </p>
          </Card>
        </TabsContent>

        <TabsContent value="pricing" className="space-y-4">
          <Card title="Premium video pricing">
            <AdminPremiumPricing />
          </Card>
          <Card
            title="Model prices"
            aside={
              <span className="text-xs text-muted-foreground">
                Credits per output unless marked per second
              </span>
            }
          >
            <ul className="divide-y divide-border">
              {data.models
                .filter((m) => !m.model_key.startsWith("premium."))
                .map((m) =>
                  isPerSecondVideoModel(m) ? (
                    <AdminPricingRateFields
                      key={`${m.model_key}:${m.active}:${JSON.stringify(m.video_rates)}`}
                      label={m.label}
                      rates={m.video_rates ?? DEFAULT_VIDEO_RATES}
                      extend={m.model_key === "video.omni-1.2-flash-extend"}
                      active={m.active}
                      busy={model.isPending}
                      saving={model.isPending && model.variables?.modelKey === m.model_key}
                      saved={
                        !model.isPending &&
                        model.isSuccess &&
                        model.variables?.modelKey === m.model_key
                      }
                      failed={
                        !model.isPending &&
                        model.isError &&
                        model.variables?.modelKey === m.model_key
                      }
                      onSave={(videoRates, active) =>
                        model.mutate({ modelKey: m.model_key, videoRates, active })
                      }
                    />
                  ) : (
                    <PriceRow
                      key={`${m.model_key}:${m.active}:${m.credits}`}
                      label={m.label}
                      a={m.credits}
                      active={m.active}
                      busy={model.isPending}
                      onSave={(credits, _b, active) =>
                        model.mutate({ modelKey: m.model_key, credits, active })
                      }
                    />
                  ),
                )}
            </ul>
          </Card>
        </TabsContent>

        <TabsContent value="payments" className="space-y-4">
          <Card title="Payment mode" aside={<ModeTag mode={data.payments.mode} />}>
            {data.payments.mode === "test" ? (
              <>
                <p className="flex gap-2.5 text-sm text-muted-foreground">
                  <FlaskConical className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
                  <span>
                    Customers can only place simulated orders. No recipient is shown to them, and
                    approvals add test credits that can't be spent.
                  </span>
                </p>
                {data.payments.blockers.length > 0 ? (
                  <div className="mt-3 rounded-lg bg-secondary p-3">
                    <p className="text-sm font-medium">Before live payments can be switched on</p>
                    <ul className="mt-1.5 list-disc space-y-1 pl-5 text-sm text-muted-foreground">
                      {data.payments.blockers.map((b) => (
                        <li key={b}>{BLOCKERS[b] ?? b}</li>
                      ))}
                    </ul>
                  </div>
                ) : (
                  <p className="mt-3 text-sm text-muted-foreground">
                    Recipients and prices are set. Live payments can be switched on.
                  </p>
                )}
                <AlertDialog>
                  <AlertDialogTrigger asChild>
                    <Button
                      className="mt-3"
                      variant="outline"
                      disabled={data.payments.blockers.length > 0 || payMode.isPending}
                    >
                      Switch on live payments
                    </Button>
                  </AlertDialogTrigger>
                  <AlertDialogContent>
                    <AlertDialogHeader>
                      <AlertDialogTitle>Start taking real transfers?</AlertDialogTitle>
                      <AlertDialogDescription>
                        Customers will see your recipient accounts and be asked to send real money.
                        Each approval then adds real, spendable credits. Check the account numbers
                        and prices once more first.
                      </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                      <AlertDialogCancel>Stay in test mode</AlertDialogCancel>
                      <AlertDialogAction onClick={() => payMode.mutate("live")}>
                        Switch on live payments
                      </AlertDialogAction>
                    </AlertDialogFooter>
                  </AlertDialogContent>
                </AlertDialog>
              </>
            ) : (
              <>
                <p className="text-sm text-muted-foreground">
                  Customers are asked to send real transfers. While this is on, at least one method
                  must stay switched on with a recipient, and every available plan must keep a
                  confirmed price.
                </p>
                <Button
                  className="mt-3"
                  variant="outline"
                  disabled={payMode.isPending}
                  onClick={() => payMode.mutate("test")}
                >
                  Go back to test mode
                </Button>
              </>
            )}
          </Card>
          <Card
            title="Recipient accounts"
            aside={
              <span className="text-xs text-muted-foreground">
                Shown only to a customer paying a live order
              </span>
            }
          >
            <ul className="divide-y divide-border">
              {data.paymentMethods.map((m) => (
                <MethodRow
                  key={m.key}
                  label={m.label}
                  name={m.account_name}
                  number={m.account_number}
                  enabled={m.enabled}
                  busy={payMethod.isPending}
                  onSave={(accountName, accountNumber, enabled) => {
                    if (isPaymentMethod(m.key))
                      payMethod.mutate({ key: m.key, accountName, accountNumber, enabled });
                  }}
                />
              ))}
            </ul>
          </Card>
          <ChatPurchaseCard
            settings={data.payments.chatPurchase}
            busy={chatPurchase.isPending}
            onSave={(v) => chatPurchase.mutate(v)}
          />
          <Card
            title="Credit packs and 30-day subscriptions"
            aside={
              <span className="text-xs text-muted-foreground">
                Whole MMK · example prices until confirmed
              </span>
            }
          >
            <ul className="divide-y divide-border">
              {data.plans.map((p) => (
                <PlanRow
                  key={p.id}
                  label={`${p.name} (${p.kind === "subscription" ? `${p.period_days ?? 30}-day subscription` : "pack"})`}
                  credits={p.credits}
                  price={p.price_mmk}
                  confirmed={p.price_mmk_confirmed}
                  active={p.active}
                  busy={plan.isPending}
                  onSave={(credits, priceMmk, confirmed, active) =>
                    plan.mutate({ id: p.id, credits, priceMmk, confirmed, active })
                  }
                />
              ))}
            </ul>
          </Card>
        </TabsContent>

        <TabsContent value="users" className="space-y-4">
          <Card
            title="Users"
            aside={
              <span className="text-xs text-muted-foreground">
                Search, inspect and manage customer accounts
              </span>
            }
          >
            <AdminUsers />
          </Card>
        </TabsContent>

        <TabsContent value="codes" className="space-y-4">
          <AdminCodes />
        </TabsContent>

        <TabsContent value="api-keys" className="space-y-4">
          <ApiKeysPanel />
          <EditorLlmPanel />
          <Muse2ApiPanel />
        </TabsContent>

        <TabsContent value="settings" className="space-y-4">
          <Card title="Generation switches">
            <ul className="space-y-4">
              {(
                [
                  [
                    "commercial_terms_verified",
                    "Commercial permissions verified",
                    "Confirm you hold commercial rights with each provider. Nothing is sent while this is off.",
                  ],
                  [
                    "image_generation_enabled",
                    "Image generation",
                    data.imageProviderConnected
                      ? "TopAPI key is present."
                      : "No usable TopAPI key yet. Check status under API Keys; dashboard saving is on hold for Vault.",
                  ],
                  [
                    "video_generation_enabled",
                    "Video generation (all video)",
                    `Shared switch for both video providers. Flow2API: ${data.flowSandboxReady ? "a healthy sandbox is active" : "no active, healthy sandbox yet"}.`,
                  ],
                  [
                    "topapi_video_enabled",
                    "TopAPI video · Omni Flash · 10s",
                    `Needs the video switch above too, but no sandbox and not the image switch. ${data.imageProviderConnected ? "TopAPI key is present." : "No usable TopAPI key yet. Check status under API Keys; dashboard saving is on hold for Vault."} Set its price under Pricing first; the starting price is only an example.`,
                  ],
                ] as const
              ).map(([key, label, hint]) => (
                <li key={key} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3">
                  <div className="min-w-0">
                    <p className="text-sm font-medium">{label}</p>
                    <p className="text-xs text-muted-foreground">{hint}</p>
                  </div>
                  <Switch
                    aria-label={label}
                    checked={s[key]}
                    disabled={settings.isPending}
                    onCheckedChange={(v) => settings.mutate({ [key]: v })}
                  />
                </li>
              ))}
            </ul>
          </Card>
          <Card title="Per-person limits">
            <ul className="divide-y divide-border">
              <PriceRow
                label="Jobs in progress at once"
                a={s.max_active_jobs_per_user}
                busy={settings.isPending}
                onSave={(v) => settings.mutate({ max_active_jobs_per_user: v })}
              />
              <PriceRow
                label="New jobs per minute"
                a={s.max_jobs_per_minute}
                busy={settings.isPending}
                onSave={(v) => settings.mutate({ max_jobs_per_minute: v })}
              />
              <PriceRow
                label="Prompts per batch"
                a={s.max_batch_size}
                busy={settings.isPending}
                onSave={(v) => settings.mutate({ max_batch_size: v })}
              />
            </ul>
          </Card>
          <Card title="Recent operator actions">
            {data.audit.length === 0 ? (
              <p className="text-sm text-muted-foreground">No actions recorded yet.</p>
            ) : (
              <ul className="space-y-1.5 font-mono text-xs text-muted-foreground">
                {data.audit.map((a) => (
                  <li key={a.id} className="truncate">
                    {timeAgo(a.created_at)} · {a.action} · {a.target}
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </TabsContent>
      </Tabs>

      <Dialog open={!!reviewing} onOpenChange={(o) => !o && setReviewId(null)}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto">
          {reviewing ? (
            <ReviewOrder
              key={reviewing.id}
              order={reviewing}
              own={reviewing.user_id === user?.id}
              busy={review.isPending}
              loadProof={() => orderProof({ data: { orderId: reviewing.id } })}
              onDecide={(approve, note) => review.mutate({ orderId: reviewing.id, approve, note })}
            />
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}

function ReviewOrder({
  order,
  own,
  busy,
  loadProof,
  onDecide,
}: {
  order: PendingOrder;
  own: boolean;
  busy: boolean;
  loadProof: () => Promise<{ url: string | null }>;
  onDecide: (approve: boolean, note: string) => void;
}) {
  const [note, setNote] = useState("");
  const [checked, setChecked] = useState(false);
  const live = order.mode === "live";
  const method = order.method ? (METHOD_LABEL[order.method] ?? order.method) : "no method";
  const hasProof = order.proof_uploaded_at !== null;
  return (
    <>
      <DialogHeader>
        <DialogTitle>
          Review order <ModeTag mode={order.mode} />
        </DialogTitle>
        <DialogDescription>
          {order.plan_name} · {order.credits.toLocaleString()} credits ·{" "}
          {order.user_email || order.user_id}
        </DialogDescription>
      </DialogHeader>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 rounded-lg bg-secondary p-3 text-sm">
        <dt className="text-muted-foreground">Amount</dt>
        <dd className="font-mono font-semibold tabular-nums">
          {order.method ? formatMmk(order.amount_mmk) : "—"}
        </dd>
        <dt className="text-muted-foreground">Channel</dt>
        <dd>{method}</dd>
        {order.payer_reference ? (
          <>
            <dt className="text-muted-foreground">Previous reference</dt>
            <dd className="break-all font-mono">{order.payer_reference}</dd>
          </>
        ) : null}
      </dl>
      {hasProof ? (
        <ProofImage orderId={order.id} load={loadProof} />
      ) : (
        <p className="rounded-lg border border-dashed border-border p-4 text-sm text-muted-foreground">
          The customer hasn't uploaded a receipt yet. Approval requires a receipt.
        </p>
      )}
      {live ? (
        <Label
          htmlFor="review-checked"
          className="flex items-start gap-2.5 text-sm font-normal leading-snug"
        >
          <Checkbox
            id="review-checked"
            className="mt-0.5"
            checked={checked}
            onCheckedChange={(v) => setChecked(v === true)}
          />
          <span>
            I checked the amount, time and receipt reference against our {method} statement and
            confirmed this transfer has not already been credited.
          </span>
        </Label>
      ) : (
        <p className="text-sm text-warning">
          Simulated order with the built-in sample receipt. Approving adds test credits only.
        </p>
      )}
      <div className="space-y-1.5">
        <Label htmlFor="review-note">Note for the customer (required to reject)</Label>
        <Textarea
          id="review-note"
          maxLength={300}
          rows={2}
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
      </div>
      {own ? (
        <p className="text-sm text-warning">
          This is your own order. Another operator has to review it.
        </p>
      ) : null}
      <DialogFooter className="gap-2">
        <Button
          variant="outline"
          disabled={own || busy || note.trim() === ""}
          onClick={() => onDecide(false, note.trim())}
        >
          Reject
        </Button>
        <Button
          disabled={own || busy || !hasProof || (live && !checked)}
          onClick={() => onDecide(true, note.trim())}
        >
          Approve
        </Button>
      </DialogFooter>
    </>
  );
}

function ChatPurchaseCard({
  settings,
  busy,
  onSave,
}: {
  settings: { enabled: boolean; telegram: string; messenger: string };
  busy: boolean;
  onSave: (value: { enabled: boolean; telegram: string; messenger: string }) => void;
}) {
  const [enabled, setEnabled] = useState(settings.enabled);
  const [telegram, setTelegram] = useState(settings.telegram);
  const [messenger, setMessenger] = useState(settings.messenger);
  return (
    <Card
      title="Chat purchase links (Messenger / Telegram)"
      aside={
        <span className="text-xs text-muted-foreground">
          Shown under Buy a redeem code on Credits
        </span>
      }
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="telegram-purchase">Telegram username or URL</Label>
          <Input
            id="telegram-purchase"
            value={telegram}
            onChange={(e) => setTelegram(e.target.value)}
            placeholder="https://t.me/your_username"
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="messenger-purchase">Facebook Messenger URL</Label>
          <Input
            id="messenger-purchase"
            value={messenger}
            onChange={(e) => setMessenger(e.target.value)}
            placeholder="https://m.me/your_page"
          />
        </div>
      </div>
      <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
        <Label
          htmlFor="chat-purchase-enabled"
          className="flex items-center gap-2 text-sm font-normal"
        >
          <Switch id="chat-purchase-enabled" checked={enabled} onCheckedChange={setEnabled} />{" "}
          Enable chat purchase links
        </Label>
        <Button
          variant="outline"
          disabled={busy}
          onClick={() =>
            onSave({ enabled, telegram: telegram.trim(), messenger: messenger.trim() })
          }
        >
          Save
        </Button>
      </div>
    </Card>
  );
}

function MethodRow({
  label,
  name,
  number,
  enabled,
  busy,
  onSave,
}: {
  label: string;
  name: string;
  number: string;
  enabled: boolean;
  busy: boolean;
  onSave: (name: string, number: string, enabled: boolean) => void;
}) {
  const [vn, setVn] = useState(name);
  const [vnum, setVnum] = useState(number);
  const [on, setOn] = useState(enabled);
  const dirty = vn !== name || vnum !== number || on !== enabled;
  const complete = vn.trim() !== "" && vnum.trim() !== "";
  return (
    <li className="py-3">
      <div className="mb-2 flex items-center justify-between gap-2">
        <p className="text-sm font-medium">{label}</p>
        <StatusPill
          status={enabled ? "succeeded" : "canceled"}
          label={enabled ? "on" : name || number ? "off" : "not set up"}
        />
      </div>
      <div className="grid gap-3 sm:grid-cols-[1fr_1fr_auto_auto] sm:items-end">
        <div className="space-y-1.5">
          <Label htmlFor={`${label}-name`}>Account name</Label>
          <Input
            id={`${label}-name`}
            maxLength={80}
            autoComplete="off"
            value={vn}
            onChange={(e) => setVn(e.target.value)}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={`${label}-number`}>Account number</Label>
          <Input
            id={`${label}-number`}
            maxLength={20}
            inputMode="tel"
            autoComplete="off"
            className="font-mono"
            value={vnum}
            onChange={(e) => setVnum(e.target.value)}
          />
        </div>
        <Label htmlFor={`${label}-on`} className="flex h-9 items-center gap-2 text-sm font-normal">
          <Switch
            id={`${label}-on`}
            checked={on}
            disabled={!complete && !on}
            onCheckedChange={setOn}
          />{" "}
          Accept transfers
        </Label>
        <Button
          variant="outline"
          disabled={!dirty || busy || (on && !complete)}
          onClick={() => onSave(vn.trim(), vnum.trim(), on)}
        >
          Save
        </Button>
      </div>
    </li>
  );
}

function PlanRow({
  label,
  credits,
  price,
  confirmed,
  active,
  busy,
  onSave,
}: {
  label: string;
  credits: number;
  price: number;
  confirmed: boolean;
  active: boolean;
  busy: boolean;
  onSave: (credits: number, price: number, confirmed: boolean, active: boolean) => void;
}) {
  const [vc, setVc] = useState(String(credits));
  const [vp, setVp] = useState(String(price));
  const [ok, setOk] = useState(confirmed);
  const [on, setOn] = useState(active);
  const dirty = vc !== String(credits) || vp !== String(price) || ok !== confirmed || on !== active;
  const valid =
    Number.isInteger(Number(vc)) &&
    Number(vc) > 0 &&
    Number.isInteger(Number(vp)) &&
    Number(vp) >= 0;
  return (
    <li className="py-3">
      <p className="mb-2 text-sm font-medium">
        {label}{" "}
        {confirmed ? null : (
          <span className="rounded bg-secondary px-1.5 py-0.5 text-[11px] font-normal text-muted-foreground">
            example price
          </span>
        )}
      </p>
      <div className="flex flex-wrap items-end gap-3">
        <div className="space-y-1.5">
          <Label htmlFor={`${label}-credits`}>Credits</Label>
          <Input
            id={`${label}-credits`}
            type="number"
            min={1}
            className="h-9 w-24"
            value={vc}
            onChange={(e) => setVc(e.target.value)}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={`${label}-price`}>Price (MMK)</Label>
          <Input
            id={`${label}-price`}
            type="number"
            min={0}
            step={1}
            className="h-9 w-28"
            value={vp}
            onChange={(e) => {
              setVp(e.target.value);
              setOk(false);
            }}
          />
        </div>
        <Label htmlFor={`${label}-ok`} className="flex h-9 items-center gap-2 text-sm font-normal">
          <Checkbox
            id={`${label}-ok`}
            checked={ok}
            disabled={!(Number(vp) > 0)}
            onCheckedChange={(v) => setOk(v === true)}
          />{" "}
          Real price
        </Label>
        <Label htmlFor={`${label}-on`} className="flex h-9 items-center gap-2 text-sm font-normal">
          <Switch id={`${label}-on`} checked={on} onCheckedChange={setOn} /> On sale
        </Label>
        <Button
          size="sm"
          variant="outline"
          disabled={!dirty || !valid || busy}
          onClick={() => onSave(Number(vc), Number(vp), ok, on)}
        >
          Save
        </Button>
      </div>
    </li>
  );
}

export function AdminPricingRateFields({
  label,
  rates,
  extend,
  active,
  busy,
  saving,
  saved,
  failed,
  onSave,
}: {
  label: string;
  rates: VideoRates;
  extend: boolean;
  active: boolean;
  busy: boolean;
  saving: boolean;
  saved: boolean;
  failed: boolean;
  onSave: (rates: VideoRates, active: boolean) => void;
}) {
  const [on, setOn] = useState(active);
  const [draft, setDraft] = useState(() => ({
    low: String(rates.low),
    high: String(rates.high),
    lowExtra: String(rates.lowExtra),
    highExtra: String(rates.highExtra),
  }));
  const fields: [keyof VideoRates, string][] = [
    ["low", "360p · first 10s"],
    ["high", "720p · first 10s"],
  ];
  if (!extend) fields.push(["lowExtra", "360p · after 10s"], ["highExtra", "720p · after 10s"]);
  const next = { ...rates };
  for (const [key] of fields) next[key] = Number(draft[key]);
  const dirty = on !== active || fields.some(([key]) => next[key] !== rates[key]);
  const invalid = (key: keyof VideoRates) =>
    !Number.isInteger(next[key]) || next[key] < 1 || next[key] > 10000;
  const valid = fields.every(([key]) => !invalid(key));
  return (
    <li className="space-y-3 py-4">
      <div className="flex items-center gap-2">
        <div className="mr-auto text-sm">
          <p>{label}</p>
          <p className="text-xs text-muted-foreground">
            Credits per second{extend ? " · 10s maximum" : ""}
          </p>
        </div>
        <Switch
          aria-label={`${label}: available`}
          checked={on}
          disabled={busy}
          onCheckedChange={setOn}
        />
        <Button
          size="sm"
          variant="outline"
          className="min-h-11 sm:min-h-9"
          disabled={!dirty || !valid || busy}
          onClick={() => onSave(next, on)}
        >
          {saving ? "Saving…" : "Save"}
        </Button>
      </div>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {fields.map(([key, caption]) => (
          <label key={key} className="space-y-1 text-xs text-muted-foreground">
            <span>{caption}</span>
            <Input
              aria-label={`${label}: ${caption}, credits per second`}
              id={`rate-${label.replace(/[^a-z0-9]+/gi, "-")}-${key}`}
              type="number"
              min={1}
              max={10000}
              step={1}
              required
              disabled={busy}
              value={draft[key]}
              aria-invalid={invalid(key)}
              aria-describedby={
                invalid(key) ? `rate-error-${label.replace(/[^a-z0-9]+/gi, "-")}-${key}` : undefined
              }
              className={invalid(key) ? "border-destructive text-foreground" : "text-foreground"}
              onChange={(e) => setDraft({ ...draft, [key]: e.target.value })}
            />
            {invalid(key) && (
              <span
                id={`rate-error-${label.replace(/[^a-z0-9]+/gi, "-")}-${key}`}
                className="block text-destructive"
              >
                Enter a whole number from 1 to 10,000 credits per second.
              </span>
            )}
          </label>
        ))}
      </div>
      <p aria-live="polite" className="min-h-5 text-xs">
        {saving ? <span className="text-muted-foreground">Saving rates…</span> : null}
        {!saving && saved ? <span className="text-success">Rates saved.</span> : null}
        {!saving && failed ? (
          <span role="alert" className="text-destructive">
            Couldn’t save these rates. Your previous rates are unchanged; try again.
          </span>
        ) : null}
      </p>
    </li>
  );
}

function PriceRow({
  label,
  a,
  b,
  active,
  busy,
  onSave,
}: {
  label: string;
  a: number;
  b?: number;
  active?: boolean;
  busy: boolean;
  onSave: (a: number, b: number | undefined, active: boolean) => void;
}) {
  const [va, setVa] = useState(String(a));
  const [vb, setVb] = useState(b === undefined ? "" : String(b));
  const [on, setOn] = useState(active ?? true);
  const dirty =
    va !== String(a) ||
    (b !== undefined && vb !== String(b)) ||
    (active !== undefined && on !== active);
  const valid =
    Number.isInteger(Number(va)) &&
    Number(va) > 0 &&
    (active === undefined || Number(va) <= 10000) &&
    (b === undefined || (Number.isInteger(Number(vb)) && Number(vb) >= 0));
  return (
    <li className="grid items-center gap-2 py-2.5 sm:grid-cols-[minmax(0,1fr)_auto] sm:gap-3">
      <p className="min-w-0 text-sm sm:truncate">{label}</p>
      <div className="flex items-center gap-2">
        <Input
          aria-label={`${label}: credits or limit`}
          type="number"
          min={1}
          className="h-9 w-20"
          max={active === undefined ? undefined : 10000}
          value={va}
          onChange={(e) => setVa(e.target.value)}
        />
        {b !== undefined ? (
          <Input
            aria-label={`${label}: price`}
            type="number"
            min={0}
            className="h-9 w-24"
            value={vb}
            onChange={(e) => setVb(e.target.value)}
          />
        ) : null}
        {active !== undefined ? (
          <Switch aria-label={`${label}: available`} checked={on} onCheckedChange={setOn} />
        ) : null}
        <Button
          size="sm"
          variant="outline"
          disabled={!dirty || !valid || busy}
          onClick={() => onSave(Number(va), b === undefined ? undefined : Number(vb), on)}
        >
          Save
        </Button>
      </div>
    </li>
  );
}
