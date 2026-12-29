import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { CircleAlert, CircleCheck, KeyRound } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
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
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useMutation } from "@tanstack/react-query";
import { VoicePicker } from "./voice-picker";
import {
  listAdminVibiCatalogFn,
  removeTopApiKeyFn,
  saveTopApiKeyFn,
  testTopApiKeyFn,
} from "@/lib/admin.functions";
import {
  keyMessage,
  keyShapeOk,
  SOURCE_LABEL,
  type KeyActionResult,
  type KeySource,
} from "@/lib/api-keys";
import { apiKeysQuery } from "@/lib/queries";
import { vaultActionFn } from "@/lib/vault.functions";
import type { Provider, ProviderStatus } from "@/lib/vault-types";

type Notice = { tone: "ok" | "bad"; text: string };
type LegacyData = {
  topapi: {
    source: KeySource;
    dashboardStored: boolean;
    envPresent: boolean;
    canStore: boolean;
    changedAt: string | null;
    inFlight: number;
  };
};
type PanelData = LegacyData & { vault?: ProviderStatus[] };
const SOURCE_HINT: Record<KeySource, string> = {
  dashboard: "Saved here in Operations. It is used ahead of any server environment key.",
  env: "Read from TOPAPI_API_KEY in the server environment.",
  missing: "No supported TopAPI credential source is configured.",
  unavailable:
    "A dashboard key is stored but can't be read right now; the environment key is not used in its place.",
};
const SOURCE_TONE: Record<KeySource, string> = {
  dashboard: "bg-primary/15 text-primary",
  env: "bg-primary/15 text-primary",
  missing: "bg-muted text-muted-foreground",
  unavailable: "bg-destructive/15 text-destructive",
};

export function ApiKeysPanel() {
  const query = useQuery({ ...apiKeysQuery, refetchInterval: 30_000 });
  const data = query.data as PanelData | undefined;
  if (data && !Array.isArray(data.vault))
    return (
      <>
        <LegacyPanel data={data} />
        <AudioProviderPanel />
      </>
    );
  return (
    <>
      <VaultPanel data={data} />
      <AudioProviderPanel />
    </>
  );
}

