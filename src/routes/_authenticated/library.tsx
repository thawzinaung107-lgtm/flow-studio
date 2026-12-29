import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { Download, FlaskConical, Images, Play, Search, X } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { z } from "zod";
import { EmptyState, LoadingRows, PageHeader, RouteError, timeAgo } from "@/components/states";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useAuth } from "@/hooks/use-auth";
import { formatBytes, type ProviderTestItem } from "@/lib/provider-tests";
import { mediaDownloadFn, mediaLinksFn, providerTestsFn } from "@/lib/studio.functions";
import { stashPrompt } from "@/lib/draft";
import { thumbnailPath } from "@/lib/thumbnails";
import { accountQuery, libraryQuery } from "@/lib/queries";

export const Route = createFileRoute("/_authenticated/library")({
  validateSearch: z.object({ job: z.string().optional() }),
  head: () => ({
    meta: [
      { title: "Library · Scene Flow" },
      { name: "description", content: "Your private generated images and videos." },
      { name: "robots", content: "noindex" },
    ],
  }),
  errorComponent: RouteError,
  component: Library,
});

/** Files from provider tests in the signed-in person's own private folder; the server checks ownership. */
async function loadProviderTests(): Promise<ProviderTestItem[]> {
  const { items } = await providerTestsFn();
  return items;
}

function usePrivateLinks(owner: string, paths: string[]) {
  return useQuery({
    queryKey: ["private-media", owner, paths],
    enabled: !!owner && paths.length > 0,
    staleTime: 20 * 60_000,
    retry: 1,
    queryFn: async () => {
      const urls: Record<string, string> = {};
      for (let i = 0; i < paths.length; i += 100) {
        const { links } = await mediaLinksFn({ data: { paths: paths.slice(i, i + 100) } });
        Object.assign(urls, links);
      }
      return urls;
    },
  });
}

function Tile({ url, video, label }: { url: string | undefined; video: boolean; label: string }) {
  const [failed, setFailed] = useState<string>();
  return (
    <>
      {url && failed !== url ? (
        <img
          src={url}
          loading="lazy"
          decoding="async"
          alt=""
          onError={() => setFailed(url)}
          className="size-full object-cover transition-transform duration-300 group-hover:scale-105 motion-reduce:transition-none"
        />
      ) : (
        <span className="absolute inset-x-2 bottom-3 line-clamp-2 text-xs text-muted-foreground">
          {label}
        </span>
      )}
      {video && (
        <span className="absolute inset-0 grid place-items-center">
          <span className="grid size-10 place-items-center rounded-full bg-background/80">
            <Play className="size-4" aria-hidden />
          </span>
        </span>
      )}
    </>
  );
}

// Only mounted for the selected item. Missing thumbnails never trigger original requests.
function Preview({
  owner,
  path,
  video,
  alt,
}: {
  owner: string;
  path: string;
  video: boolean;
  alt: string;
}) {
  const link = usePrivateLinks(owner, [path]);
  const url = link.data?.[path];
  if (link.isPending)
    return (
      <div role="status" className="grid h-64 place-items-center text-sm text-muted-foreground">
        Loading preview…
      </div>
    );
  if (!url)
    return (
      <button className="focus-ring p-6 underline" onClick={() => void link.refetch()}>
        Preview unavailable. Try again
      </button>
    );
  return video ? (
    <video key={path} src={url} controls playsInline autoPlay className="max-h-[60dvh] w-full" />
  ) : (
    <img src={url} alt={alt} className="max-h-[60dvh] w-full object-contain" />
  );
}

// The customer-facing projection can omit the provider key and expose only the flag.
function isPremium(job: { id: string; model_key?: string; isPremium?: boolean }) {
  return job.model_key?.startsWith("premium.") ?? job.isPremium === true;
}

