import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { CircleAlert, CircleCheck, KeyRound, Loader2 } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { timeAgo } from "@/components/states";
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
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { removeTopApiKeyFn, saveTopApiKeyFn, testTopApiKeyFn } from "@/lib/admin.functions";
import {
  keyMessage,
  keyShapeOk,
  SOURCE_LABEL,
  type KeyActionResult,
  type KeySource,
} from "@/lib/api-keys";
import { apiKeysQuery } from "@/lib/queries";

type Notice = { tone: "ok" | "bad"; text: string };

const SOURCE_HINT: Record<KeySource, string> = {
  dashboard: "Saved here in Operations. It is used ahead of any server environment key.",
  env: "Read from TOPAPI_API_KEY in the server environment. Dashboard key saving is currently on hold for Vault.",
  missing:
    "No supported TopAPI credential source is configured. Dashboard key saving is currently on hold for Vault.",
  unavailable:
    "A dashboard key is stored but can't be read right now, so nothing is sent to TopAPI. The environment key is not used in its place.",
};
const SOURCE_TONE: Record<KeySource, string> = {
  dashboard: "bg-primary/15 text-primary",
  env: "bg-primary/15 text-primary",
  missing: "bg-muted text-muted-foreground",
  unavailable: "bg-destructive/15 text-destructive",
};

/**
 * The key is typed into an uncontrolled field and read once, at submit. It is never held in
 * React state, a query or mutation cache, browser storage or an address, and the field is
 * emptied when the request ends or this panel goes away.
 */