function VaultPanel({ data }: { data: PanelData | undefined }) {
  const qc = useQueryClient();
  const action = useServerFn(vaultActionFn);
  const ids = { topapi: useId(), jcsdo: useId() };
  const fields = { topapi: useRef<HTMLInputElement>(null), jcsdo: useRef<HTMLInputElement>(null) };
  const [typed, setTyped] = useState<Record<Provider, boolean>>({ topapi: false, jcsdo: false });
  const [notices, setNotices] = useState<Partial<Record<Provider, Notice>>>({});
  const [balances, setBalances] = useState<Partial<Record<Provider, number | null>>>({});
  const [settings, setSettings] = useState<
    Record<Provider, { lowBalance: string; maxCost: string; dailyLimit: string }>
  >({
    topapi: { lowBalance: "", maxCost: "", dailyLimit: "" },
    jcsdo: { lowBalance: "", maxCost: "", dailyLimit: "" },
  });
  const seq = useRef<Record<Provider, number>>({ topapi: 0, jcsdo: 0 });
  const fieldRefs = useRef(fields);
  useEffect(
    () => () => {
      for (const f of Object.values(fieldRefs.current)) if (f.current) f.current.value = "";
    },
    [],
  );
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["admin", "api-keys"] });
  };
  const run = async (
    p: Provider,
    act: "save" | "test" | "remove" | "settings",
    extra: {
      key?: string;
      enabled?: boolean;
      lowBalance?: number;
      maxCost?: number | null;
      dailyLimit?: number | null;
    } = {},
  ) => {
    const n = ++seq.current[p];
    setNotices((x) => ({ ...x, [p]: undefined }));
    try {
      const r = await action({
        data: { provider: p, version: rows[p].version, action: act, ...extra },
      });
      if (seq.current[p] !== n) return;
      setNotices((x) => ({
        ...x,
        [p]: {
          tone: r.ok ? "ok" : "bad",
          text: r.message || (r.ok ? "Updated." : "Request failed."),
        },
      }));
      if (act === "test" && r.ok) setBalances((x) => ({ ...x, [p]: r.balance }));
      if (r.ok) refresh();
    } catch {
      if (seq.current[p] === n)
        setNotices((x) => ({
          ...x,
          [p]: { tone: "bad", text: "The request failed. No secret was retained." },
        }));
    } finally {
      if (act === "save" && seq.current[p] === n) {
        if (fields[p].current) fields[p].current.value = "";
        setTyped((x) => ({ ...x, [p]: false }));
      }
    }
  };
  const rows = Object.fromEntries((data?.vault ?? []).map((s) => [s.provider, s])) as Record<
    Provider,
    ProviderStatus
  >;
  if (!rows.topapi || !rows.jcsdo)
    return (
      <p role="status" className="text-sm text-muted-foreground">
        Loading provider status…
      </p>
    );
  return (
    <div className="space-y-4">
      {(["topapi", "jcsdo"] as const).map((p) => {
        const s = rows[p],
          id = ids[p],
          cfg = settings[p],
          j = p === "jcsdo",
          busy = false;
        const mutate = (
          a: "save" | "test" | "remove" | "settings",
          extra: Parameters<typeof run>[2] = {},
        ) => {
          void run(p, a, extra);
        };
        const save = () => {
          const value = fields[p].current?.value.trim() ?? "";
          if (value) mutate("save", { key: value });
        };
        const setCfg = (k: keyof typeof cfg, v: string) =>
          setSettings((x) => ({ ...x, [p]: { ...x[p], [k]: v } }));
        const money = balances[p] ?? null;
        return (
          <section
            key={p}
            aria-labelledby={`${id}-title`}
            className="rounded-xl border border-border bg-card p-4"
          >
            <div className="flex items-start gap-3">
              <span className="grid size-9 place-items-center rounded-lg bg-primary/15 text-primary">
                <KeyRound className="size-4" />
              </span>
              <div>
                <h2 id={`${id}-title`} className="text-sm font-semibold">
                  {j ? "JCSdo Premium" : "TopAPI"}
                </h2>
                <p className="text-xs text-muted-foreground">
                  {j
                    ? "Premium provider credentials and limits. Limits apply to this provider only."
                    : "Provider credentials and connection controls."}
                </p>
              </div>
            </div>
            <dl className="mt-4 grid gap-3 rounded-lg border p-3 text-sm sm:grid-cols-2">
              <div>
                <dt className="text-xs text-muted-foreground">Source</dt>
                <dd className="mt-1 capitalize">{s.source}</dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">Status</dt>
                <dd className="mt-1">{s.enabled ? "Enabled" : "Disabled"}</dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">Last changed</dt>
                <dd className="mt-1">
                  {s.updatedAt ? (
                    <time dateTime={s.updatedAt}>{timeAgo(s.updatedAt)}</time>
                  ) : (
                    "Never"
                  )}
                </dd>
              </div>
              {j ? (
                <div>
                  <dt className="text-xs text-muted-foreground">Balance</dt>
                  <dd className="mt-1">
                    {money == null ? "Not checked" : `${Number(money).toLocaleString()} MMK`}
                  </dd>
                </div>
              ) : null}
            </dl>
            {j ? (
              <div className="mt-3 text-xs text-muted-foreground">
                USD conversion: MMK estimate = balance × 0.3078; informational estimate only.
                Low-balance alert: {s.lowBalance.toLocaleString()} MMK.
                {money != null ? ` Estimated USD value: $${(money * 0.3078).toFixed(2)}.` : ""}
              </div>
            ) : null}
            <div className="mt-4 flex flex-wrap gap-2">
              <Button
                variant="outline"
                disabled={!s.canStore || s.source === "none" || s.source === "unavailable"}
                onClick={() => mutate("test")}
              >
                Test connection (no generation)
              </Button>
              {j ? (
                <Button variant="outline" onClick={() => mutate("test")}>
                  Refresh balance
                </Button>
              ) : null}
              <Button
                variant="outline"
                disabled={!s.canStore}
                onClick={() => mutate("settings", { enabled: !s.enabled })}
              >
                {s.enabled ? "Disable" : "Enable"}
              </Button>
              {s.source !== "env" ? (
                <AlertDialog>
                  <AlertDialogTrigger asChild>
                    <Button
                      variant="outline"
                      className="text-destructive"
                      disabled={!s.canStore || s.source === "none" || s.source === "unavailable"}
                    >
                      Remove managed key
                    </Button>
                  </AlertDialogTrigger>
                  <AlertDialogContent>
                    <AlertDialogHeader>
                      <AlertDialogTitle>
                        Remove {j ? "JCSdo" : "TopAPI"} managed key?
                      </AlertDialogTitle>
                      <AlertDialogDescription>
                        This disables the managed credential. The provider will not fall back to an
                        environment key. This action cannot be undone.
                      </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                      <AlertDialogCancel>Keep key</AlertDialogCancel>
                      <AlertDialogAction onClick={() => mutate("remove")}>
                        Remove key
                      </AlertDialogAction>
                    </AlertDialogFooter>
                  </AlertDialogContent>
                </AlertDialog>
              ) : null}
            </div>
            <form
              className="mt-4 space-y-2"
              autoComplete="off"
              onSubmit={(e) => {
                e.preventDefault();
                save();
              }}
            >
              <Label htmlFor={`${id}-key`}>
                {s.source === "vault" ? "Replace stored key" : "Provider key"}
              </Label>
              <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto]">
                <Input
                  id={`${id}-key`}
                  ref={fields[p]}
                  type="password"
                  autoComplete="new-password"
                  autoCapitalize="off"
                  autoCorrect="off"
                  spellCheck={false}
                  data-1p-ignore
                  data-lpignore="true"
                  placeholder="Paste key (write-only)"
                  disabled={!s.canStore}
                  onInput={(e) =>
                    setTyped((x) => ({ ...x, [p]: e.currentTarget.value.trim().length > 0 }))
                  }
                  className="font-mono"
                />
                <Button type="submit" disabled={!typed[p] || !s.canStore}>
                  Test & save
                </Button>
              </div>
            </form>
            {j ? (
              <div className="mt-4 grid gap-3 sm:grid-cols-3">
                <div>
                  <Label htmlFor={`${id}-low`}>Low balance alert (MMK)</Label>
                  <Input
                    id={`${id}-low`}
                    type="number"
                    min="0"
                    value={cfg.lowBalance || String(s.lowBalance)}
                    onChange={(e) => setCfg("lowBalance", e.target.value)}
                  />
                </div>
                <div>
                  <Label htmlFor={`${id}-cost`}>Per-job max cost (MMK)</Label>
                  <Input
                    id={`${id}-cost`}
                    type="number"
                    min="0"
                    value={cfg.maxCost}
                    onChange={(e) => setCfg("maxCost", e.target.value)}
                    placeholder={s.maxCost == null ? "No limit" : String(s.maxCost)}
                  />
                </div>
                <div>
                  <Label htmlFor={`${id}-daily`}>Daily UTC limit (MMK)</Label>
                  <Input
                    id={`${id}-daily`}
                    type="number"
                    min="0"
                    value={cfg.dailyLimit}
                    onChange={(e) => setCfg("dailyLimit", e.target.value)}
                    placeholder={s.dailyLimit == null ? "No limit" : String(s.dailyLimit)}
                  />
                </div>
                <Button
                  type="button"
                  variant="outline"
                  className="sm:col-span-3"
                  onClick={() =>
                    mutate("settings", {
                      lowBalance: Number(cfg.lowBalance || s.lowBalance),
                      maxCost: cfg.maxCost ? Number(cfg.maxCost) : null,
                      dailyLimit: cfg.dailyLimit ? Number(cfg.dailyLimit) : null,
                    })
                  }
                >
                  Save JCSdo limits
                </Button>
              </div>
            ) : null}
            <div aria-live="polite" className="mt-3 min-h-5">
              {notices[p] ? (
                <p
                  role={notices[p]?.tone === "bad" ? "alert" : "status"}
                  className={`flex gap-2 text-sm ${notices[p]?.tone === "bad" ? "text-destructive" : "text-primary"}`}
                >
                  {notices[p]?.tone === "bad" ? (
                    <CircleAlert className="size-4" />
                  ) : (
                    <CircleCheck className="size-4" />
                  )}
                  {notices[p]?.text}
                </p>
              ) : null}
            </div>
          </section>
        );
      })}
    </div>
  );
}

