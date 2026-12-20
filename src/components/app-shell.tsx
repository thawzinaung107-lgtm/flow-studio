import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useLocation, useNavigate } from "@tanstack/react-router";
import { Coins, Images, ListChecks, LogOut, NotebookPen, ShieldCheck, Sparkles, UserRound } from "lucide-react";
import type { ReactNode } from "react";
import { PreviewImage } from "@/components/preview-image";
import { SiteFooter } from "@/components/site-footer";
import { JobProgress } from "@/components/job-progress";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useAuth } from "@/hooks/use-auth";
import { supabase } from "@/integrations/supabase/client";
import { accountQuery } from "@/lib/queries";

const NAV = [
  { to: "/", label: "Studio", icon: Sparkles },
  { to: "/library", label: "Library", icon: Images },
  { to: "/queue", label: "Queue", icon: ListChecks },
  { to: "/prompts", label: "Prompts", icon: NotebookPen },
  { to: "/credits", label: "Credits", icon: Coins },
] as const;

export function AppShell({ children }: { children: ReactNode }) {
  const studio = useLocation({ select: (location) => location.pathname === "/" });
  const { user, ready } = useAuth();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const account = useQuery({ ...accountQuery, enabled: !!user });

  async function signOut() {
    await queryClient.cancelQueries();
    queryClient.clear();
    await supabase.auth.signOut();
    void navigate({ to: "/auth", replace: true });
  }

  return (
    <div className={studio ? "flex h-dvh flex-col" : "flex min-h-dvh flex-col"}>
      {user ? <JobProgress /> : null}
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:left-3 focus:top-3 focus:z-50 focus:rounded-md focus:bg-primary focus:px-3 focus:py-2 focus:text-primary-foreground">
        Skip to content
      </a>
      <header className="sticky top-0 z-40 shrink-0 border-b border-border bg-background/85 backdrop-blur-md">
        <div className="mx-auto flex h-14 w-full max-w-6xl items-center gap-3 px-3 sm:px-5">
          <Link to="/" className="focus-ring relative block h-7 aspect-[492/118] shrink-0 rounded-md sm:h-8">
            <PreviewImage src="/brand/logo.webp" width={492} height={118} alt="Scene Flow" className="relative h-full w-full" />
          </Link>
          <nav aria-label="Main" className="ml-4 hidden items-center gap-1 md:flex">
            {NAV.map((item) => (
              <Link
                key={item.to}
                to={item.to}
                activeOptions={{ exact: item.to === "/" }}
                className="focus-ring rounded-md px-3 py-1.5 text-sm text-muted-foreground transition-colors hover:text-foreground data-[status=active]:bg-secondary data-[status=active]:text-foreground"
              >
                {item.label}
              </Link>
            ))}
          </nav>
          <div className="ml-auto flex min-w-0 items-center gap-2">
            {user ? (
              <>
                <Link
                  to="/credits"
                  className="focus-ring inline-flex h-8 items-center gap-1.5 rounded-full border border-border bg-card px-3 font-mono text-xs tabular-nums"
                  aria-label={`Credits: ${account.data?.balance ?? "loading"}`}
                >
                  <Coins className="size-3.5 text-primary" aria-hidden />
                  {account.data ? account.data.balance.toLocaleString() : "…"}
                </Link>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button variant="ghost" size="icon" aria-label="Account menu">
                      <UserRound />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-56">
                    <DropdownMenuLabel className="truncate font-normal text-muted-foreground">{user.email}</DropdownMenuLabel>
                    <DropdownMenuSeparator />
                    {account.data?.isAdmin ? (
                      <DropdownMenuItem asChild>
                        <Link to="/admin">
                          <ShieldCheck /> Operations
                        </Link>
                      </DropdownMenuItem>
                    ) : null}
                    <DropdownMenuItem onSelect={() => void signOut()}>
                      <LogOut /> Sign out
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </>
            ) : ready ? (
              <Button asChild className="h-10 md:h-9">
                <Link to="/auth">Sign in</Link>
              </Button>
            ) : (
              <div className="h-10 w-20 motion-safe:animate-pulse rounded-md bg-muted" aria-hidden />
            )}
          </div>
        </div>
      </header>

      <main id="main" className={studio ? "flex min-h-0 flex-1 flex-col" : "mx-auto w-full max-w-6xl flex-1 px-3 py-5 sm:px-5"}>
        {children}
      </main>
      {!studio && <SiteFooter />}

      <nav aria-label="Main" className="sticky bottom-0 z-40 shrink-0 border-t border-border bg-background/95 pb-[env(safe-area-inset-bottom)] backdrop-blur-md md:hidden">
        <ul className="mx-auto grid max-w-md grid-cols-5">
          {NAV.map((item) => (
            <li key={item.to}>
              <Link
                to={item.to}
                activeOptions={{ exact: item.to === "/" }}
                className="focus-ring flex h-14 flex-col items-center justify-center gap-0.5 text-[11px] text-muted-foreground data-[status=active]:text-primary"
              >
                <item.icon className="size-5" aria-hidden />
                {item.label}
              </Link>
            </li>
          ))}
        </ul>
      </nav>
    </div>
  );
}
