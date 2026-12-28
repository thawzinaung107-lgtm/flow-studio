import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";

export function WorkbenchHealthBar({
  title,
  ready,
  total,
  refunded,
  canceled = 0,
  loading = 0,
  locked,
  onRender,
  children,
  completed,
}: {
  title: string;
  ready: number;
  total: number;
  refunded: number;
  canceled?: number;
  loading?: number;
  locked: boolean;
  onRender: () => void;
  children?: React.ReactNode;
  completed?: boolean;
}) {
  const canRender = total > 0 && ready === total && !locked;
  const remaining = Math.max(0, total - ready - refunded - canceled - loading);
  const counts = [
    loading && `${loading} loading`,
    refunded && `${refunded} refunded`,
    canceled && `${canceled} canceled`,
    remaining && `${remaining} not generated`,
  ].filter(Boolean);
  return (
    <div className="sticky top-0 z-10 shrink-0 space-y-2 rounded-lg border border-border bg-card p-2 shadow-sm lg:p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="min-w-0 flex-1 truncate text-sm font-semibold">{title}</h2>
        {children}
        {!completed && (
          <Button
            className="hidden lg:inline-flex"
            size="sm"
            disabled={!canRender}
            onClick={onRender}
          >
            Compose / Render
          </Button>
        )}
      </div>
      <div className="flex flex-wrap justify-between gap-2 text-xs text-muted-foreground">
        <span>
          {ready} / {total} scenes ready
        </span>
        <span>{counts.join(" · ")}</span>
      </div>
      <Progress value={total ? (ready / total) * 100 : 0} aria-label="Scenes ready" />
      {!canRender && !completed && (
        <p className="hidden text-xs text-muted-foreground lg:block">
          {locked
            ? "Finish the current action and save changes to render."
            : "Generate all scenes before rendering."}
        </p>
      )}
    </div>
  );
}