// Kept verbatim in behavior for older servers that only return { topapi }.
function LegacyPanel({ data }: { data: LegacyData }) {
  const queryClient = useQueryClient();
  const saveKey = useServerFn(saveTopApiKeyFn);
  const testKey = useServerFn(testTopApiKeyFn);
  const removeKey = useServerFn(removeTopApiKeyFn);
  const field = useRef<HTMLInputElement>(null);
  const fieldId = useId();
  const [typed, setTyped] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const clear = () => {
    if (field.current) field.current.value = "";
    setTyped(false);
  };
  useEffect(
    () => () => {
      if (field.current) field.current.value = "";
    },
    [],
  );
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ["admin"] });
    void queryClient.invalidateQueries({ queryKey: ["catalog"] });
  };
  const finish = (
    r: KeyActionResult,
    text: (x: Extract<KeyActionResult, { ok: true }>) => string,
  ) => {
    setNotice(r.ok ? { tone: "ok", text: text(r) } : { tone: "bad", text: keyMessage(r) });
    if (r.ok) refresh();
  };
  const [anyway, setAnyway] = useState(false);
  const save = useMutation({
    gcTime: 0,
    mutationFn: () => {
      const key = field.current?.value.trim() ?? "";
      return keyShapeOk(key)
        ? saveKey({ data: { key, allowPending: anyway } })
        : Promise.resolve({ ok: false as const, code: "bad_key" });
    },
    onSuccess: (r) =>
      finish(r, () => "TopAPI accepted the key. It is saved and in use from the next request."),
    onError: () => setNotice({ tone: "bad", text: "The request failed." }),
    onSettled: clear,
  });
  const test = useMutation({
    gcTime: 0,
    mutationFn: () => testKey(),
    onSuccess: (r) =>
      finish(
        r,
        (x) =>
          `TopAPI accepted the ${x.source === "env" ? "server environment" : "dashboard"} key. No generation was started.`,
      ),
    onError: () => setNotice({ tone: "bad", text: "The request failed." }),
  });
  const remove = useMutation({
    gcTime: 0,
    mutationFn: () => removeKey({ data: { allowPending: anyway } }),
    onSuccess: (r) => finish(r, () => "Dashboard key removed."),
    onError: () => setNotice({ tone: "bad", text: "The request failed." }),
  });
  const s = data.topapi;
  const busy = save.isPending || test.isPending || remove.isPending;
  const has = s.source === "dashboard" || s.source === "env";
  return (
    <section
      aria-labelledby={`${fieldId}-title`}
      className="rounded-xl border border-border bg-card p-4"
    >
      <div className="flex items-start gap-3">
        <span className="grid size-9 place-items-center rounded-lg bg-primary/15 text-primary">
          <KeyRound className="size-4" />
        </span>
        <div>
          <h2 id={`${fieldId}-title`} className="text-sm font-semibold">
            TopAPI
          </h2>
          <p className="text-xs text-muted-foreground">
            One key serves both TopAPI images and TopAPI · Omni Flash video.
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
      <dl className="mt-4 grid gap-3 rounded-lg border p-3 text-sm sm:grid-cols-2">
        <div>
          <dt className="text-xs text-muted-foreground">Status</dt>
          <dd>
            <span
              data-testid="topapi-key-source"
              className={`rounded px-1.5 py-0.5 text-xs ${SOURCE_TONE[s.source]}`}
            >
              {SOURCE_LABEL[s.source]}
            </span>
          </dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">Last changed</dt>
          <dd>
            {s.dashboardStored && s.changedAt
              ? timeAgo(s.changedAt)
              : s.source === "env"
                ? "Managed in server settings"
                : "Never"}
          </dd>
        </div>
        <p className="text-xs text-muted-foreground sm:col-span-2">
          {SOURCE_HINT[s.source]}
          {s.source === "dashboard" && s.envPresent
            ? " TOPAPI_API_KEY is also set and would be used only if this key is removed."
            : ""}
        </p>
      </dl>
      {s.inFlight > 0 ? (
        <p className="mt-3 rounded-lg bg-warning/10 p-3 text-sm">
          {s.inFlight} TopAPI job(s) in progress.
        </p>
      ) : null}
      <form
        className="mt-4 space-y-2"
        autoComplete="off"
        onSubmit={(e) => {
          e.preventDefault();
          if (typed && s.canStore) save.mutate();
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
            disabled={!s.canStore || busy}
            placeholder="Paste the key"
            onInput={(e) => setTyped(!!e.currentTarget.value.trim())}
            className="font-mono"
          />
          <Button type="submit" disabled={!typed || !s.canStore || busy}>
            {save.isPending ? "Testing…" : s.dashboardStored ? "Test & replace" : "Test & save"}
          </Button>
        </div>
      </form>
      <div className="mt-4 flex gap-2">
        <Button
          variant="outline"
          disabled={!has || !s.canStore || busy}
          onClick={() => test.mutate()}
        >
          {test.isPending ? "Testing…" : "Test saved connection"}
        </Button>
        <AlertDialog>
          <AlertDialogTrigger asChild>
            <Button
              variant="outline"
              disabled={!s.dashboardStored || !s.canStore || busy}
              className="text-destructive"
            >
              Remove dashboard key
            </Button>
          </AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Remove dashboard key?</AlertDialogTitle>
              <AlertDialogDescription>The removed key cannot be recovered.</AlertDialogDescription>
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
            className={`flex gap-2 text-sm ${notice.tone === "bad" ? "text-destructive" : "text-primary"}`}
          >
            {notice.tone === "bad" ? (
              <CircleAlert className="size-4" />
            ) : (
              <CircleCheck className="size-4" />
            )}
            {notice.text}
          </p>
        ) : null}
      </div>
    </section>
  );
}