export function ApiKeysPanel() {
  const queryClient = useQueryClient();
  const status = useQuery({ ...apiKeysQuery, refetchInterval: 30_000 });
  const saveKey = useServerFn(saveTopApiKeyFn);
  const testKey = useServerFn(testTopApiKeyFn);
  const removeKey = useServerFn(removeTopApiKeyFn);

  const field = useRef<HTMLInputElement>(null);
  const fieldId = useId();
  const [typed, setTyped] = useState(false);
  const [anyway, setAnyway] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);

  const clearField = () => {
    if (field.current) field.current.value = "";
    setTyped(false);
  };
  useEffect(() => {
    const node = field.current;
    return () => {
      if (node) node.value = "";
    };
  }, [status.isSuccess]);

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ["admin"] });
    void queryClient.invalidateQueries({ queryKey: ["catalog"] });
  };
  const settle = (
    r: KeyActionResult,
    okText: (r: Extract<KeyActionResult, { ok: true }>) => string,
    badSuffix = "",
  ) => {
    setNotice(
      r.ok ? { tone: "ok", text: okText(r) } : { tone: "bad", text: keyMessage(r) + badSuffix },
    );
    if (r.ok) setAnyway(false);
    refresh();
  };
  const broke = () =>
    setNotice({ tone: "bad", text: "The request didn't reach the server. Nothing was changed." });

  // No variables are passed to these mutations and nothing is kept after they finish.
  const save = useMutation({
    gcTime: 0,
    mutationFn: async () => {
      const value = field.current?.value.trim() ?? "";
      if (!keyShapeOk(value)) return { ok: false as const, code: "bad_key" };
      return saveKey({ data: { key: value, allowPending: anyway } });
    },
    onSuccess: (r) =>
      settle(
        r,
        (ok) =>
          ok.replaced
            ? "TopAPI accepted the key. It replaced the previous dashboard key and is in use from the next request."
            : "TopAPI accepted the key. It is saved and in use from the next request.",
        " The key in use was not changed.",
      ),
    onError: broke,
    onSettled: clearField,
  });
  const test = useMutation({
    gcTime: 0,
    mutationFn: () => testKey(),
    onSuccess: (r) =>
      settle(
        r,
        (ok) =>
          `TopAPI accepted the ${ok.source === "env" ? "server environment" : "dashboard"} key. No generation was started.`,
      ),
    onError: broke,
  });
  const remove = useMutation({
    gcTime: 0,
    mutationFn: () => removeKey({ data: { allowPending: anyway } }),
    onSuccess: (r) =>
      settle(r, (ok) =>
        ok.envFallback
          ? "Dashboard key removed. TopAPI now uses TOPAPI_API_KEY from the server environment."
          : "Dashboard key removed. TopAPI images and video are unavailable until a key is set.",
      ),
    onError: broke,
  });
  const busy = save.isPending || test.isPending || remove.isPending;

  if (status.isPending) {
    return (
      <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
        <Loader2 className="size-4 animate-spin" /> Loading key status…
      </p>
    );
  }
  if (status.isError) {
    return (
      <div
        role="alert"
        className="rounded-xl border border-destructive/40 bg-destructive/10 p-4 text-sm"
      >
        <p className="font-medium">Key status couldn't be loaded.</p>
        <Button variant="outline" size="sm" className="mt-3" onClick={() => void status.refetch()}>
          Try again
        </Button>
      </div>
    );
  }

  const s = status.data.topapi;
  const hasKey = s.source === "dashboard" || s.source === "env";
  const needsAnyway = s.inFlight > 0;
  const blocked = needsAnyway && !anyway;

  return (
    <section
      aria-labelledby={`${fieldId}-title`}
      className="rounded-xl border border-border bg-card p-4"
    >
      <div className="grid grid-cols-[auto_minmax(0,1fr)] items-start gap-3">
        <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-primary/15 text-primary">
          <KeyRound className="size-4" aria-hidden />
        </span>
        <div className="min-w-0">
          <h2 id={`${fieldId}-title`} className="text-sm font-semibold">
            TopAPI
          </h2>
          <p className="text-xs text-muted-foreground">
            One key serves both TopAPI images and TopAPI · Omni Flash video. Flow2API video does not
            use it.
          </p>
        </div>
      </div>

      {!s.canStore ? (
        <div
          role="status"
          className="mt-4 rounded-lg border border-warning/40 bg-warning/10 p-3 text-sm"
        >
          <p className="font-medium">Vault unavailable — dashboard keys on hold</p>
          <p className="mt-1 text-xs text-muted-foreground">
            Saving, replacing, connection tests and removal are disabled until the requested Vault
            integration is permitted. No alternative key storage is used. Existing TOPAPI_API_KEY
            server settings are unchanged.
          </p>
        </div>
      ) : null}

      <dl className="mt-4 grid gap-3 rounded-lg border border-border bg-background/40 p-3 text-sm sm:grid-cols-2">
        <div className="min-w-0">
          <dt className="text-xs text-muted-foreground">Status</dt>
          <dd className="mt-1">
            <span
              data-testid="topapi-key-source"
              className={`inline-block rounded px-1.5 py-0.5 text-xs font-medium ${SOURCE_TONE[s.source]}`}
            >
              {SOURCE_LABEL[s.source]}
            </span>
          </dd>
        </div>
        <div className="min-w-0">
          <dt className="text-xs text-muted-foreground">Last changed</dt>
          <dd className="mt-1 text-sm">
            {s.dashboardStored && s.changedAt ? (
              <time dateTime={s.changedAt} title={new Date(s.changedAt).toLocaleString()}>
                {timeAgo(s.changedAt)}
              </time>
            ) : s.source === "env" ? (
              "Managed in server settings"
            ) : (
              "Never"
            )}
          </dd>
        </div>
        <p className="text-xs text-muted-foreground sm:col-span-2">
          {SOURCE_HINT[s.source]}
          {s.source === "dashboard" && s.envPresent
            ? " TOPAPI_API_KEY is also set and would be used only if this key is removed."
            : ""}
        </p>
      </dl>

      {needsAnyway ? (
        <div className="mt-4 rounded-lg border border-warning/40 bg-warning/10 p-3 text-sm">
          <p>
            <strong>{s.inFlight}</strong> TopAPI job{s.inFlight === 1 ? " is" : "s are"} in progress
            with the current key. A key from a different TopAPI account can't collect them, so they
            would be held for review. Wait for them to finish, or:
          </p>
          <label className="mt-2 flex items-start gap-2 text-sm">
            <Checkbox
              className="mt-0.5"
              checked={anyway}
              onCheckedChange={(v) => setAnyway(v === true)}
              disabled={busy}
            />
            <span>Change or remove the key anyway</span>
          </label>
        </div>
      ) : null}

      <form
        className="mt-4 space-y-2"
        autoComplete="off"
        onSubmit={(e) => {
          e.preventDefault();
          if (!busy && typed && !blocked && s.canStore) save.mutate();
        }}
      >
        <Label htmlFor={fieldId}>
          {s.dashboardStored ? "Replacement TopAPI key" : "TopAPI key"}
        </Label>
        <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto]">
          <Input
            id={fieldId}
            ref={field}
            type="password"
            autoComplete="new-password"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            data-1p-ignore
            data-lpignore="true"
            placeholder={s.dashboardStored ? "Paste the new key" : "Paste the key"}
            aria-describedby={`${fieldId}-help`}
            disabled={busy || !s.canStore}
            onInput={(e) => setTyped(e.currentTarget.value.trim().length > 0)}
            className="min-w-0 font-mono"
          />
          <Button type="submit" disabled={busy || !typed || blocked || !s.canStore}>
            {save.isPending ? (
              <>
                <Loader2 className="animate-spin" /> Testing…
              </>
            ) : s.dashboardStored ? (
              "Test & replace"
            ) : (
              "Test & save"
            )}
          </Button>
        </div>
        <p id={`${fieldId}-help`} className="text-xs text-muted-foreground">
          {s.canStore
            ? "When Vault integration is available, the key will be checked against TopAPI's free model list first and saved only if accepted. A stored key will never be shown again."
            : "Do not enter a key here yet. Dashboard key management is on hold for Vault."}
        </p>
      </form>

      <div className="mt-4 flex flex-wrap gap-2 border-t border-border pt-4">
        <Button
          variant="outline"
          disabled={busy || !hasKey || !s.canStore}
          onClick={() => test.mutate()}
        >
          {test.isPending ? (
            <>
              <Loader2 className="animate-spin" /> Testing…
            </>
          ) : (
            "Test saved connection"
          )}
        </Button>
        <AlertDialog>
          <AlertDialogTrigger asChild>
            <Button
              variant="outline"
              className="text-destructive"
              disabled={busy || !s.dashboardStored || blocked || !s.canStore}
            >
              {remove.isPending ? (
                <>
                  <Loader2 className="animate-spin" /> Removing…
                </>
              ) : (
                "Remove dashboard key"
              )}
            </Button>
          </AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Remove the dashboard key?</AlertDialogTitle>
              <AlertDialogDescription>
                {s.envPresent
                  ? "TopAPI will fall back to TOPAPI_API_KEY from the server environment from the next request."
                  : "No TOPAPI_API_KEY is set in the server environment, so TopAPI images and TopAPI video become unavailable until a key is saved again."}{" "}
                The removed key can't be recovered.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Keep key</AlertDialogCancel>
              <AlertDialogAction onClick={() => remove.mutate()}>Remove key</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </div>

      <div aria-live="polite" className="mt-3 min-h-5">
        {notice ? (
          <p
            role={notice.tone === "bad" ? "alert" : "status"}
            className={`flex items-start gap-2 text-sm ${notice.tone === "bad" ? "text-destructive" : "text-primary"}`}
          >
            {notice.tone === "bad" ? (
              <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
            ) : (
              <CircleCheck className="mt-0.5 size-4 shrink-0" aria-hidden />
            )}
            <span className="min-w-0">{notice.text}</span>
          </p>
        ) : null}
      </div>
    </section>
  );
}
