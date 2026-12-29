import { Link } from "@tanstack/react-router";

const pages = [
  { to: "/guide", label: "How to use Scene Flow" },
  { to: "/data-use", label: "Data use" },
  { to: "/help", label: "Help" },
] as const;

export function SiteFooter() {
  return (
    <footer className="mx-auto w-full max-w-6xl px-3 sm:px-5">
      <nav
        aria-label="Resources"
        className="flex flex-wrap items-center justify-center gap-x-5 border-t py-3 text-sm text-muted-foreground"
      >
        {pages.map(({ to, label }) => (
          <Link
            key={to}
            to={to}
            className="focus-ring inline-flex min-h-10 items-center rounded hover:text-primary data-[status=active]:text-primary"
          >
            {label}
          </Link>
        ))}
      </nav>
    </footer>
  );
}
