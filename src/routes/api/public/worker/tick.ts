import { createFileRoute } from "@tanstack/react-router";
import { authenticateCronRequest } from "@/integrations/supabase/cron-auth";

// Internal worker endpoint for the scheduler. It is reachable by URL, so it refuses every call
// that doesn't carry the server-only scheduler secret, and it returns counts only.
export const Route = createFileRoute("/api/public/worker/tick")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const denied = await authenticateCronRequest(request);
        if (denied) return denied;
        try {
          const { runWorkerOnce } = await import("@/lib/server/store.server");
          const report = await runWorkerOnce();
          return Response.json({
            ok: true,
            claimed: report.claimed,
            recovered: report.recovered,
            heartbeats: report.heartbeats,
          });
        } catch (error) {
          console.error("[worker] tick failed", error);
          return Response.json({ ok: false }, { status: 500 });
        }
      },
    },
  },
});
