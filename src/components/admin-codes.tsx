import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Copy, Download } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { StatusPill } from "@/components/states";
import { createRedeemCodesFn, listRedeemCodesFn, revokeRedeemCodeFn } from "@/lib/admin.functions";

type CodeRow = {
  id?: string;
  code: string;
  credits: number;
  max_uses: number;
  used_count: number;
  channel: string | null;
  note: string | null;
  status?: string;
  expires_at: string | null;
};

async function copyText(text: string, label: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(`${label} copied`);
  } catch {
    toast.error("Copying isn't available here");
  }
}
function csv(rows: CodeRow[]) {
  return [
    "code,credits,max_uses,used_count,channel,note,status,expires_at",
    ...rows.map((r) =>
      [
        r.code,
        r.credits,
        r.max_uses,
        r.used_count,
        r.channel ?? "",
        r.note ?? "",
        r.status,
        r.expires_at ?? "",
      ]
        .map((v) => `"${String(v).replaceAll('"', '""')}"`)
        .join(","),
    ),
  ].join("\n");
}

export function AdminCodes() {
  const queryClient = useQueryClient();
  const list = useServerFn(listRedeemCodesFn);
  const create = useServerFn(createRedeemCodesFn);
  const revoke = useServerFn(revokeRedeemCodeFn);
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState<"all" | "active" | "revoked">("all");
  const [credits, setCredits] = useState("1000");
  const [quantity, setQuantity] = useState("1");
  const [maxUses, setMaxUses] = useState("1");
  const [expiresAt, setExpiresAt] = useState("");
  const [channel, setChannel] = useState("telegram");
  const [note, setNote] = useState("");
  const [created, setCreated] = useState<CodeRow[]>([]);
  const codes = useQuery({
    queryKey: ["admin", "codes", search, status],
    queryFn: () => list({ data: { search, status } }),
    staleTime: 5_000,
  });
  const refresh = () => void queryClient.invalidateQueries({ queryKey: ["admin", "codes"] });
  const mutation = useMutation({
    mutationFn: () =>
      create({
        data: {
          credits: Number(credits),
          quantity: Number(quantity),
          maxUses: Number(maxUses),
          expiresAt: expiresAt ? new Date(expiresAt).toISOString() : null,
          channel: channel || null,
          note: note || null,
        },
      }),
    onSuccess: (res) => {
      if (res.ok === false) return void toast.error("Could not create codes");
      const rows: CodeRow[] = Array.isArray(res.codes)
        ? res.codes.map((row) => ({
            code: row.code,
            credits: row.credits,
            max_uses: row.max_uses,
            used_count: 0,
            channel: row.channel,
            note: row.note,
            expires_at: row.expires_at,
          }))
        : [];
      setCreated(rows);
      refresh();
      toast.success(`${rows.length} code${rows.length === 1 ? "" : "s"} created`);
    },
    onError: () => toast.error("Could not create codes"),
  });
  const revokeMutation = useMutation({
    mutationFn: (code: string) => revoke({ data: { code } }),
    onSuccess: (res) => {
      if (res.ok === false) toast.error("Could not revoke code");
      else {
        toast.success("Code revoked");
        refresh();
      }
    },
    onError: () => toast.error("Could not revoke code"),
  });
  const rows = (codes.data ?? []) as CodeRow[];
  return (
    <div className="space-y-4">
      <section className="rounded-xl border border-border bg-card p-4">
        <h2 className="mb-3 text-sm font-semibold">Create redeem codes</h2>
        <form
          className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4"
          onSubmit={(e) => {
            e.preventDefault();
            mutation.mutate();
          }}
        >
          <div>
            <Label htmlFor="code-credits">Credits per code</Label>
            <Input
              id="code-credits"
              type="number"
              min={1}
              value={credits}
              onChange={(e) => setCredits(e.target.value)}
            />
          </div>
          <div>
            <Label htmlFor="code-quantity">Quantity</Label>
            <Input
              id="code-quantity"
              type="number"
              min={1}
              max={100}
              value={quantity}
              onChange={(e) => setQuantity(e.target.value)}
            />
          </div>
          <div>
            <Label htmlFor="code-uses">Max uses per code</Label>
            <Input
              id="code-uses"
              type="number"
              min={1}
              value={maxUses}
              onChange={(e) => setMaxUses(e.target.value)}
            />
          </div>
          <div>
            <Label htmlFor="code-expires">Expires at</Label>
            <Input
              id="code-expires"
              type="datetime-local"
              value={expiresAt}
              onChange={(e) => setExpiresAt(e.target.value)}
            />
          </div>
          <div>
            <Label>Channel</Label>
            <Select value={channel} onValueChange={setChannel}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="telegram">Telegram</SelectItem>
                <SelectItem value="messenger">Messenger</SelectItem>
                <SelectItem value="reseller">Reseller</SelectItem>
                <SelectItem value="promo">Promo</SelectItem>
                <SelectItem value="other">Other</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="sm:col-span-2">
            <Label htmlFor="code-note">Note</Label>
            <Input
              id="code-note"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Buyer handle or batch reference"
            />
          </div>
          <Button className="h-10" type="submit" disabled={mutation.isPending}>
            {mutation.isPending ? "Generating…" : "Generate codes"}
          </Button>
        </form>
      </section>
      {created.length ? (
        <section className="rounded-xl border border-primary/30 bg-primary/5 p-4">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-primary">New codes</h2>
            <div className="flex gap-2">
              <Button
                size="sm"
                variant="outline"
                onClick={() => void copyText(created.map((x) => x.code).join("\n"), "Codes")}
              >
                <Copy /> Copy all
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  const blob = new Blob([csv(created)], { type: "text/csv" });
                  const url = URL.createObjectURL(blob);
                  const a = document.createElement("a");
                  a.href = url;
                  a.download = "scene-flow-codes.csv";
                  a.click();
                  URL.revokeObjectURL(url);
                }}
              >
                <Download /> CSV
              </Button>
            </div>
          </div>
          <ul className="space-y-2">
            {created.map((x) => (
              <li
                key={x.code}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-card p-2.5"
              >
                <span className="font-mono font-semibold">{x.code}</span>
                <div className="flex gap-2">
                  <Button size="sm" variant="outline" onClick={() => void copyText(x.code, "Code")}>
                    <Copy /> Copy
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() =>
                      void copyText(
                        `Scene Flow ${Number(x.credits).toLocaleString()} Credits Code: ${x.code}\nRedeem here: ${window.location.origin}/credits`,
                        "Reply",
                      )
                    }
                  >
                    Copy reply
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <section className="rounded-xl border border-border bg-card p-4">
        <div className="mb-3 grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto]">
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search code or note"
            aria-label="Search redeem codes"
          />
          <Select value={status} onValueChange={(v) => setStatus(v as typeof status)}>
            <SelectTrigger className="min-w-32">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All</SelectItem>
              <SelectItem value="active">Active</SelectItem>
              <SelectItem value="revoked">Revoked</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[760px] text-sm">
            <thead className="border-b border-border text-left text-xs text-muted-foreground">
              <tr>
                <th className="px-3 py-2">Code</th>
                <th className="px-3 py-2">Credits</th>
                <th className="px-3 py-2">Usage</th>
                <th className="px-3 py-2">Channel / note</th>
                <th className="px-3 py-2">Status</th>
                <th className="px-3 py-2">Expires</th>
                <th className="px-3 py-2" />
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {rows.map((r) => (
                <tr key={r.id}>
                  <td className="px-3 py-3 font-mono">{r.code}</td>
                  <td className="px-3 py-3 font-mono">{Number(r.credits).toLocaleString()}</td>
                  <td className="px-3 py-3 font-mono">
                    {r.used_count} / {r.max_uses}
                  </td>
                  <td className="max-w-[220px] px-3 py-3">
                    <p>{r.channel || "—"}</p>
                    <p className="truncate text-xs text-muted-foreground">{r.note || ""}</p>
                  </td>
                  <td className="px-3 py-3">
                    <StatusPill
                      status={r.status === "active" ? "succeeded" : "canceled"}
                      label={r.status ?? ""}
                    />
                  </td>
                  <td className="px-3 py-3 text-xs text-muted-foreground">
                    {r.expires_at ? new Date(r.expires_at).toLocaleString() : "Never"}
                  </td>
                  <td className="px-3 py-3 text-right">
                    {r.status === "active" ? (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={revokeMutation.isPending}
                        onClick={() => revokeMutation.mutate(r.code)}
                      >
                        Revoke
                      </Button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!codes.isPending && rows.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">No codes found.</p>
        ) : null}
      </section>
    </div>
  );
}
