import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { ArrowLeft } from "lucide-react";

export function ResourcePage({ title, children }: { title: string; children: ReactNode }) {
  return (
    <article className="mx-auto max-w-2xl py-3 sm:py-8">
      <Link
        to="/"
        className="focus-ring inline-flex min-h-10 items-center gap-2 rounded text-sm font-medium text-primary hover:underline"
      >
        <ArrowLeft aria-hidden className="size-4" /> Back to Studio
      </Link>
      <h1 className="mb-7 mt-3 text-3xl font-semibold tracking-tight">{title}</h1>
      <div className="space-y-6 text-[15px] leading-relaxed text-muted-foreground [&_a]:text-primary [&_a]:underline [&_a]:underline-offset-4 [&_h2]:mb-1 [&_h2]:text-lg [&_h2]:font-medium [&_h2]:text-foreground">
        {children}
      </div>
    </article>
  );
}
