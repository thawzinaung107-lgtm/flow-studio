import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { MailCheck } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { z } from "zod";
import { FlowMark } from "@/components/flow-mark";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useAuth } from "@/hooks/use-auth";
import { supabase } from "@/integrations/supabase/client";
import { normalizePhone } from "@/lib/phone";

export const Route = createFileRoute("/auth")({
  head: () => ({
    meta: [
      { title: "Sign in · Scene Flow" },
      { name: "description", content: "Sign in or create a Scene Flow account to generate, queue prompts and keep a private library." },
      { property: "og:title", content: "Sign in · Scene Flow" },
      { property: "og:description", content: "Sign in or create a Scene Flow account to generate, queue prompts and keep a private library." },
      { property: "og:type", content: "website" },
      { name: "robots", content: "noindex" },
    ],
  }),
  component: AuthPage,
});

type Mode = "signin" | "signup" | "forgot";
const credentials = z.object({
  email: z.string().trim().email("Enter a valid email address").max(255),
  password: z.string().min(8, "Use at least 8 characters").max(72),
});

function AuthPage() {
  const { user, ready } = useAuth();
  const navigate = useNavigate();
  const [mode, setMode] = useState<Mode>("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [phone, setPhone] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState<string | null>(null);

  useEffect(() => {
    if (ready && user) void navigate({ to: "/", replace: true });
  }, [ready, user, navigate]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    const parsed =
      mode === "forgot"
        ? credentials.pick({ email: true }).safeParse({ email })
        : credentials.safeParse({ email, password });
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? "Check the form");
      return;
    }
    const normalizedPhone = mode === "signup" ? normalizePhone(phone) : null;
    if (mode === "signup" && !normalizedPhone) {
      setError("Enter your phone number, for example 09 123 456 789");
      return;
    }
    setBusy(true);
    try {
      if (mode === "signin") {
        const { error: e } = await supabase.auth.signInWithPassword({ email: parsed.data.email, password });
        if (e) setError(e.message === "Email not confirmed" ? "Confirm your email first. Check your inbox for the link." : "That email and password don't match.");
      } else if (mode === "signup") {
        const { data, error: e } = await supabase.auth.signUp({
          email: parsed.data.email,
          password,
          options: { emailRedirectTo: window.location.origin, data: { phone: normalizedPhone } },
        });
        if (e) setError(e.message);
        else if (!data.session) setSent("We sent a confirmation link to your email. Open it to finish creating your account.");
      } else {
        const { error: e } = await supabase.auth.resetPasswordForEmail(parsed.data.email, {
          redirectTo: `${window.location.origin}/reset-password`,
        });
        if (e) setError(e.message);
        else setSent("If that address has an account, a reset link is on its way.");
      }
    } finally {
      setBusy(false);
    }
  }

  const title = mode === "signin" ? "Welcome back" : mode === "signup" ? "Create your account" : "Reset your password";

  return (
    <div className="mx-auto w-full max-w-sm py-6 sm:py-14">
      <FlowMark className="-ml-3 mb-2 size-16" />
      <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
      <p className="mt-1 text-sm text-muted-foreground">
        {mode === "forgot" ? "We'll email you a link to choose a new one." : "Generating, queues and your private library need an account."}
      </p>

      {sent ? (
        <div role="status" className="mt-6 rounded-xl border border-border bg-card p-5">
          <MailCheck className="mb-3 size-5 text-primary" aria-hidden />
          <p className="text-sm">{sent}</p>
          <Button variant="outline" className="mt-4 w-full" onClick={() => { setSent(null); setMode("signin"); }}>
            Back to sign in
          </Button>
        </div>
      ) : (
        <form onSubmit={submit} className="mt-6 space-y-4" noValidate>
          <div className="space-y-1.5">
            <Label htmlFor="email">Email</Label>
            <Input id="email" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} className="h-11" />
          </div>
          {mode === "signup" ? (
            <div className="space-y-1.5">
              <Label htmlFor="phone">Phone number</Label>
              <Input id="phone" type="tel" autoComplete="tel" inputMode="tel" required placeholder="09 123 456 789" value={phone} onChange={(e) => setPhone(e.target.value)} className="h-11" />
              <p className="text-xs text-muted-foreground">For account and payment contact only. No code is sent to it.</p>
            </div>
          ) : null}
          {mode !== "forgot" ? (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <Label htmlFor="password">Password</Label>
                {mode === "signin" ? (
                  <button type="button" className="focus-ring rounded text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline" onClick={() => { setMode("forgot"); setError(null); }}>
                    Forgot password?
                  </button>
                ) : null}
              </div>
              <Input
                id="password"
                type="password"
                autoComplete={mode === "signin" ? "current-password" : "new-password"}
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="h-11"
              />
            </div>
          ) : null}
          {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
          <Button type="submit" className="h-11 w-full" disabled={busy}>
            {busy ? "One moment…" : mode === "signin" ? "Sign in" : mode === "signup" ? "Create account" : "Send reset link"}
          </Button>
          <p className="text-center text-sm text-muted-foreground">
            {mode === "signin" ? "New here? " : "Already have an account? "}
            <button
              type="button"
              className="focus-ring rounded font-medium text-primary underline-offset-4 hover:underline"
              onClick={() => { setMode(mode === "signin" ? "signup" : "signin"); setError(null); }}
            >
              {mode === "signin" ? "Create an account" : "Sign in"}
            </button>
          </p>
        </form>
      )}
      <p className="mt-8 text-center text-xs text-muted-foreground">
        <Link to="/" className="focus-ring rounded underline-offset-4 hover:underline">Keep exploring without an account</Link>
      </p>
    </div>
  );
}
