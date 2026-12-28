import { cn } from "@/lib/utils";

export function LoadingProgress({
  value,
  label,
  size = "md",
  className,
}: {
  value: number;
  label?: string;
  size?: "sm" | "md";
  className?: string;
}) {
  const progress = Math.min(100, Math.max(0, Math.round(value)));
  const active = progress > 0 && progress < 100;
  return (
    <div className={cn("space-y-1", className)}>
      <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
        <span>{label}</span>
        <span className="tabular-nums">{progress}%</span>
      </div>
      <div
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={progress}
        aria-label={label ?? "Progress"}
        className={cn(
          "w-full overflow-hidden rounded-full bg-secondary",
          size === "sm" ? "h-1.5" : "h-2",
        )}
      >
        <div
          className={cn(
            "h-full rounded-full bg-primary motion-safe:transition-[width] duration-700 ease-out",
            active && "motion-safe:animate-pulse",
          )}
          style={{ width: `${progress}%` }}
        />
      </div>
    </div>
  );
}
