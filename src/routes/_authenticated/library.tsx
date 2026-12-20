import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { Download, FlaskConical, Images, Play } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { EmptyState, LoadingRows, PageHeader, RouteError, timeAgo } from "@/components/states";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useAuth } from "@/hooks/use-auth";
import { supabase } from "@/integrations/supabase/client";
import { formatBytes, providerTestsRoot, testFiles, testRuns, type ProviderTestItem } from "@/lib/provider-tests";
import { stashPrompt } from "@/lib/draft";
import { libraryQuery } from "@/lib/queries";

export const Route = createFileRoute("/_authenticated/library")({
  head: () => ({ meta: [{ title: "Library · Flow Studio" }, { name: "description", content: "Your private generated images and videos." }, { name: "robots", content: "noindex" }] }),
  errorComponent: RouteError,
  component: Library,
});

/**
 * Files from provider tests, read from the signed-in person's own private folder only. Storage
 * rules decide what comes back, so another person's folder can never be listed from here.
 */
async function loadProviderTests(userId: string): Promise<ProviderTestItem[]> {
  const root = providerTestsRoot(userId);
  if (!root) return [];
  const bucket = supabase.storage.from("media");
  const top = await bucket.list(root, { limit: 100 });
  if (top.error) throw top.error;
  const found: ProviderTestItem[] = [];
  for (const run of testRuns(top.data)) {
    const files = await bucket.list(`${root}/${run}`, { limit: 50, sortBy: { column: "name", order: "asc" } });
    if (files.error) throw files.error;
    found.push(...testFiles(root, run, files.data));
  }
  return found;
}