function AudioProviderPanel() {
  const [available, setAvailable] = useState(false);
  useEffect(() => {
    void import("@/lib/admin.functions")
      .then((m) =>
        setAvailable(
          typeof m.audioProviderMetadataFn === "function" &&
            typeof m.audioProviderActionFn === "function",
        ),
      )
      .catch(() => setAvailable(false));
  }, []);
  if (!available) return null;
  return <AudioProviderLoaded />;
}
function AudioProviderLoaded() {
  const query = useQuery({
    queryKey: ["admin", "audio-provider-keys"],
    queryFn: () => import("@/lib/admin.functions").then((m) => m.audioProviderMetadataFn()),
    refetchInterval: 30_000,
  });
  return (
    <section className="rounded-xl border border-border bg-card p-4">
      <h2 className="text-sm font-semibold">Audio generation keys</h2>
      <p className="mt-1 text-xs text-muted-foreground">
        Keys are stored encrypted on the server and never returned to the browser.
      </p>
      {query.data ? (
        <AudioProviderControls initial={query.data} />
      ) : (
        <p className="mt-3 text-sm text-muted-foreground">Loading audio provider settings…</p>
      )}
    </section>
  );
}

function AudioProviderControls({
  initial,
}: {
  initial: {
    version: number;
    musicPrimary: string;
    musicFallbackEnabled: boolean;
    vibi: { enabled: boolean; configured: boolean; defaultVoiceId: string; defaultModelId: string };
    mysandboxSuno: { enabled: boolean; configured: boolean; defaultModel: string };
  };
}) {
  const qc = useQueryClient();
  const invoke = useServerFn(async (args: unknown) =>
    import("@/lib/admin.functions").then((m) =>
      (m.audioProviderActionFn as (a: unknown) => Promise<{ ok: boolean }>)(args),
    ),
  );
  const [vibiKey, setVibiKey] = useState("");
  const [sunoKey, setSunoKey] = useState("");
  const [voice, setVoice] = useState(initial.vibi.defaultVoiceId);
  const [model, setModel] = useState(initial.vibi.defaultModelId);
  const [sunoModel, setSunoModel] = useState(initial.mysandboxSuno.defaultModel);
  const [primary, setPrimary] = useState(initial.musicPrimary);
  const [fallback, setFallback] = useState(initial.musicFallbackEnabled);
  const [enabledV, setEnabledV] = useState(initial.vibi.enabled);
  const [enabledS, setEnabledS] = useState(initial.mysandboxSuno.enabled);
  const [notice, setNotice] = useState("");
  const run = async (
    action: "save" | "test" | "remove" | "settings",
    provider: "vibi" | "mysandbox_suno",
  ) => {
    setNotice("");
    const trimmedKey = (provider === "vibi" ? vibiKey : sunoKey).trim();
    try {
      const r = await invoke({
        data: {
          action,
          provider,
          version: initial.version,
          ...((action === "save" || action === "test") && trimmedKey.length > 0
            ? { key: trimmedKey }
            : {}),
          enabled: provider === "vibi" ? enabledV : enabledS,
          voice,
          model: provider === "vibi" ? model : sunoModel,
          musicPrimary: primary as "topapi" | "mysandbox_suno",
          fallback,
        },
      });
      setNotice(r.ok ? "Settings saved." : "Could not apply that change.");
      if (r.ok) {
        if (action === "save") {
          if (provider === "vibi") setVibiKey("");
          else setSunoKey("");
        }
        await qc.invalidateQueries({ queryKey: ["admin", "audio-provider-keys"] });
      }
    } catch {
      setNotice("Request failed. No key was retained.");
    }
  };
  return (
    <div className="mt-4 grid gap-5">
      <div className="grid gap-3 md:grid-cols-2">
        <div className="min-w-0 rounded-lg border p-3">
          <h3 className="text-sm font-medium">Vibi TTS</h3>
          <p className="text-xs text-muted-foreground">
            {initial.vibi.configured ? "Key configured" : "No key configured"} ·{" "}
            {enabledV ? "Enabled" : "Disabled"}
          </p>
          <Input
            type="password"
            autoComplete="new-password"
            aria-label="Vibi API key"
            placeholder="Paste API key"
            value={vibiKey}
            onChange={(e) => setVibiKey(e.target.value)}
          />
          <VibiDefaults
            configured={initial.vibi.configured}
            draft={vibiKey}
            voice={voice}
            model={model}
            setVoice={setVoice}
            setModel={setModel}
          />
          <label className="mt-2 flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={enabledV}
              onChange={(e) => setEnabledV(e.target.checked)}
            />
            Enabled
          </label>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button onClick={() => void run("save", "vibi")} disabled={vibiKey.length < 10}>
              Save key
            </Button>
            <Button variant="outline" onClick={() => void run("test", "vibi")}>
              Test
            </Button>
            <Button variant="outline" onClick={() => void run("settings", "vibi")}>
              Update settings
            </Button>
            <Button variant="outline" onClick={() => void run("remove", "vibi")}>
              Remove
            </Button>
          </div>
        </div>
        <div className="rounded-lg border p-3">
          <h3 className="text-sm font-medium">MySandbox Suno</h3>
          <p className="text-xs text-muted-foreground">
            {initial.mysandboxSuno.configured ? "Key configured" : "No key configured"} ·{" "}
            {enabledS ? "Enabled" : "Disabled"}
          </p>
          <Input
            type="password"
            autoComplete="new-password"
            placeholder="Paste API key"
            value={sunoKey}
            onChange={(e) => setSunoKey(e.target.value)}
          />
          <Label className="mt-2 block">Default model</Label>
          <Input value={sunoModel} onChange={(e) => setSunoModel(e.target.value)} />
          <label className="mt-2 flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={enabledS}
              onChange={(e) => setEnabledS(e.target.checked)}
            />
            Enabled
          </label>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button
              onClick={() => void run("save", "mysandbox_suno")}
              disabled={sunoKey.length < 10}
            >
              Save key
            </Button>
            <Button variant="outline" onClick={() => void run("test", "mysandbox_suno")}>
              Test
            </Button>
            <Button variant="outline" onClick={() => void run("settings", "mysandbox_suno")}>
              Update settings
            </Button>
            <Button variant="outline" onClick={() => void run("remove", "mysandbox_suno")}>
              Remove
            </Button>
          </div>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-3 border-t pt-3">
        <Label>Music primary</Label>
        <select
          className="rounded-md border bg-background p-2 text-sm"
          value={primary}
          onChange={(e) => setPrimary(e.target.value)}
        >
          <option value="mysandbox_suno">MySandbox Suno → TopAPI</option>
          <option value="topapi">TopAPI → MySandbox Suno</option>
        </select>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={fallback}
            onChange={(e) => setFallback(e.target.checked)}
          />
          Allow fallback
        </label>
        <Button variant="outline" onClick={() => void run("settings", "vibi")}>
          Save routing
        </Button>
        <span aria-live="polite" className="text-sm">
          {notice}
        </span>
      </div>
    </div>
  );
}

