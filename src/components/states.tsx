import { useRouter, type ErrorComponentProps } from "@tanstack/react-router";
import { TriangleAlert, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";

export function PageHeader({
  title,
  lead,
  action,
}: {
  title: string;
  lead?: string;
  action?: ReactNode;
}) {
  return (
    <div className="mb-5 grid grid-cols-[minmax(0,1fr)_auto] items-end gap-3">
      <div className="min-w-0">
        <h1 className="text-xl font-semibold tracking-tight sm:text-2xl">{title}</h1>
        {lead ? <p className="mt-1 text-sm text-muted-foreground">{lead}</p> : null}
      </div>
      {action}
    </div>
  );
}

export function EmptyState({
  icon: Icon,
  title,
  children,
}: {
  icon: LucideIcon;
  title: string;
  children?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center rounded-xl border border-dashed border-border px-6 py-14 text-center">
      <div className="mb-4 grid size-11 place-items-center rounded-full bg-secondary text-primary">
        <Icon className="size-5" aria-hidden />
      </div>
      <h2 className="text-base font-medium">{title}</h2>
      {children ? (
        <div className="mt-2 max-w-sm space-y-4 text-sm text-muted-foreground">{children}</div>
      ) : null}
    </div>
  );
}

export function LoadingRows({ rows = 4, label }: { rows?: number; label: string }) {
  return (
    <div role="status" aria-label={label} className="space-y-3">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="h-20 animate-pulse rounded-xl bg-card" />
      ))}
      <span className="sr-only">{label}</span>
    </div>
  );
}

export function RouteError({ error, reset }: ErrorComponentProps) {
  const router = useRouter();
  const forbidden = error instanceof Error && error.message.includes("Forbidden");
  return (
    <div
      role="alert"
      className="flex flex-col items-center rounded-xl border border-destructive/30 bg-destructive/5 px-6 py-12 text-center"
    >
      <TriangleAlert className="mb-3 size-6 text-destructive" aria-hidden />
      <h2 className="text-base font-medium">
        {forbidden ? "This area is for operators only" : "This didn't load"}
      </h2>
      <p className="mt-2 max-w-sm text-sm text-muted-foreground">
        {forbidden
          ? "Your account doesn't have the operator role."
          : "Something went wrong while loading. Nothing was changed."}
      </p>
      {forbidden ? null : (
        <Button
          variant="outline"
          className="mt-5"
          onClick={() => {
            void router.invalidate();
            reset();
          }}
        >
          Try again
        </Button>
      )}
    </div>
  );
}

const TONES: Record<string, string> = {
  queued: "bg-secondary text-foreground",
  dispatching: "bg-accent text-accent-foreground",
  running: "bg-accent text-accent-foreground",
  needs_review: "bg-warning/15 text-warning",
  succeeded: "bg-primary/15 text-primary",
  approved: "bg-primary/15 text-primary",
  pending: "bg-warning/15 text-warning",
  failed: "bg-destructive/15 text-destructive",
  rejected: "bg-destructive/15 text-destructive",
  canceled: "bg-secondary text-muted-foreground",
};
export function StatusPill({ status, label }: { status: string; label?: string }) {
  const live = status === "running" || status === "dispatching";
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium ${TONES[status] ?? "bg-secondary"}`}
    >
      {live ? (
        <span className="size-1.5 animate-pulse rounded-full bg-current" aria-hidden />
      ) : null}
      {label ?? status}
    </span>
  );
}

export function timeAgo(iso: string): string {
  const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return new Date(iso).toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}
