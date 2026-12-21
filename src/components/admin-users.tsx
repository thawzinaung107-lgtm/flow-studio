import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Search, ShieldCheck, UserRound } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { StatusPill, timeAgo } from "@/components/states";
import { useAuth } from "@/hooks/use-auth";
import {
  adjustUserCreditsFn,
  setFreeOutputsFn,
  setUserLimitsFn,
  setUserRoleFn,
  setUserStatusFn,
  userDetailFn,
  listUsersFn,
} from "@/lib/admin.functions";

type UserRow = {
  user_id: string;
  email: string;
  role: string;
  status: string;
  balance: number;
  free_images: number;
  free_videos: number;
  total_jobs: number;
  created_at: string;
  last_active: string | null;
};
type UserDetail = {
  user: UserRow & {
    suspended_at: string | null;
    suspended_reason: string | null;
    max_concurrent_jobs: number | null;
    max_jobs_per_minute: number | null;
  };
  wallet: { balance?: number; free_images?: number; free_videos?: number };
  jobs: Array<{
    id: string;
    status: string;
    model_label: string;
    credits: number;
    created_at: string;
  }>;
  orders: Array<{
    id: string;
    plan_name: string;
    credits: number;
    amount_mmk: number;
    mode: string;
    status: string;
    created_at: string;
  }>;
  ledger: Array<{
    id: number;
    kind: string;
    delta: number;
    balance_after: number;
    note: string;
    mode: string;
    created_at: string;
  }>;
  redemptions: Array<{
    id: string;
    code: string;
    credits: number;
    redeemed_at: string;
    channel: string | null;
  }>;
};

const resultMessage: Record<string, string> = {
  negative_balance: "That deduction would make the balance negative.",
  operator_protected: "Operators must be removed from the admin role first.",
  self_protection: "You can't change your own protected access.",
  bad_request: "Check the values and required reason.",
};

export function AdminUsers() {
  const queryClient = useQueryClient();
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<"all" | "active" | "suspended" | "operators">("all");
  const [sort, setSort] = useState<"created_at" | "balance" | "last_active">("created_at");
  const [selected, setSelected] = useState<string | null>(null);
  const listUsers = useServerFn(listUsersFn);
  const detail = useServerFn(userDetailFn);
  const users = useQuery({
    queryKey: ["admin", "users", search, filter, sort],
    queryFn: () => listUsers({ data: { search, filter, sort, page: 1, pageSize: 100 } }),
    staleTime: 5_000,
  });
  const userDetail = useQuery({
    queryKey: ["admin", "user", selected],
    queryFn: () => detail({ data: { userId: selected! } }),
    enabled: !!selected,
  });
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ["admin", "users"] });
    void queryClient.invalidateQueries({ queryKey: ["admin", "user", selected] });
    void queryClient.invalidateQueries({ queryKey: ["admin", "dashboard"] });
  };

  return (
    <div className="space-y-4">
      <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_auto_auto]">
        <div className="relative">
          <Search
            className="pointer-events-none absolute left-3 top-2.5 size-4 text-muted-foreground"
            aria-hidden
          />
          <Input
            className="pl-9"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search email or user ID"
            aria-label="Search users"
          />
        </div>
        <Select value={filter} onValueChange={(v) => setFilter(v as typeof filter)}>
          <SelectTrigger className="min-w-36">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All users</SelectItem>
            <SelectItem value="active">Active</SelectItem>
            <SelectItem value="suspended">Suspended</SelectItem>
            <SelectItem value="operators">Operators</SelectItem>
          </SelectContent>
        </Select>
        <Select value={sort} onValueChange={(v) => setSort(v as typeof sort)}>
          <SelectTrigger className="min-w-36">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="created_at">Newest</SelectItem>
            <SelectItem value="balance">Balance</SelectItem>
            <SelectItem value="last_active">Last active</SelectItem>
          </SelectContent>
        </Select>
      </div>
      <section className="overflow-hidden rounded-xl border border-border bg-card">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[760px] text-sm">
            <thead className="border-b border-border bg-secondary/50 text-left text-xs text-muted-foreground">
              <tr>
                <th className="px-4 py-3">User</th>
                <th className="px-4 py-3">Role / status</th>
                <th className="px-4 py-3 text-right">Balance</th>
                <th className="px-4 py-3 text-right">Free outputs</th>
                <th className="px-4 py-3 text-right">Jobs</th>
                <th className="px-4 py-3">Created</th>
                <th className="px-4 py-3" />
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {users.isPending ? (
                <tr>
                  <td className="px-4 py-6 text-muted-foreground" colSpan={7}>
                    Loading users…
                  </td>
                </tr>
              ) : (
                ((users.data?.users as UserRow[]) ?? []).map((u) => (
                  <tr key={u.user_id} className="hover:bg-secondary/30">
                    <td className="max-w-[260px] px-4 py-3">
                      <p className="truncate font-medium">{u.email || "No email"}</p>
                      <p className="truncate font-mono text-[11px] text-muted-foreground">
                        {u.user_id}
                      </p>
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex flex-wrap gap-1.5">
                        {u.role === "admin" ? (
                          <StatusPill status="succeeded" label="operator" />
                        ) : null}
                        <StatusPill
                          status={u.status === "active" ? "succeeded" : "failed"}
                          label={u.status}
                        />
                      </div>
                    </td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums">
                      {u.balance.toLocaleString()}
                    </td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums">
                      {u.free_images} img · {u.free_videos} vid
                    </td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums">{u.total_jobs}</td>
                    <td className="px-4 py-3 text-xs text-muted-foreground">
                      {timeAgo(u.created_at)}
                    </td>
                    <td className="px-4 py-3 text-right">
                      <Button size="sm" variant="outline" onClick={() => setSelected(u.user_id)}>
                        Details
                      </Button>
                    </td>
                  </tr>
                ))
              )}
              {!users.isPending && ((users.data?.users as UserRow[]) ?? []).length === 0 ? (
                <tr>
                  <td className="px-4 py-8 text-center text-muted-foreground" colSpan={7}>
                    No users found.
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
      </section>
      <UserDialog
        open={!!selected}
        onOpenChange={(open) => !open && setSelected(null)}
        detail={userDetail.data as UserDetail | undefined}
        loading={userDetail.isPending}
        refresh={refresh}
      />
    </div>
  );
}

