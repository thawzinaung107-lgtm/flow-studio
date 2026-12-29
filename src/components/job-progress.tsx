import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useEffect } from "react";
import { advanceMyJobsFn } from "@/lib/studio.functions";

export const PROGRESS_KEY = ["jobs", "progress"] as const;
const MIN_WAIT_MS = 4_000;
const MAX_WAIT_MS = 30_000;

/** How long to wait before asking again, or false to stop: nothing is asked while nothing is in progress. */
export function progressInterval(
  data: { waiting: number; nextInMs: number | null } | undefined,
): number | false {
  if (!data || data.waiting <= 0) return false;
  return Math.min(Math.max(data.nextInMs ?? 10_000, MIN_WAIT_MS), MAX_WAIT_MS);
}

/**
 * While a signed-in person has Scene Flow open, this asks the server to move their own TopAPI
 * jobs one step. It renders nothing, stops as soon as nothing is in progress, pauses while the
 * tab is in the background, and starts again when a new job is submitted (the "jobs" refresh).
 * It sends no job ids: the server decides what is due, and for whom.
 */
export function JobProgress() {
  const queryClient = useQueryClient();
  const advance = useServerFn(advanceMyJobsFn);
  const progress = useQuery({
    queryKey: PROGRESS_KEY,
    queryFn: () => advance(),
    refetchInterval: (q) => progressInterval(q.state.data),
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
    retry: false,
    staleTime: MIN_WAIT_MS,
    gcTime: 0,
  });
  const advanced = progress.data?.advanced ?? 0;
  const stamp = progress.dataUpdatedAt;
  useEffect(() => {
    if (advanced <= 0) return;
    // Something moved: refresh what the person sees. "exact" keeps this from re-triggering itself.
    void queryClient.invalidateQueries({ queryKey: ["jobs"], exact: true });
    void queryClient.invalidateQueries({ queryKey: ["library"], exact: true });
    void queryClient.invalidateQueries({ queryKey: ["account"] });
    void queryClient.invalidateQueries({ queryKey: ["billing"] });
  }, [advanced, stamp, queryClient]);
  return null;
}