const fallbackModels = [
  "eleven_v4",
  "eleven_v3",
  "eleven_multilingual_v2",
  "eleven_flash_v2_5",
  "speech-2.8-hd",
  "speech-2.8-turbo",
  "capcut",
];

type VibiCatalog = Extract<Awaited<ReturnType<typeof listAdminVibiCatalogFn>>, { ok: true }>;

function VibiDefaults({
  configured,
  draft,
  voice,
  model,
  setVoice,
  setModel,
}: {
  configured: boolean;
  draft: string;
  voice: string;
  model: string;
  setVoice: (id: string) => void;
  setModel: (id: string) => void;
}) {
  const id = useId();
  const listCatalog = useServerFn(listAdminVibiCatalogFn);
  const [catalog, setCatalog] = useState<VibiCatalog | null>(null);
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const request = useRef(0);
  const invalidate = useCallback(() => {
    request.current++;
  }, []);
  const load = useCallback(
    async (data: { search?: string; refresh?: boolean; apiKey?: string }) => {
      const current = ++request.current;
      setLoading(true);
      setFailed(false);
      try {
        const result = await listCatalog({ data });
        if (current !== request.current) return;
        if (result.ok) setCatalog(result);
        else setFailed(true);
      } catch {
        if (current === request.current) setFailed(true);
      } finally {
        if (current === request.current) setLoading(false);
      }
    },
    [listCatalog],
  );

  useEffect(() => {
    setCatalog(null);
    setFailed(false);
    setLoading(false);
    return invalidate;
  }, [configured, draft, invalidate]);

  // A draft is never sent by a timer or kept in a query key. Search it locally.
  const query = draft ? "" : search.trim();
  useEffect(() => {
    if (!configured || draft) return;
    const timer = window.setTimeout(() => void load({ search: query }), query ? 300 : 0);
    return () => {
      window.clearTimeout(timer);
      invalidate();
    };
  }, [configured, draft, query, load, invalidate]);

  const models = new Map(catalog?.models.map((m) => [m.id, m.name]));
  for (const key of fallbackModels) if (!models.has(key)) models.set(key, key);
  const voices = (catalog?.voices ?? [])
    .filter(
      (v) =>
        !draft ||
        [v.name, v.voiceId, v.gender, v.accent].some((field) =>
          field?.toLowerCase().includes(search.trim().toLowerCase()),
        ),
    )
    .map(({ voiceId, ...v }) => ({ ...v, id: voiceId }));

  return (
    <div className="my-3 grid min-w-0 gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs text-muted-foreground" role="status">
          {loading
            ? "Loading catalog…"
            : failed
              ? "Catalog unavailable. Choose a fallback model or enter IDs manually."
              : catalog
                ? `${catalog.models.length} models · ${voices.length} voices`
                : draft
                  ? "Refresh to use the unsaved key."
                  : "Add a key to load the catalog."}
        </span>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={loading || (draft ? draft.trim().length < 10 : !configured)}
          onClick={() =>
            void load({ refresh: true, ...(draft ? { apiKey: draft.trim() } : { search: query }) })
          }
        >
          Refresh list
        </Button>
      </div>
      <Label htmlFor={`${id}-model`}>Default model</Label>
      <select
        id={`${id}-model`}
        className="min-w-0 w-full rounded-md border bg-background p-2 text-sm"
        value={models.has(model) ? model : ""}
        onChange={(e) => setModel(e.target.value)}
      >
        {[...models].map(([key, name]) => (
          <option key={key} value={key}>
            {name && name !== key ? `${name} (${key})` : key}
          </option>
        ))}
        <option value="">Custom model ID</option>
      </select>
      <Label htmlFor={`${id}-custom`} className="text-xs text-muted-foreground">
        Model ID · edit to use a custom model
      </Label>
      <Input
        id={`${id}-custom`}
        maxLength={100}
        value={model}
        onChange={(e) => setModel(e.target.value)}
      />
      <fieldset className="min-w-0">
        <legend className="mb-2 text-sm font-medium">Default voice</legend>
        <VoicePicker
          admin
          voices={voices}
          value={voice}
          onChange={setVoice}
          search={search}
          onSearch={setSearch}
          loading={loading}
        />
      </fieldset>
      <Label htmlFor={`${id}-voice`} className="text-xs text-muted-foreground">
        Voice ID · manual override
      </Label>
      <Input
        id={`${id}-voice`}
        maxLength={200}
        value={voice}
        onChange={(e) => setVoice(e.target.value)}
      />
    </div>
  );
}
