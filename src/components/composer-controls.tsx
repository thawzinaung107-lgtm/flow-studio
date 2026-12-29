import { X } from "lucide-react";
import { Suspense, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { useIsMobile } from "@/hooks/use-mobile";

export function PanelLoading() {
  return (
    <div role="status" className="p-4 text-sm text-muted-foreground">
      Loading controls…
    </div>
  );
}

/** Arrow keys move between the options of a radio group, as people expect from one. */
export function radioKeys(e: KeyboardEvent<HTMLElement>) {
  const forward = e.key === "ArrowRight" || e.key === "ArrowDown";
  if (!forward && e.key !== "ArrowLeft" && e.key !== "ArrowUp") return;
  const radios = Array.from(
    e.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]:not([disabled])'),
  );
  const at = radios.indexOf(document.activeElement as HTMLElement);
  if (at < 0) return;
  e.preventDefault();
  const next = radios[(at + (forward ? 1 : -1) + radios.length) % radios.length];
  next?.focus();
  next?.click();
}

export function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
  className = "",
}: {
  label: string;
  value: T;
  options: readonly { value: T; label: ReactNode }[];
  onChange: (v: T) => void;
  className?: string;
}) {
  return (
    <div
      role="radiogroup"
      aria-label={label}
      onKeyDown={radioKeys}
      className={`inline-flex rounded-full bg-secondary p-0.5 ${className}`}
    >
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          tabIndex={value === o.value ? 0 : -1}
          onClick={() => onChange(o.value)}
          className="focus-ring inline-flex h-7 flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-full px-3 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground aria-checked:bg-primary aria-checked:text-primary-foreground"
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

interface PanelProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  /** The dock: the panel floats above it, and clicks inside it don't count as "outside". */
  anchorRef: RefObject<HTMLElement | null>;
  align: "start" | "center" | "end";
  children: ReactNode;
}

export function ResponsivePanel({
  open,
  onOpenChange,
  title,
  description,
  anchorRef,
  align,
  children,
}: PanelProps) {
  const isMobile = useIsMobile();
  const content = <Suspense fallback={<PanelLoading />}>{children}</Suspense>;
  if (isMobile) {
    return (
      <Sheet open={open} onOpenChange={onOpenChange}>
        <SheetContent
          side="bottom"
          className="flex max-h-[85dvh] flex-col gap-0 rounded-t-3xl border-border bg-popover p-0"
        >
          <SheetHeader className="shrink-0 space-y-0.5 border-b border-border px-4 py-3 pr-12 text-left">
            <SheetTitle className="text-base">{title}</SheetTitle>
            <SheetDescription className="text-xs">{description}</SheetDescription>
          </SheetHeader>
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-[calc(1.25rem+env(safe-area-inset-bottom))] pt-4">
            {content}
          </div>
        </SheetContent>
      </Sheet>
    );
  }
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverAnchor virtualRef={anchorRef as RefObject<{ getBoundingClientRect(): DOMRect }>} />
      <PopoverContent
        side="top"
        align={align}
        sideOffset={10}
        collisionPadding={12}
        role="dialog"
        aria-label={title}
        onInteractOutside={(e) => {
          const target = e.detail.originalEvent.target;
          if (target instanceof Node && anchorRef.current?.contains(target)) e.preventDefault();
        }}
        className="flex max-h-[min(36rem,var(--radix-popover-content-available-height))] w-[26rem] max-w-[calc(100vw-1.5rem)] flex-col rounded-2xl border-border bg-popover p-0 shadow-2xl"
      >
        <div className="grid shrink-0 grid-cols-[minmax(0,1fr)_auto] items-start gap-3 border-b border-border px-4 py-3">
          <div className="min-w-0">
            <h2 className="text-sm font-semibold">{title}</h2>
            <p className="text-xs text-muted-foreground">{description}</p>
          </div>
          <button
            type="button"
            onClick={() => onOpenChange(false)}
            aria-label={`Close ${title.toLowerCase()}`}
            className="focus-ring inline-flex size-7 items-center justify-center rounded-full text-muted-foreground hover:bg-secondary hover:text-foreground"
          >
            <X className="size-4" aria-hidden />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-4">{content}</div>
      </PopoverContent>
    </Popover>
  );
}