function UserDialog({
  open,
  onOpenChange,
  detail,
  loading,
  refresh,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  detail: UserDetail | undefined;
  loading: boolean;
  refresh: () => void;
}) {
  const adjust = useServerFn(adjustUserCreditsFn);
  const status = useServerFn(setUserStatusFn);
  const role = useServerFn(setUserRoleFn);
  const limits = useServerFn(setUserLimitsFn);
  const free = useServerFn(setFreeOutputsFn);
  const [delta, setDelta] = useState("");
  const [reason, setReason] = useState("");
  const [freeImages, setFreeImages] = useState("");
  const [freeVideos, setFreeVideos] = useState("");
  const [maxConcurrent, setMaxConcurrent] = useState<string | null>(null);
  const [maxPerMinute, setMaxPerMinute] = useState<string | null>(null);
  const mutate = useMutation({
    mutationFn: async (run: () => Promise<{ ok?: boolean; code?: string }>) => run(),
    onSuccess: (res) => {
      if (res?.ok === false)
        toast.error(resultMessage[res.code ?? ""] ?? "That action could not be completed.");
      else {
        toast.success("Saved");
        refresh();
      }
    },
    onError: () => toast.error("That action could not be completed."),
  });
  const u = detail?.user;
  const balance = Number(detail?.wallet?.balance ?? 0);
  const fi = freeImages === "" ? Number(detail?.wallet?.free_images ?? 0) : Number(freeImages);
  const fv = freeVideos === "" ? Number(detail?.wallet?.free_videos ?? 0) : Number(freeVideos);
  const concurrentValue =
    maxConcurrent === null ? (u?.max_concurrent_jobs?.toString() ?? "") : maxConcurrent;
  const minuteValue =
    maxPerMinute === null ? (u?.max_jobs_per_minute?.toString() ?? "") : maxPerMinute;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[92dvh] max-w-3xl overflow-y-auto">
        {loading || !u ? (
          <p className="py-8 text-sm text-muted-foreground">Loading user…</p>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle className="flex flex-wrap items-center gap-2">
                <UserRound className="size-5 text-primary" aria-hidden />
                {u.email || "User"}
                {u.role === "admin" ? <StatusPill status="succeeded" label="operator" /> : null}
                <StatusPill
                  status={u.status === "active" ? "succeeded" : "failed"}
                  label={u.status}
                />
              </DialogTitle>
              <DialogDescription className="break-all font-mono text-xs">
                {u.user_id}
              </DialogDescription>
            </DialogHeader>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <Metric label="Balance" value={balance.toLocaleString()} />
              <Metric label="Images free" value={String(detail.wallet.free_images ?? 0)} />
              <Metric label="Videos free" value={String(detail.wallet.free_videos ?? 0)} />
              <Metric label="Jobs" value={String(detail.jobs.length)} />
            </div>
            <Tabs defaultValue="controls">
              <TabsList className="w-full flex-wrap justify-start">
                <TabsTrigger value="controls">Controls</TabsTrigger>
                <TabsTrigger value="ledger">Ledger</TabsTrigger>
                <TabsTrigger value="jobs">Jobs</TabsTrigger>
                <TabsTrigger value="orders">Orders & codes</TabsTrigger>
              </TabsList>
              <TabsContent value="controls" className="space-y-4">
                <section className="rounded-lg border border-border p-3">
                  <h3 className="mb-3 text-sm font-semibold">Credit adjustment</h3>
                  <div className="grid gap-3 sm:grid-cols-[9rem_minmax(0,1fr)_auto] sm:items-end">
                    <div>
                      <Label htmlFor="credit-delta">Delta</Label>
                      <Input
                        id="credit-delta"
                        type="number"
                        value={delta}
                        onChange={(e) => setDelta(e.target.value)}
                        placeholder="+100 or -25"
                      />
                    </div>
                    <div>
                      <Label htmlFor="credit-reason">Reason</Label>
                      <Input
                        id="credit-reason"
                        value={reason}
                        onChange={(e) => setReason(e.target.value)}
                        placeholder="Required audit reason"
                      />
                    </div>
                    <Button
                      disabled={!Number(delta) || !reason.trim() || mutate.isPending}
                      onClick={() =>
                        mutate.mutate(() =>
                          adjust({
                            data: {
                              userId: u.user_id,
                              delta: Number(delta),
                              reason: reason.trim(),
                            },
                          }),
                        )
                      }
                    >
                      Apply
                    </Button>
                  </div>
                </section>
                <section className="rounded-lg border border-border p-3">
                  <h3 className="mb-3 text-sm font-semibold">Account controls</h3>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      variant="outline"
                      disabled={mutate.isPending || u.status === "suspended" || !reason.trim()}
                      onClick={() =>
                        mutate.mutate(() =>
                          status({
                            data: { userId: u.user_id, action: "suspend", reason: reason.trim() },
                          }),
                        )
                      }
                    >
                      Suspend
                    </Button>
                    <Button
                      variant="outline"
                      disabled={mutate.isPending || u.status === "active"}
                      onClick={() =>
                        mutate.mutate(() =>
                          status({
                            data: { userId: u.user_id, action: "unsuspend", reason: reason.trim() },
                          }),
                        )
                      }
                    >
                      Unsuspend
                    </Button>
                    <Button
                      variant="outline"
                      disabled={mutate.isPending || u.role === "admin"}
                      onClick={() =>
                        mutate.mutate(() => role({ data: { userId: u.user_id, role: "admin" } }))
                      }
                    >
                      <ShieldCheck aria-hidden /> Make operator
                    </Button>
                    <Button
                      variant="outline"
                      disabled={mutate.isPending || u.role !== "admin"}
                      onClick={() =>
                        mutate.mutate(() => role({ data: { userId: u.user_id, role: "user" } }))
                      }
                    >
                      Remove operator
                    </Button>
                  </div>
                  <p className="mt-2 text-xs text-muted-foreground">
                    Suspension requires a reason. The reason field above is shared with the audit
                    form.
                  </p>
                </section>
                <section className="rounded-lg border border-border p-3">
                  <h3 className="mb-3 text-sm font-semibold">Free outputs and limits</h3>
                  <div className="grid gap-3 sm:grid-cols-4 sm:items-end">
                    <div>
                      <Label htmlFor="free-images">Free images</Label>
                      <Input
                        id="free-images"
                        type="number"
                        min={0}
                        max={3}
                        value={freeImages || String(detail.wallet.free_images ?? 0)}
                        onChange={(e) => setFreeImages(e.target.value)}
                      />
                    </div>
                    <div>
                      <Label htmlFor="free-videos">Free videos</Label>
                      <Input
                        id="free-videos"
                        type="number"
                        min={0}
                        max={2}
                        value={freeVideos || String(detail.wallet.free_videos ?? 0)}
                        onChange={(e) => setFreeVideos(e.target.value)}
                      />
                    </div>
                    <Button
                      variant="outline"
                      disabled={!reason.trim() || mutate.isPending}
                      onClick={() =>
                        mutate.mutate(() =>
                          free({
                            data: {
                              userId: u.user_id,
                              freeImages: fi,
                              freeVideos: fv,
                              reason: reason.trim(),
                            },
                          }),
                        )
                      }
                    >
                      Save free outputs
                    </Button>
                    <div />
                  </div>
                  <div className="mt-3 grid gap-3 sm:grid-cols-3 sm:items-end">
                    <div>
                      <Label htmlFor="max-concurrent">Max concurrent</Label>
                      <Input
                        id="max-concurrent"
                        type="number"
                        min={1}
                        placeholder="Global default"
                        value={concurrentValue}
                        onChange={(e) => setMaxConcurrent(e.target.value)}
                      />
                    </div>
                    <div>
                      <Label htmlFor="max-minute">Jobs per minute</Label>
                      <Input
                        id="max-minute"
                        type="number"
                        min={1}
                        placeholder="Global default"
                        value={minuteValue}
                        onChange={(e) => setMaxPerMinute(e.target.value)}
                      />
                    </div>
                    <Button
                      variant="outline"
                      disabled={mutate.isPending}
                      onClick={() =>
                        mutate.mutate(() =>
                          limits({
                            data: {
                              userId: u.user_id,
                              maxConcurrent: maxConcurrent ? Number(maxConcurrent) : null,
                              maxPerMinute: maxPerMinute ? Number(maxPerMinute) : null,
                            },
                          }),
                        )
                      }
                    >
                      Save limits
                    </Button>
                  </div>
                </section>
              </TabsContent>
              <ReadOnlyList
                value="ledger"
                title="Ledger history"
                rows={detail.ledger.map(
                  (x) =>
                    `${timeAgo(x.created_at)} · ${x.kind} · ${x.delta > 0 ? "+" : ""}${x.delta} · ${x.note}`,
                )}
              />
              <ReadOnlyList
                value="jobs"
                title="Recent jobs"
                rows={detail.jobs.map(
                  (x) =>
                    `${timeAgo(x.created_at)} · ${x.model_label} · ${x.credits} cr · ${x.status}`,
                )}
              />
              <ReadOnlyList
                value="orders"
                title="Orders and redeemed codes"
                rows={[
                  ...detail.orders.map(
                    (x) =>
                      `${timeAgo(x.created_at)} · ${x.plan_name} · ${x.credits} cr · ${x.status}`,
                  ),
                  ...detail.redemptions.map(
                    (x) => `${timeAgo(x.redeemed_at)} · code ${x.code} · +${x.credits} credits`,
                  ),
                ]}
              />
            </Tabs>
            <DialogFooter>
              <Button variant="outline" onClick={() => onOpenChange(false)}>
                Close
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg bg-secondary p-3">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="mt-1 font-mono text-lg font-semibold tabular-nums">{value}</p>
    </div>
  );
}
function ReadOnlyList({ value, title, rows }: { value: string; title: string; rows: string[] }) {
  return (
    <TabsContent value={value}>
      <section className="rounded-lg border border-border p-3">
        <h3 className="mb-3 text-sm font-semibold">{title}</h3>
        {rows.length ? (
          <ul className="divide-y divide-border font-mono text-xs text-muted-foreground">
            {rows.map((row, i) => (
              <li key={`${row}-${i}`} className="py-2">
                {row}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted-foreground">No records yet.</p>
        )}
      </section>
    </TabsContent>
  );
}