function Library() {
  const { user } = useAuth();
  const owner = user?.id ?? "";
  const items = useQuery({ ...libraryQuery, queryKey: ["library", owner], enabled: !!owner });
  const account = useQuery({ ...accountQuery, enabled: !!owner });
  const isAdmin = account.data?.isAdmin === true;
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const [showTests, setShowTests] = useState(false);
  const tests = useQuery({
    queryKey: ["library", "provider-tests", owner],
    enabled: !!owner && isAdmin && showTests,
    queryFn: loadProviderTests,
    staleTime: 5 * 60_000,
  });
  const testItems = isAdmin && showTests ? (tests.data ?? []) : [];
  const [openTestPath, setOpenTestPath] = useState<string | null>(null);
  const openTest = testItems.find((t) => t.path === openTestPath);
  const links = usePrivateLinks(
    owner,
    (items.data ?? []).flatMap((j) => (j.result_path ? [thumbnailPath(j.result_path)] : [])),
  );
  const testLinks = usePrivateLinks(
    owner,
    testItems.map((t) => thumbnailPath(t.path)),
  );
  const [openId, setOpenId] = useState<string | null>(null);
  const open = items.data?.find((j) => j.id === openId);
  const [kindFilter, setKindFilter] = useState<"all" | "image" | "video" | "premium">("all");
  const [promptSearch, setPromptSearch] = useState("");
  const filteredItems = (items.data ?? []).filter((job) => {
    const matchesKind =
      kindFilter === "premium" ? isPremium(job) : kindFilter === "all" || job.kind === kindFilter;
    const normalizedSearch = promptSearch.toLocaleLowerCase();
    const matchesSearch =
      !normalizedSearch ||
      job.prompt.toLocaleLowerCase().includes(normalizedSearch) ||
      (job.model_label ?? "").toLocaleLowerCase().includes(normalizedSearch);
    return matchesKind && matchesSearch;
  });

  useEffect(() => {
    if (!search.job || !items.data) return;
    const matchingJob = items.data.find((job) => job.id === search.job);
    if (matchingJob) setOpenId(matchingJob.id);
  }, [items.data, search.job]);

  function closePreview() {
    setOpenId(null);
    if (search.job) void navigate({ search: {}, replace: true });
  }

  async function download(path: string) {
    const { url } = await mediaDownloadFn({ data: { path } });
    if (!url) return toast.error("The download link couldn't be created. Try again.");
    const a = document.createElement("a");
    a.href = url;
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
          Your library couldn't be loaded.{" "}
          <button
            className="focus-ring rounded underline underline-offset-4"
            onClick={() => void items.refetch()}
          >
            Try again
          </button>
        </div>
      ) : items.data.length === 0 && testItems.length > 0 ? (
        <p className="rounded-xl border border-border bg-card p-4 text-sm text-muted-foreground">
          No finished jobs yet. Images and videos you generate in the studio are kept here
          privately.
        </p>
      ) : items.data.length === 0 ? (
        <EmptyState icon={Images} title="Your library is empty">
          <p>Finished images and videos are kept here privately, ready to preview and download.</p>
          <Button asChild>
            <Link to="/">Open the studio</Link>
          </Button>
        </EmptyState>
      ) : (
        <>
          <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex flex-wrap gap-2" role="group" aria-label="Filter library by kind">
              {(
                [
                  ["all", "All", items.data.length],
                  ["image", "Images", items.data.filter((job) => job.kind === "image").length],
                  ["video", "Videos", items.data.filter((job) => job.kind === "video").length],
                  ["premium", "Premium", items.data.filter(isPremium).length],
                ] as const
              ).map(([value, label, count]) => (
                <Button
                  key={value}
                  type="button"
                  size="sm"
                  variant={kindFilter === value ? "default" : "outline"}
                  aria-pressed={kindFilter === value}
                  onClick={() => setKindFilter(value)}
                >
                  {label} <span className="text-xs opacity-75">{count}</span>
                </Button>
              ))}
            </div>
            <div className="relative w-full sm:max-w-xs">
              <Search
                className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
                aria-hidden
              />
              <Input
                dir="auto"
                type="search"
                value={promptSearch}
                onChange={(event) => setPromptSearch(event.target.value)}
                placeholder="Search prompts or models"
                aria-label="Search prompts or models"
                className="pr-10 pl-9"
              />
              {promptSearch ? (
                <button
                  type="button"
                  aria-label="Clear search"
                  onClick={() => setPromptSearch("")}
                  className="focus-ring absolute right-2 top-1/2 grid size-6 -translate-y-1/2 place-items-center rounded text-muted-foreground hover:text-foreground"
                >
                  <X className="size-4" aria-hidden />
                </button>
              ) : null}
            </div>
          </div>
          {filteredItems.length === 0 ? (
            <div className="rounded-xl border border-border bg-card p-5 text-sm text-muted-foreground">
              <p>No library items match your filters.</p>
              <Button
                className="mt-3"
                size="sm"
                variant="outline"
                onClick={() => {
                  setKindFilter("all");
                  setPromptSearch("");
                }}
              >
                Clear filters
              </Button>
            </div>
          ) : (
            <ul className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-4">
              {filteredItems.map((job) => {
                const url = job.result_path
                  ? links.data?.[thumbnailPath(job.result_path)]
                  : undefined;
                return (
                  <li key={job.id}>
                    <button
                      type="button"
                      onClick={() => setOpenId(job.id)}
                      aria-label={`Open result: ${job.prompt.slice(0, 80)}`}
                      className="focus-ring group relative block aspect-square w-full overflow-hidden rounded-xl border border-border bg-card"
                    >
                      <Tile url={url} video={job.kind === "video"} label={job.prompt} />
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}

      {isAdmin ? (
        <>
          <Button
            className="mt-6"
            variant="outline"
            aria-expanded={showTests}
            onClick={() => setShowTests(!showTests)}
          >
            <FlaskConical aria-hidden /> {showTests ? "Hide test files" : "Show test files"}
          </Button>
          {!showTests ? null : tests.isPending ? (
            <LoadingRows label="Loading test files" rows={1} />
          ) : tests.isError ? (
            <p role="alert" className="mt-8 rounded-xl border border-destructive/30 p-4 text-sm">
              Test files couldn't be loaded.{" "}
              <button
                className="focus-ring rounded underline underline-offset-4"
                onClick={() => void tests.refetch()}
              >
                Try again
              </button>
            </p>
          ) : testItems.length > 0 ? (
            <section aria-labelledby="provider-tests-heading" className="mt-10">
              <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1">
                <h2
                  id="provider-tests-heading"
                  className="flex items-center gap-2 text-base font-semibold tracking-tight"
                >
                  <FlaskConical className="size-4 text-primary" aria-hidden /> Test files
                </h2>
                <span className="rounded-full border border-border px-2 py-0.5 text-[11px] text-muted-foreground">
                  Not jobs · no credits used
                </span>
              </div>
              <p className="mb-3 text-sm text-muted-foreground">
                Test files stored privately in your account. They aren't part of your queue or
                wallet.
              </p>
              <ul className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-4">
                {testItems.map((item) => {
                  const url = testLinks.data?.[thumbnailPath(item.path)];
                  return (
                    <li key={item.path}>
                      <button
                        type="button"
                        onClick={() => setOpenTestPath(item.path)}
                        aria-label={`Open test file: ${item.name}`}
                        className="focus-ring group relative block aspect-square w-full overflow-hidden rounded-xl border border-border bg-card"
                      >
                        <Tile url={url} video={item.kind === "video"} label={item.name} />
                        <span className="absolute left-2 top-2 rounded-full bg-background/85 px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide text-primary">
                          Test
                        </span>
                      </button>
                      <p className="mt-1.5 truncate text-xs text-muted-foreground">{item.name}</p>
                    </li>
                  );
                })}
              </ul>
            </section>
          ) : (
            <p className="mt-3 text-sm text-muted-foreground">No test files yet.</p>
          )}

          <Dialog open={!!openTest} onOpenChange={(o) => !o && setOpenTestPath(null)}>
            <DialogContent className="max-h-[92dvh] max-w-3xl overflow-y-auto">
              {openTest ? (
                <>
                  <DialogHeader>
                    <DialogTitle className="break-all">Test file · {openTest.name}</DialogTitle>
                    <DialogDescription>
                      {[
                        openTest.run,
                        openTest.kind === "video" ? "Video" : "Image",
                        formatBytes(openTest.bytes),
                        openTest.createdAt ? timeAgo(openTest.createdAt) : "",
                      ]
                        .filter(Boolean)
                        .join(" · ")}{" "}
                      · not a job, no credits used
                    </DialogDescription>
                  </DialogHeader>
                  <div className="overflow-hidden rounded-lg bg-background">
                    <Preview
                      owner={owner}
                      path={openTest.path}
                      video={openTest.kind === "video"}
                      alt={`Test file ${openTest.name}`}
                    />
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Button onClick={() => void download(openTest.path)}>
                      <Download /> Download
                    </Button>
                  </div>
                </>
              ) : null}
            </DialogContent>
          </Dialog>
        </>
      ) : null}

      <Dialog open={!!open} onOpenChange={(o) => !o && closePreview()}>
        <DialogContent className="max-h-[92dvh] max-w-3xl overflow-y-auto">
          {open ? (
            <>
              <DialogHeader>
                <DialogTitle>{open.model_label}</DialogTitle>
                <DialogDescription>
                  {timeAgo(open.created_at)} ·{" "}
                  {open.credits === 0
                    ? "Free"
                    : open.credits === 1
                      ? "1 credit"
                      : open.credits + " credits"}
                  {open.aspect_ratio ? ` · ${open.aspect_ratio}` : ""}
                </DialogDescription>
              </DialogHeader>
              <div className="overflow-hidden rounded-lg bg-background">
                {open.result_path && (
                  <Preview
                    owner={owner}
                    path={open.result_path}
                    video={open.kind === "video"}
                    alt={open.prompt}
                  />
                )}
              </div>
              <p dir="auto" className="leading-loose break-words text-sm text-muted-foreground">
                {open.prompt}
              </p>
              <div className="flex flex-wrap gap-2">
                <Button onClick={() => open.result_path && void download(open.result_path)}>
                  <Download /> Download
                </Button>
                {open.kind === "image" &&
                  open.status === "succeeded" &&
                  open.result_path?.startsWith(`${owner}/`) && (
                    <Button asChild variant="outline">
                      <a href={`/premium?animate=${encodeURIComponent(open.id)}`}>
                        <Play aria-hidden /> Animate Image
                      </a>
                    </Button>
                  )}
                <Button
                  asChild
                  variant="outline"
                  onClick={() =>
                    stashPrompt(open.prompt, open.kind === "video" ? "video" : "image")
                  }
                >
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