function Library() {
  const { user } = useAuth();
  const items = useQuery(libraryQuery);
  const tests = useQuery({
    queryKey: ["library", "provider-tests", user?.id ?? ""],
    enabled: !!user,
    queryFn: () => loadProviderTests(user?.id ?? ""),
  });
  const testItems = tests.data ?? [];
  const [openTestPath, setOpenTestPath] = useState<string | null>(null);
  const openTest = testItems.find((t) => t.path === openTestPath);
  const paths = [...(items.data ?? []).flatMap((j) => (j.result_path ? [j.result_path] : [])), ...testItems.map((t) => t.path)];
  // Files are private. Short-lived links are issued only for the signed-in owner's own folder.
  const links = useQuery({
    queryKey: ["library", "links", paths],
    enabled: paths.length > 0,
    staleTime: 20 * 60_000,
    queryFn: async () => {
      const { data, error } = await supabase.storage.from("media").createSignedUrls(paths, 3600);
      if (error) throw error;
      return Object.fromEntries(data.flatMap((d) => (d.path && d.signedUrl ? [[d.path, d.signedUrl]] : [])));
    },
  });
  const [openId, setOpenId] = useState<string | null>(null);
  const open = items.data?.find((j) => j.id === openId);
  const urlFor = (path: string | null) => (path ? (links.data?.[path] as string | undefined) : undefined);

  async function download(path: string) {
    const name = path.split("/").pop() ?? "flow-studio";
    const { data, error } = await supabase.storage.from("media").createSignedUrl(path, 120, { download: `flow-studio-${name}` });
    if (error || !data) return toast.error("The download link couldn't be created. Try again.");
    const a = document.createElement("a");
    a.href = data.signedUrl;
    a.rel = "noopener";
    document.body.appendChild(a);
    a.click();
    a.remove();
    return undefined;
  }

  return (
    <div>
      <PageHeader title="Library" lead="Only you can see these." />
      {items.isPending ? (
        <LoadingRows label="Loading your library" rows={3} />
      ) : items.isError ? (
        <div role="alert" className="rounded-xl border border-destructive/30 p-6 text-sm">
          Your library couldn't be loaded. <button className="focus-ring rounded underline underline-offset-4" onClick={() => void items.refetch()}>Try again</button>
        </div>
      ) : items.data.length === 0 && testItems.length > 0 ? (
        <p className="rounded-xl border border-border bg-card p-4 text-sm text-muted-foreground">
          No finished jobs yet. Images and videos you generate in the studio are kept here privately.
        </p>
      ) : items.data.length === 0 ? (
        <EmptyState icon={Images} title="Your library is empty">
          <p>Finished images and videos are kept here privately, ready to preview and download.</p>
          <Button asChild><Link to="/">Open the studio</Link></Button>
        </EmptyState>
      ) : (
        <ul className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-4">
          {items.data.map((job) => {
            const url = urlFor(job.result_path);
            return (
              <li key={job.id}>
                <button
                  type="button"
                  onClick={() => setOpenId(job.id)}
                  aria-label={`Open result: ${job.prompt.slice(0, 80)}`}
                  className="focus-ring group relative block aspect-square w-full overflow-hidden rounded-xl border border-border bg-card"
                >
                  {!url ? (
                    <span className="block size-full animate-pulse bg-muted" />
                  ) : job.kind === "video" ? (
                    <>
                      <video src={url} preload="metadata" muted playsInline className="size-full object-cover" />
                      <span className="absolute inset-0 grid place-items-center"><span className="grid size-10 place-items-center rounded-full bg-background/80"><Play className="size-4" aria-hidden /></span></span>
                    </>
                  ) : (
                    <img src={url} alt="" loading="lazy" className="size-full object-cover transition-transform duration-300 group-hover:scale-105 motion-reduce:transition-none" />
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      )}

      {tests.isError ? (
        <p role="alert" className="mt-8 rounded-xl border border-destructive/30 p-4 text-sm">
          Provider test files couldn't be loaded. <button className="focus-ring rounded underline underline-offset-4" onClick={() => void tests.refetch()}>Try again</button>
        </p>
      ) : testItems.length > 0 ? (
        <section aria-labelledby="provider-tests-heading" className="mt-10">
          <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1">
            <h2 id="provider-tests-heading" className="flex items-center gap-2 text-base font-semibold tracking-tight">
              <FlaskConical className="size-4 text-primary" aria-hidden /> Provider tests
            </h2>
            <span className="rounded-full border border-border px-2 py-0.5 text-[11px] text-muted-foreground">Not jobs · no credits used</span>
          </div>
          <p className="mb-3 text-sm text-muted-foreground">
            Files from direct provider checks, stored privately in your account. They aren't part of your queue or wallet.
          </p>
          <ul className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-4">
            {testItems.map((item) => {
              const url = urlFor(item.path);
              return (
                <li key={item.path}>
                  <button
                    type="button"
                    onClick={() => setOpenTestPath(item.path)}
                    aria-label={`Open provider test: ${item.name}`}
                    className="focus-ring group relative block aspect-square w-full overflow-hidden rounded-xl border border-border bg-card"
                  >
                    {!url ? (
                      <span className="block size-full animate-pulse bg-muted" />
                    ) : item.kind === "video" ? (
                      <>
                        <video src={url} preload="metadata" muted playsInline className="size-full object-cover" />
                        <span className="absolute inset-0 grid place-items-center"><span className="grid size-10 place-items-center rounded-full bg-background/80"><Play className="size-4" aria-hidden /></span></span>
                      </>
                    ) : (
                      <img src={url} alt="" loading="lazy" className="size-full object-cover" />
                    )}
                    <span className="absolute left-2 top-2 rounded-full bg-background/85 px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide text-primary">Test</span>
                  </button>
                  <p className="mt-1.5 truncate text-xs text-muted-foreground">{item.name}</p>
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}

      <Dialog open={!!openTest} onOpenChange={(o) => !o && setOpenTestPath(null)}>
        <DialogContent className="max-h-[92dvh] max-w-3xl overflow-y-auto">
          {openTest ? (
            <>
              <DialogHeader>
                <DialogTitle className="break-all">Provider test · {openTest.name}</DialogTitle>
                <DialogDescription>
                  {[openTest.run, openTest.kind === "video" ? "Video" : "Image", formatBytes(openTest.bytes), openTest.createdAt ? timeAgo(openTest.createdAt) : ""].filter(Boolean).join(" · ")} · not a job, no credits used
                </DialogDescription>
              </DialogHeader>
              <div className="overflow-hidden rounded-lg bg-background">
                {!urlFor(openTest.path) ? (
                  <div role="status" className="grid h-64 place-items-center text-sm text-muted-foreground">Loading preview…</div>
                ) : openTest.kind === "video" ? (
                  <video src={urlFor(openTest.path)} controls playsInline className="max-h-[60dvh] w-full" />
                ) : (
                  <img src={urlFor(openTest.path)} alt={`Provider test ${openTest.name}`} className="max-h-[60dvh] w-full object-contain" />
                )}
              </div>
              <div className="flex flex-wrap gap-2">
                <Button onClick={() => void download(openTest.path)}><Download /> Download</Button>
              </div>
            </>
          ) : null}
        </DialogContent>
      </Dialog>

      <Dialog open={!!open} onOpenChange={(o) => !o && setOpenId(null)}>
        <DialogContent className="max-h-[92dvh] max-w-3xl overflow-y-auto">
          {open ? (
            <>
              <DialogHeader>
                <DialogTitle>{open.model_label}</DialogTitle>
                <DialogDescription>{timeAgo(open.created_at)} · {open.credits} credits{open.aspect_ratio ? ` · ${open.aspect_ratio}` : ""}</DialogDescription>
              </DialogHeader>
              <div className="overflow-hidden rounded-lg bg-background">
                {!urlFor(open.result_path) ? (
                  <div role="status" className="grid h-64 place-items-center text-sm text-muted-foreground">Loading preview…</div>
                ) : open.kind === "video" ? (
                  <video src={urlFor(open.result_path)} controls playsInline className="max-h-[60dvh] w-full" />
                ) : (
                  <img src={urlFor(open.result_path)} alt={open.prompt} className="max-h-[60dvh] w-full object-contain" />
                )}
              </div>
              <p dir="auto" className="leading-loose break-words text-sm text-muted-foreground">{open.prompt}</p>
              <div className="flex flex-wrap gap-2">
                <Button onClick={() => open.result_path && void download(open.result_path)}><Download /> Download</Button>
                <Button asChild variant="outline" onClick={() => stashPrompt(open.prompt, open.kind === "video" ? "video" : "image")}>
                  <Link to="/">Reuse prompt</Link>
                </Button>
              </div>
            </>
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}
