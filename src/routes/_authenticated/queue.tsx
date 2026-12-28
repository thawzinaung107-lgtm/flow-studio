import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { Clapperboard, Image as ImageIcon, ListChecks } from "lucide-react";
import { toast } from "sonner";
import {
  EmptyState,
  LoadingRows,
  PageHeader,
  RouteError,
  StatusPill,
  timeAgo,
} from "@/components/states";
import { Button } from "@/components/ui/button";
import { JOB_STATUS_LABEL } from "@/lib/catalog";
import { jobsQuery } from "@/lib/queries";
import { cancelJobFn } from "@/lib/studio.functions";
import { LoadingProgress } from "@/components/loading-progress";
import { useProgressTick } from "@/hooks/use-progress-tick";
import { estimateJobProgress } from "@/lib/progress";

export const Route = createFileRoute("/_authenticated/queue")({
  head: () => ({
    meta: [
      { title: "Queue · Scene Flow" },
      { name: "description", content: "Status and history of your generation jobs." },
      { name: "robots", content: "noindex" },
    ],
  }),
  errorComponent: RouteError,
  component: Queue,
});

const ACTIVE = ["queued", "dispatching", "running", "needs_review"];

function Queue() {
  const queryClient = useQueryClient();
  const cancel = useServerFn(cancelJobFn);
  const jobs = useQuery(jobsQuery);
  const cancelMutation = useMutation({
    mutationFn: (jobId: string) => cancel({ data: { jobId } }),
    onSuccess: ({ result }) => {
      if (result === "ok")
        toast.success("Canceled. Your credits or free output have been returned.");
      else toast.error("This job has already started and can't be canceled.");
      void queryClient.invalidateQueries({ queryKey: ["jobs"] });
      void queryClient.invalidateQueries({ queryKey: ["account"] });
      void queryClient.invalidateQueries({ queryKey: ["billing"] });
    },
    onError: () => toast.error("Couldn't cancel. Please try again."),
  });

  const list = jobs.data ?? [];
  const active = list.filter((j) => ACTIVE.includes(j.status)).length;
  const nowMs = useProgressTick(active > 0);

  return (
    <div>
      <PageHeader
        title="Queue"
        lead={
          jobs.data ? `${active} in progress · ${list.length} shown` : "Your jobs and their history"
        }
      />
      {jobs.isPending ? (
        <LoadingRows label="Loading your jobs" />
      ) : jobs.isError ? (
        <div role="alert" className="rounded-xl border border-destructive/30 p-6 text-sm">
          Your jobs couldn't be loaded.{" "}
          <button
            className="focus-ring rounded underline underline-offset-4"
            onClick={() => void jobs.refetch()}
          >
            Try again
          </button>
        </div>
      ) : list.length === 0 ? (
        <EmptyState icon={ListChecks} title="Nothing queued yet">
          <p>
            Jobs you submit from the studio show up here with their status. They are kept even after
            you close the page.
          </p>
          <Button asChild>
            <Link to="/">Open the studio</Link>
          </Button>
        </EmptyState>
      ) : (
        <ul className="space-y-2.5">
          {list.map((job) => (
            <li
              key={job.id}
              className="grid grid-cols-[auto_minmax(0,1fr)] gap-3 rounded-xl border border-border bg-card p-3 sm:p-4"
            >
              <div className="grid size-9 place-items-center rounded-lg bg-secondary text-muted-foreground">
                {job.kind === "video" ? (
                  <Clapperboard className="size-4" aria-hidden />
                ) : (
                  <ImageIcon className="size-4" aria-hidden />
                )}
              </div>
              <div className="min-w-0">
                {(() => {
                  const isActive = ACTIVE.includes(job.status);
                  const pct = isActive
                    ? estimateJobProgress({
                        status: job.status,
                        kind: job.kind === "video" ? "video" : "image",
                        createdAt: job.created_at,
                        updatedAt: job.updated_at,
                        nowMs,
                      })
                    : 0;
                  return (
                    <>
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                        <StatusPill
                          status={job.status}
                          label={
                            isActive
                              ? `Loading · ${pct}%`
                              : (JOB_STATUS_LABEL[job.status] ?? "Loading")
                          }
                        />
                        <span className="text-xs text-muted-foreground">
                          {job.model_label}
                          {job.aspect_ratio ? ` · ${job.aspect_ratio}` : ""}
                        </span>
                        <span className="font-mono text-xs tabular-nums text-muted-foreground">
                          {job.credits === 0
                            ? "Free"
                            : job.credits === 1
                              ? "1 credit"
                              : job.credits + " credits"}
                        </span>
                        <span className="text-xs text-muted-foreground">
                          {timeAgo(job.created_at)}
                        </span>
                      </div>
                      <p
                        dir="auto"
                        className="leading-loose mt-1.5 line-clamp-2 break-words text-sm"
                      >
                        {job.prompt}
                      </p>
                      {isActive ? (
                        <LoadingProgress value={pct} size="sm" className="mt-2 max-w-md" />
                      ) : null}
                      <div className="mt-2 flex gap-2">
                        {job.status === "queued" ? (
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={cancelMutation.isPending}
                            onClick={() => cancelMutation.mutate(job.id)}
                          >
                            Cancel
                          </Button>
                        ) : null}
                        {job.status === "succeeded" ? (
                          <Button asChild size="sm" variant="outline">
                            <Link to="/library" search={{ job: job.id }}>
                              View in library
                            </Link>
                          </Button>
                        ) : null}
                      </div>
                    </>
                  );
                })()}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
