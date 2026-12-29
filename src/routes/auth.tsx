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
      {
        name: "description",
        content:
          "Sign in or create a Scene Flow account to generate, queue prompts and keep a private library.",
      },
      { property: "og:title", content: "Sign in · Scene Flow" },
      {
        property: "og:description",
        content:
          "Sign in or create a Scene Flow account to generate, queue prompts and keep a private library.",
      },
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
        const { error: e } = await supabase.auth.signInWithPassword({
          email: parsed.data.email,
          password,
        });
        if (e)
          setError(
            e.message === "Email not confirmed"
              ? "Confirm your email first. Check your inbox for the link."
              : "That email and password don't match.",
          );
      } else if (mode === "signup") {
        const { data, error: e } = await supabase.auth.signUp({
          email: parsed.data.email,
          password,
          options: { emailRedirectTo: window.location.origin, data: { phone: normalizedPhone } },
        });
        if (e) setError(e.message);
        else if (!data.session)
          setSent(
            "We sent a confirmation link to your email. Open it to finish creating your account.",
          );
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

  async function google() {
    setError(null);
    const { error: e } = await supabase.auth.signInWithOAuth({
      provider: "google",
      options: { redirectTo: window.location.origin },
    });
    if (e) setError("Google sign-in isn't available right now. Use email instead.");
  }

  const title =
    mode === "signin"
      ? "Welcome back"
      : mode === "signup"
        ? "Create your account"
        : "Reset your password";

  return (
    <div className="mx-auto w-full max-w-sm py-6 sm:py-14">
      <FlowMark className="-ml-3 mb-2 size-16" />
      <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
      <p className="mt-1 text-sm text-muted-foreground">
        {mode === "forgot"
          ? "We'll email you a link to choose a new one."
          : "Generating, queues and your private library need an account."}
      </p>

      {sent ? (
        <div role="status" className="mt-6 rounded-xl border border-border bg-card p-5">
          <MailCheck className="mb-3 size-5 text-primary" aria-hidden />
          <p className="text-sm">{sent}</p>
          <Button
            variant="outline"
            className="mt-4 w-full"
            onClick={() => {
              setSent(null);
              setMode("signin");
            }}
          >
            Back to sign in
          </Button>
        </div>
      ) : (
        <form onSubmit={submit} className="mt-6 space-y-4" noValidate>
          <div className="space-y-1.5">
            <Label htmlFor="email">Email</Label>
            <Input
              id="email"
              type="email"
              autoComplete="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="h-11"
            />
          </div>
          {mode === "signup" ? (
            <div className="space-y-1.5">
              <Label htmlFor="phone">Phone number</Label>
              <Input
                id="phone"
                type="tel"
                autoComplete="tel"
                inputMode="tel"
                required
                placeholder="09 123 456 789"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                className="h-11"
              />
              <p className="text-xs text-muted-foreground">
                For account and payment contact only. No code is sent to it.
              </p>
            </div>
          ) : null}
          {mode !== "forgot" ? (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <Label htmlFor="password">Password</Label>
                {mode === "signin" ? (
                  <button
                    type="button"
                    className="focus-ring rounded text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
                    onClick={() => {
                      setMode("forgot");
                      setError(null);
                    }}
                  >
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
          {error ? (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          ) : null}
          <Button type="submit" className="h-11 w-full" disabled={busy}>
            {busy
              ? "One moment…"
              : mode === "signin"
                ? "Sign in"
                : mode === "signup"
                  ? "Create account"
                  : "Send reset link"}
          </Button>
          {mode !== "forgot" ? (
            <>
              <div className="flex items-center gap-3 text-xs text-muted-foreground">
                <span className="h-px flex-1 bg-border" /> or{" "}
                <span className="h-px flex-1 bg-border" />
              </div>
              <Button
                type="button"
                variant="outline"
                className="h-11 w-full"
                onClick={() => void google()}
              >
                <svg viewBox="0 0 24 24" className="size-4" aria-hidden>
                  <path
                    fill="#4285F4"
                    d="M23.5 12.3c0-.9-.1-1.5-.3-2.2H12v4.3h6.5c-.1 1.1-.8 2.7-2.4 3.8l3.7 2.9c2.3-2.1 3.7-5.1 3.7-8.8z"
                  />
                  <path
                    fill="#34A853"
                    d="M12 24c3.2 0 5.9-1.1 7.9-2.9l-3.7-2.9c-1 .7-2.4 1.2-4.2 1.2-3.2 0-5.9-2.1-6.8-5L1.3 17.2C3.3 21.2 7.3 24 12 24z"
                  />
                  <path
                    fill="#FBBC05"
                    d="M5.2 14.4c-.2-.7-.4-1.5-.4-2.4s.1-1.7.4-2.4L1.3 6.8C.5 8.4 0 10.1 0 12s.5 3.6 1.3 5.2l3.9-2.8z"
                  />
                  <path
                    fill="#EA4335"
                    d="M12 4.7c1.8 0 3 .8 3.7 1.4l3.3-3.2C17.9 1.1 15.2 0 12 0 7.3 0 3.3 2.8 1.3 6.8l3.9 2.8c.9-2.9 3.6-4.9 6.8-4.9z"
                  />
                </svg>
                Continue with Google
              </Button>
            </>
          ) : null}
          <p className="text-center text-sm text-muted-foreground">
            {mode === "signin" ? "New here? " : "Already have an account? "}
            <button
              type="button"
              className="focus-ring rounded font-medium text-primary underline-offset-4 hover:underline"
              onClick={() => {
                setMode(mode === "signin" ? "signup" : "signin");
                setError(null);
              }}
            >
              {mode === "signin" ? "Create an account" : "Sign in"}
            </button>
          </p>
        </form>
      )}
      <p className="mt-8 text-center text-xs text-muted-foreground">
        <Link to="/" className="focus-ring rounded underline-offset-4 hover:underline">
          Keep exploring without an account
        </Link>
      </p>
    </div>
  );
}
