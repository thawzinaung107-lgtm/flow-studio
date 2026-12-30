import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Sparkles } from "lucide-react";
import { useRef, useState } from "react";
import { muse2ApiActionFn, muse2ApiMetadataFn } from "@/lib/muse2api-admin.functions";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Label } from "./ui/label";
import { Switch } from "./ui/switch";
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
} from "./ui/alert-dialog";

const messages: Record<string, string> = {
  stale: "Settings changed elsewhere. Review the latest settings before retrying.",
  invalid_url: "Enter a public HTTPS base URL without credentials or query parameters.",
  reenter_key: "Enter the API key again and use Save Key for a new destination.",
  bad_key: "Check the API key and enter it only in the password field.",
  auth: "The connection test failed. Check the API key.",
  vault_unavailable: "Vault is unavailable. Please try again later.",
};

export function Muse2ApiPanel() {
  const load = useServerFn(muse2ApiMetadataFn);
  const action = useServerFn(muse2ApiActionFn);
  const client = useQueryClient();
  const query = useQuery({
    queryKey: ["admin", "muse2api"],
    queryFn: () => load(),
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [typed, setTyped] = useState(false);
  const password = useRef<HTMLInputElement>(null);
  const url = useRef<HTMLInputElement>(null);
  const [enabled, setEnabled] = useState<boolean>();
  const row = query.data;

  async function run(kind: "save" | "settings" | "test" | "remove") {
    if (!row || busy) return;
    const key = password.current?.value.trim() ?? "";
    const version = row.version;
    const baseUrl = url.current?.value.trim() ?? "";
    const fields = {
      baseUrl,
      version,
      enabled: enabled ?? row.enabled,
    };
    if ((kind === "save" || (kind === "test" && key)) && key.length < 10)
      return setNotice("Enter an API key of at least 10 characters.");
    setNotice("");
    setBusy(true);
    try {
      const data =
        kind === "remove"
          ? { action: kind, version }
          : kind === "test"
            ? { action: kind, version, baseUrl, ...(key ? { key } : {}) }
            : kind === "save"
              ? { action: kind, ...fields, key }
              : { action: kind, ...fields };
      const result = await action({ data });
      if (!result.ok) {
        setNotice(
          messages[result.code] ?? "Connection test failed. Check the base URL and API key.",
        );
        if (result.code === "stale") {
          setEnabled(undefined);
          setTyped(false);
          await query.refetch();
        }
      } else if (kind === "test") {
        setNotice("Connection successful.");
      } else {
        setNotice(
          kind === "remove" ? "Key removed. Muse2API is disabled." : "Muse2API settings saved.",
        );
        setEnabled(undefined);
        await query.refetch();
        for (const name of ["editor-projects", "editor-project"])
          void client.invalidateQueries({ queryKey: [name] });
      }
    } catch {
      setNotice("Request failed. Check the settings and try again.");
    } finally {
      if (kind !== "test") {
        if (password.current) password.current.value = "";
        setTyped(false);
      }
      setBusy(false);
    }
  }

  return (
    <section
      aria-labelledby="muse2api-title"
      className="space-y-4 rounded-xl border border-border bg-card p-4"
    >
      <div className="flex items-start gap-3">
        <span className="grid size-9 place-items-center rounded-lg bg-primary/15 text-primary">
          <Sparkles className="size-4" aria-hidden />
        </span>
        <div>
          <h2 id="muse2api-title" className="text-sm font-semibold">
            Muse2API
          </h2>
          <p className="text-xs text-muted-foreground">
            Image and video generation via Muse2API. For text assistance, use muse-spark in the
            Editor LLM panel above.
          </p>
        </div>
      </div>
      {query.isError ? (
        <Button variant="outline" onClick={() => void query.refetch()}>
          Muse2API settings unavailable · Retry
        </Button>
      ) : !row ? (
        <p role="status">Loading Muse2API settings…</p>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="rounded-full bg-secondary px-2 py-1">
              {row.configured ? "Configured" : "Not configured"}
            </span>
            <span className="rounded-full bg-secondary px-2 py-1">
              {row.enabled ? "Enabled" : "Disabled"}
            </span>
            <span className="text-muted-foreground">
              Last updated: {row.updatedAt ? new Date(row.updatedAt).toLocaleString() : "Never"}
            </span>
          </div>
          <fieldset key={row.version} disabled={busy || query.isFetching} className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-2">
              <Label className="grid gap-2">
                Base URL
                <Input
                  type="url"
                  ref={url}
                  defaultValue={row.baseUrl}
                  maxLength={500}
                  placeholder="https://example.invalid/v1"
                />
              </Label>
              <Label className="grid gap-2">
                API Key
                <Input
                  ref={password}
                  type="password"
                  autoComplete="new-password"
                  maxLength={2048}
                  placeholder={row.configured ? "Enter a replacement key" : "Enter API key"}
                  onChange={(e) => setTyped(!!e.target.value.trim())}
                />
              </Label>
              <Label className="flex items-center gap-2">
                <Switch checked={enabled ?? row.enabled} onCheckedChange={setEnabled} /> Enable
                Muse2API
              </Label>
            </div>
            <p className="text-xs text-muted-foreground">
              Save Key tests the connection and stores the key in Vault. Leave the key blank to test
              the saved connection or update settings.
            </p>
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                variant="outline"
                disabled={!typed && !row.configured}
                onClick={() => void run("test")}
              >
                Test
              </Button>
              <Button size="sm" disabled={!typed} onClick={() => void run("save")}>
                Save Key
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={typed}
                onClick={() => void run("settings")}
              >
                Save Settings
              </Button>
              <AlertDialog>
                <AlertDialogTrigger asChild>
                  <Button size="sm" variant="destructive" disabled={!row.configured}>
                    Remove Key
                  </Button>
                </AlertDialogTrigger>
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle>Remove the Muse2API key?</AlertDialogTitle>
                    <AlertDialogDescription>
                      This deletes the key from Vault and disables Muse2API for all users.
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel>Cancel</AlertDialogCancel>
                    <AlertDialogAction onClick={() => void run("remove")}>
                      Confirm removal
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            </div>
          </fieldset>
        </>
      )}
      {(busy || notice) && (
        <p role="status" className="text-sm">
          {busy ? "Working…" : notice}
        </p>
      )}
    </section>
  );
}
