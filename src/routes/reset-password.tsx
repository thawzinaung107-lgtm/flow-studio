import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useState, type FormEvent } from "react";
import { toast } from "sonner";
import { FlowMark } from "@/components/flow-mark";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { supabase } from "@/integrations/supabase/client";

export const Route = createFileRoute("/reset-password")({
  head: () => ({
    meta: [
      { title: "Choose a new password · Scene Flow" },
      { name: "description", content: "Set a new password for your Scene Flow account." },
      { property: "og:title", content: "Choose a new password · Scene Flow" },
      { property: "og:description", content: "Set a new password for your Scene Flow account." },
      { property: "og:type", content: "website" },
      { name: "robots", content: "noindex" },
    ],
  }),
  component: ResetPassword,
});

function ResetPassword() {
  const navigate = useNavigate();
  // "checking" until we know whether this visit came from a valid reset link.
  const [state, setState] = useState<"checking" | "ready" | "invalid">("checking");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const fromLink = window.location.hash.includes("type=recovery");
    let done = false;
    const { data } = supabase.auth.onAuthStateChange((event) => {
      if (event === "PASSWORD_RECOVERY") {
        done = true;
        setState("ready");
      }
    });
    void supabase.auth.getSession().then(({ data: s }) => {
      if (done) return;
      setState(fromLink && s.session ? "ready" : fromLink ? "checking" : "invalid");
    });
    const timer = window.setTimeout(
      () => setState((cur) => (cur === "checking" ? "invalid" : cur)),
      6000,
    );
    return () => {
      data.subscription.unsubscribe();
      window.clearTimeout(timer);
    };
  }, []);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    if (password.length < 8) return setError("Use at least 8 characters");
    if (password !== confirm) return setError("The two passwords don't match");
    setBusy(true);
    const { error: e } = await supabase.auth.updateUser({ password });
    setBusy(false);
    if (e) return setError(e.message);
    toast.success("Password updated");
    void navigate({ to: "/", replace: true });
  }

  return (
    <div className="mx-auto w-full max-w-sm py-6 sm:py-14">
      <FlowMark className="-ml-3 mb-2 size-16" />
      <h1 className="text-2xl font-semibold tracking-tight">Choose a new password</h1>
      {state === "checking" ? (
        <p role="status" className="mt-4 text-sm text-muted-foreground">
          Checking your reset link…
        </p>
      ) : state === "invalid" ? (
        <div className="mt-4 space-y-4">
          <p className="text-sm text-muted-foreground">
            This reset link is missing or has expired. Ask for a new one from the sign-in page.
          </p>
          <Button asChild variant="outline">
            <Link to="/auth">Back to sign in</Link>
          </Button>
        </div>
      ) : (
        <form onSubmit={submit} className="mt-6 space-y-4" noValidate>
          <div className="space-y-1.5">
            <Label htmlFor="new-password">New password</Label>
            <Input
              id="new-password"
              type="password"
              autoComplete="new-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="h-11"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="confirm-password">Repeat new password</Label>
            <Input
              id="confirm-password"
              type="password"
              autoComplete="new-password"
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
              className="h-11"
            />
          </div>
          {error ? (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          ) : null}
          <Button type="submit" className="h-11 w-full" disabled={busy}>
            {busy ? "Saving…" : "Save new password"}
          </Button>
        </form>
      )}
    </div>
  );
}
