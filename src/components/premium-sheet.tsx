import type { ReactNode } from "react";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";

export function PremiumSheet({
  title,
  description,
  close,
  children,
}: {
  title: string;
  description: string;
  close: () => void;
  children: ReactNode;
}) {
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <SheetContent
        side="bottom"
        className="mx-auto flex max-h-[88dvh] max-w-2xl flex-col gap-0 rounded-t-3xl border-white/15 bg-stone-950 p-0 text-stone-100 [--ring:var(--color-amber-200)] sm:bottom-6 sm:rounded-2xl sm:border"
      >
        <SheetHeader className="shrink-0 border-b border-white/10 px-5 py-4 pr-12 text-left">
          <SheetTitle className="text-lg text-amber-200">{title}</SheetTitle>
          <SheetDescription className="text-sm text-stone-300">{description}</SheetDescription>
        </SheetHeader>
        <div className="min-h-0 space-y-5 overflow-y-auto overscroll-contain p-5 pb-[calc(1.5rem+env(safe-area-inset-bottom))]">
          {children}
        </div>
      </SheetContent>
    </Sheet>
  );
}
