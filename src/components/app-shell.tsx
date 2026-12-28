import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useLocation, useNavigate } from "@tanstack/react-router";
import { AudioLines, Coins, Images, ListChecks, NotebookPen } from "lucide-react";
import { lazy, Suspense, type ReactNode } from "react";
import { PremiumIcon, StudioIcon } from "@/components/generation-icons";
import { PreviewImage } from "@/components/preview-image";
import { SiteFooter } from "@/components/site-footer";
import { JobProgress } from "@/components/job-progress";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/hooks/use-auth";
import { supabase } from "@/integrations/supabase/client";
import { accountQuery, jobsQuery } from "@/lib/queries";

const AccountMenu = lazy(() => import("./account-menu"));

const NAV = [
  { to: "/", label: "Studio", icon: StudioIcon },
  { to: "/editor", label: "Editor", icon: AudioLines },
  { to: "/library", label: "Library", icon: Images },
  { to: "/queue", label: "Queue", icon: ListChecks },
  { to: "/prompts", label: "Prompts", icon: NotebookPen },
  { to: "/credits", label: "Credits", icon: Coins },
] as const;
const MOBILE_NAV = NAV.filter((item) => item.to !== "/prompts");
const ACTIVE_STATUSES = ["queued", "dispatching", "running"];

function QueueBadge({ count }: { count: number }) {
  if (!count) return null;
  return (
    <span
      aria-hidden
      className="inline-flex min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-semibold leading-4 text-primary-foreground tabular-nums"
    >
      {count > 9 ? "9+" : count}
    </span>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  const videoTabs = useLocation({
    select: (location) => location.pathname === "/" || location.pathname === "/premium",
  });
  const studio = useLocation({
    select: (location) => location.pathname === "/" || location.pathname === "/editor",
  });
  const { user, ready } = useAuth();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const account = useQuery({ ...accountQuery, enabled: !!user });
  const jobs = useQuery({
    ...jobsQuery,
    enabled: !!user,
    refetchInterval: (query) =>
      query.state.data?.some((job) => ACTIVE_STATUSES.includes(job.status)) ? 5000 : false,
  });
  const activeJobs = user
    ? (jobs.data?.filter((job) => ACTIVE_STATUSES.includes(job.status)).length ?? 0)
    : 0;

  async function signOut() {
    await queryClient.cancelQueries();
    queryClient.clear();
    await supabase.auth.signOut();
    void navigate({ to: "/auth", replace: true });
  }

  return (
    <div className={studio ? "flex h-dvh flex-col" : "flex min-h-dvh flex-col"}>
      {user ? <JobProgress /> : null}
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:absolute focus:left-3 focus:top-3 focus:z-50 focus:rounded-md focus:bg-primary focus:px-3 focus:py-2 focus:text-primary-foreground"
      >
        Skip to content
      </a>
      <header className="sticky top-0 z-40 shrink-0 border-b border-border bg-background/85 backdrop-blur-md">
        <div className="mx-auto flex h-14 w-full max-w-6xl items-center gap-3 px-3 sm:px-5">
          <Link
            to="/"
            className="focus-ring relative block h-7 aspect-[492/118] shrink-0 rounded-md sm:h-8"
          >
            <PreviewImage
              src="/brand/logo.webp"
              width={492}
              height={118}
              alt="Scene Flow"
              className="relative h-full w-full"
            />
          </Link>
          <nav aria-label="Main" className="ml-4 hidden items-center gap-1 md:flex">
            {NAV.map((item) => (
              <Link
                key={item.to}
                to={item.to}
                activeOptions={{ exact: item.to === "/" }}
                aria-label={
                  item.to === "/queue" && activeJobs ? `Queue, ${activeJobs} active` : undefined
                }
                className="focus-ring inline-flex items-center gap-1 rounded-md px-3 py-1.5 text-sm text-muted-foreground transition-colors hover:text-foreground data-[status=active]:bg-secondary data-[status=active]:text-foreground"
              >
                {item.label}
                {item.to === "/queue" && <QueueBadge count={activeJobs} />}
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
                <Suspense fallback={<span className="size-10" aria-hidden />}>
                  <AccountMenu
                    email={user.email}
                    isAdmin={!!account.data?.isAdmin}
                    onSignOut={signOut}
                  />
                </Suspense>
              </>
            ) : ready ? (
              <Button asChild className="h-10 md:h-9">
                <Link to="/auth">Sign in</Link>
              </Button>
            ) : (
              <div
                className="h-10 w-20 motion-safe:animate-pulse rounded-md bg-muted"
                aria-hidden
              />
            )}
          </div>
        </div>
      </header>

      <main
        id="main"
        className={
          studio
            ? "flex min-h-0 flex-1 flex-col"
            : "mx-auto w-full max-w-6xl flex-1 px-3 py-5 sm:px-5"
        }
      >
        {videoTabs && (
          <nav
            aria-label="Generation mode"
            className="mx-auto my-2 flex w-fit shrink-0 rounded-full border border-border bg-card p-1 text-sm font-medium"
          >
            <Link
              to="/"
              activeOptions={{ exact: true }}
              className="focus-ring flex min-h-11 items-center gap-2 rounded-full px-5 text-muted-foreground aria-[current=page]:bg-secondary aria-[current=page]:text-foreground"
            >
              <StudioIcon className="size-5" />
              Studio
            </Link>
            <Link
              to="/premium"
              className="focus-ring flex min-h-11 items-center gap-2 rounded-full px-5 text-muted-foreground [--diamond-accent:currentColor] aria-[current=page]:[--diamond-accent:#A3E635] aria-[current=page]:bg-secondary aria-[current=page]:text-foreground"
            >
              <PremiumIcon className="size-5" />
              Premium
            </Link>
          </nav>
        )}
        {children}
      </main>
      {!studio && <SiteFooter />}

      <nav
        aria-label="Main"
        className="sticky bottom-0 z-40 shrink-0 border-t border-border bg-background/95 pb-[env(safe-area-inset-bottom)] backdrop-blur-md md:hidden"
      >
        <ul className="mx-auto grid max-w-md grid-cols-5">
          {MOBILE_NAV.map((item) => (
            <li key={item.to} className="min-w-0">
              <Link
                to={item.to}
                activeOptions={{ exact: item.to === "/" }}
                aria-label={
                  item.to === "/queue" && activeJobs ? `Queue, ${activeJobs} active` : undefined
                }
                className="focus-ring flex h-14 flex-col items-center justify-center gap-0.5 text-[11px] text-muted-foreground data-[status=active]:text-primary"
              >
                <span className="relative">
                  <item.icon className="size-5" aria-hidden />
                  {item.to === "/queue" && activeJobs > 0 && (
                    <span className="absolute -right-3 -top-1">
                      <QueueBadge count={activeJobs} />
                    </span>
                  )}
                </span>
                {item.label}
              </Link>
            </li>
          ))}
        </ul>
      </nav>
    </div>
  );
}
