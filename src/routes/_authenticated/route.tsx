import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";
import { GuestState } from "@/components/guest-state";
import { LoadingRows } from "@/components/states";
import { useAuth } from "@/hooks/use-auth";
import { supabase } from "@/integrations/supabase/client";

// Only these two pages have a public shell. No private child mounts until the
// server-verified account matches the browser session. Admin still requires login.
export const Route = createFileRoute("/_authenticated")({
  ssr: false,
  pendingMs: 0,
  pendingComponent: () => <LoadingRows label="Checking your session" rows={2} />,
  beforeLoad: async ({ location }) => {
    const path = location.pathname.replace(/\/$/, "");
    const section: "library" | "queue" | null =
      path === "/library" ? "library" : path === "/queue" ? "queue" : null;
    const { data } = await supabase.auth.getUser();
    if (!data.user && !section) throw redirect({ to: "/auth" });
    return { verifiedUserId: data.user?.id, guestSection: section } as const;
  },
  component: AccountGate,
});

function AccountGate() {
  const { user, ready } = useAuth();
  const { verifiedUserId, guestSection } = Route.useRouteContext();
  if (!ready) return <LoadingRows label="Checking your session" rows={2} />;
  if (user && user.id === verifiedUserId) return <Outlet />;
  return guestSection ? (
    <GuestState section={guestSection} />
  ) : (
    <LoadingRows label="Checking your session" rows={2} />
  );
}
