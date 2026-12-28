import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { premiumAdminFn, premiumAdminStatusFn, premiumSaveFn } from "@/lib/premium.functions";
import { DEFAULT_FINANCE, MODELS, OPTIONS, type Finance, type Prices } from "@/lib/premium-models";

const queryKey = ["admin", "premium-pricing"] as const;
const financeFields = [
  ["usdMmk", "MMK per USD"],
  ["packUsd", "Pack price (USD)"],
  ["packCredits", "Provider credits / pack"],
  ["mmkPerCredit", "MMK per retail credit"],
  ["margin", "Target margin (%)"],
] as const;
const units = {
  second: "Credits per second",
  fixed: "Credits per generation",
  base: "Base credits",
};
const legacyRates = [
  ["p480", "Seedance 2.5 · 480p", "second"],
  ["p720", "Seedance 2.5 · 720p", "second"],
  ["p1080", "Seedance 2.5 · 1080p", "second"],
  ["kling", "Kling 3.0 Video · 10s · 720p", "fixed"],
] as const;
type Settings = { prices: Prices; finance: Finance; enabled: string[] };
const format = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });

export function AdminPremiumPricing() {
  const client = useQueryClient();
  const load = useServerFn(premiumAdminFn);
  const loadStatus = useServerFn(premiumAdminStatusFn);
  const provider = useQuery({
    queryKey: ["admin", "premium-status"],
    queryFn: () => loadStatus(),
    retry: false,
    staleTime: 15_000,
  });
  const save = useServerFn(premiumSaveFn);
  const query = useQuery({ queryKey, queryFn: () => load() });
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [numbers, setNumbers] = useState<Partial<Record<keyof Finance, string>>>({});
  const [toggles, setToggles] = useState<Record<string, boolean>>({});
  // A server still on the original four-rate contract accepts only the flat prices object.
  const legacy = !query.data?.finance;
  const mutation = useMutation({
    mutationFn: async (settings: Settings) => {
      const data = legacy ? settings.prices : settings;
      if (!(await save({ data: data as Settings })).ok) throw new Error("Save failed");
    },
    onSuccess: (_, settings) => {
      client.setQueryData(queryKey, {
        ...query.data,
        ...(legacy ? { prices: settings.prices } : settings),
      });
      setDraft({});
      setNumbers({});
      setToggles({});
      void client.invalidateQueries({ queryKey: ["premium-catalog"] });
      void client.invalidateQueries({ queryKey: ["admin"] });
    },
  });

  const wallet = (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-muted/50 p-3 text-sm">
      <div>
        Provider balance (available){" "}
        <strong className="ml-2 tabular-nums">
          {provider.data?.balance == null
            ? provider.isPending
              ? "Loading…"
              : "Unavailable"
            : `${format.format(provider.data?.balance)} credits`}
        </strong>
      </div>
      <span
        className={
          provider.data?.connected
            ? "text-emerald-600 dark:text-emerald-400"
            : "text-muted-foreground"
        }
      >
        {provider.data?.connected
          ? "Connected"
          : provider.isPending
            ? "Connecting…"
            : "Disconnected"}
      </span>
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={provider.isFetching || mutation.isPending}
        onClick={() => void provider.refetch()}
      >
        {provider.isFetching ? "Refreshing…" : "Refresh balance"}
      </Button>
    </div>
  );
  if (query.isPending)
    return (
      <>
        {wallet}
        <p role="status">Loading Premium prices…</p>
      </>
    );
  if (!query.data?.ready)
    return (
      <>
        {wallet}
        <p role="alert">Premium pricing is unavailable.</p>
        <Button variant="outline" onClick={() => void query.refetch()}>
          Retry pricing
        </Button>
      </>
    );

  const current = query.data;
  const prices: Prices = { ...current.prices };
  const invalid = new Set<string>();
  for (const [key, value] of Object.entries(draft)) {
    prices[key] = value === "" ? null : Number(value);
    if (value !== "" && (!/^\d+$/.test(value) || Number(value) < 1 || Number(value) > 10000))
      invalid.add(key);
  }
  const finance: Finance = { ...(current.finance ?? DEFAULT_FINANCE) };
  const invalidFinance = new Set<keyof Finance>();
  for (const [key] of financeFields) {
    const raw = numbers[key];
    if (raw === undefined) continue;
    const value = Number(raw);
    finance[key] = value;
    if (
      !/^\d*\.?\d+$/.test(raw) ||
      !Number.isFinite(value) ||
      (key === "margin" ? value < 0 || value > 95 : value <= 0)
    )
      invalidFinance.add(key);
  }
  const enabled = MODELS.filter(({ key }) => toggles[key] ?? current.enabled?.includes(key)).map(
    ({ key }) => key,
  );
  const dirty =
    Object.keys(draft).some((key) => prices[key] !== current.prices[key]) ||
    (!legacy &&
      (financeFields.some(([key]) => finance[key] !== current.finance[key]) ||
        MODELS.some(({ key }) => enabled.includes(key) !== current.enabled.includes(key))));
  const costPerCredit = (finance.packUsd * finance.usdMmk) / finance.packCredits;
  const canCalculate = !invalidFinance.size && Number.isFinite(costPerCredit) && costPerCredit > 0;

  function rate(
    key: string,
    title: string,
    unit: keyof typeof units,
    providerCost?: number,
    model?: string,
  ) {
    const price = prices[key];
    const cost = providerCost === undefined || !canCalculate ? null : providerCost * costPerCredit;
    const target =
      cost === null
        ? null
        : Math.max(1, Math.ceil(cost / (finance.mmkPerCredit * (1 - finance.margin / 100))));
    const margin =
      cost !== null && price && !invalid.has(key)
        ? 100 * (1 - cost / (price * finance.mmkPerCredit))
        : null;
    const change = (value: string) => {
      mutation.reset();
      setDraft({ ...draft, [key]: value });
    };
    return (
      <div key={key} className="flex flex-col justify-end gap-1.5 text-sm">
        <label className="space-y-1">
          <span>
            {model && <span className="sr-only">{model} · </span>}
            {title}
          </span>
          <span className="block text-xs text-muted-foreground">{units[unit]}</span>
          <Input
            inputMode="numeric"
            placeholder="Disabled"
            aria-describedby="premium-guidance"
            aria-invalid={invalid.has(key)}
            disabled={mutation.isPending}
            value={draft[key] ?? price ?? ""}
            onChange={(event) => change(event.target.value)}
          />
        </label>
        {cost !== null && target !== null && (
          <>
            <p className="text-xs text-muted-foreground">
              Cost {format.format(cost)} MMK ·{" "}
              <span
                className={
                  margin !== null && margin < finance.margin
                    ? "text-amber-600 dark:text-amber-400"
                    : ""
                }
              >
                {margin === null ? "—" : `${format.format(margin)}%`} margin
              </span>
            </p>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={mutation.isPending || target > 10000 || price === target}
              aria-label={`Apply target rate for ${model} · ${title}`}
              onClick={() => change(String(target))}
            >
              {target > 10000 ? "Target exceeds 10,000" : `Use target · ${format.format(target)}`}
            </Button>
          </>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {wallet}
      {!legacy && (
        <>
          <section className="space-y-2">
            <h3 className="text-sm font-semibold">Margin calculator</h3>
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
              {financeFields.map(([key, label]) => (
                <label
                  key={key}
                  className="flex flex-col justify-end gap-1 text-xs text-muted-foreground"
                >
                  {label}
                  <Input
                    inputMode="decimal"
                    className="text-foreground"
                    value={numbers[key] ?? finance[key]}
                    aria-invalid={invalidFinance.has(key)}
                    disabled={mutation.isPending}
                    onChange={(event) => {
                      mutation.reset();
                      setNumbers({ ...numbers, [key]: event.target.value });
                    }}
                  />
                </label>
              ))}
            </div>
            {canCalculate ? (
              <p className="text-xs text-muted-foreground">
                {format.format(costPerCredit)} MMK per provider credit. Targets round up to whole
                retail credits. Apply a target to change its rate.
              </p>
            ) : (
              <p role="alert" className="text-sm text-destructive">
                Enter positive amounts and a margin from 0 to 95%.
              </p>
            )}
          </section>
        </>
      )}
      <p id="premium-guidance" className="text-sm text-muted-foreground">
        Enter whole credits from 1 to 10,000. Leave a price blank to disable that option.
        {!legacy &&
          " Turning off a model keeps its rates. Models under maintenance stay unavailable even when enabled."}
      </p>
      {legacy ? (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {legacyRates.map(([key, title, unit]) => rate(key, title, unit))}
        </div>
      ) : (
        MODELS.map((model) => {
          const active = enabled.includes(model.key);
          return (
            <section key={model.key} className="space-y-3 rounded-lg border border-border p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <h3 className="font-semibold">{model.label}</h3>
                  <span className="text-xs capitalize text-muted-foreground">{model.kind}</span>
                  {provider.data?.connected && !provider.data.available.includes(model.key) && (
                    <span className="text-xs text-amber-600 dark:text-amber-400">Maintenance</span>
                  )}
                </div>
                <label className="flex min-h-11 items-center gap-2 text-xs">
                  {active ? "Enabled" : "Disabled"}
                  <Switch
                    aria-label={`Enable ${model.label}`}
                    checked={active}
                    disabled={mutation.isPending}
                    onCheckedChange={(checked) => {
                      mutation.reset();
                      setToggles({ ...toggles, [model.key]: checked });
                    }}
                  />
                </label>
              </div>
              <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                {OPTIONS.filter((option) => option.model === model.key).map((option) =>
                  rate(option.key, option.label, option.unit, option.providerCost, model.label),
                )}
              </div>
            </section>
          );
        })
      )}
      <div className="sticky bottom-0 flex flex-wrap items-center gap-3 border-t bg-background/95 py-3 text-sm">
        <Button
          type="button"
          size="sm"
          disabled={!dirty || invalid.size > 0 || (!legacy && !canCalculate) || mutation.isPending}
          onClick={() => mutation.mutate({ prices, finance, enabled })}
        >
          {mutation.isPending ? "Saving…" : "Save Premium prices"}
        </Button>
        {invalid.size > 0 && <p role="alert">Rates must be whole credits from 1 to 10,000.</p>}
        {mutation.isSuccess && <p role="status">Premium prices saved.</p>}
        {mutation.isError && <p role="alert">Could not save Premium prices. Try again.</p>}
        {query.isRefetchError && <p role="alert">Refresh failed. Showing previous data.</p>}
      </div>
    </div>
  );
}
