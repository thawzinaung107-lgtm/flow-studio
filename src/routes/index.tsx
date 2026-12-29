import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Composer } from "@/components/composer";
import { SiteFooter } from "@/components/site-footer";
import { ExampleGallery, StudioLoading } from "@/components/example-gallery";
import { RouteError } from "@/components/states";
import { EMPTY_DRAFT, restoreStudioDraft, writeDraft, type Draft } from "@/lib/draft";
import { catalogQuery } from "@/lib/queries";

export const Route = createFileRoute("/")({
  head: () => ({
    links: [{ rel: "preload", as: "image", href: "/brand/hero.webp", type: "image/webp" }],
    meta: [
      { title: "Scene Flow · AI image and video studio" },
      {
        name: "description",
        content:
          "Write a prompt, pick a model, see the credit cost up front and queue images or video. Works with Burmese prompts.",
      },
      { property: "og:title", content: "Scene Flow · AI image and video studio" },
      {
        property: "og:description",
        content:
          "Write a prompt, pick a model, see the credit cost up front and queue images or video.",
      },
      { property: "og:type", content: "website" },
    ],
  }),
  loader: ({ context }) => context.queryClient.ensureQueryData(catalogQuery),
  pendingMs: 0,
  pendingMinMs: 0,
  pendingComponent: StudioLoading,
  errorComponent: RouteError,
  notFoundComponent: () => <p className="text-sm text-muted-foreground">Not found.</p>,
  component: Studio,
});

function Studio() {
  // Seed the browser query with the SSR loader result so hydration never hides the gallery.
  const initialData = Route.useLoaderData();
  const { data: catalog } = useSuspenseQuery({ ...catalogQuery, initialData });
  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT);

  const latest = useRef<Draft | null>(null);
  useEffect(() => {
    latest.current ??= restoreStudioDraft();
    setDraft(latest.current);
  }, []);

  // Persist synchronously before navigation, outside React's state updater.
  const update = (patch: Partial<Draft>) => {
    const next = { ...(latest.current ?? restoreStudioDraft()), ...patch };
    latest.current = next;
    writeDraft(next);
    setDraft(next);
  };

  return (
    <>
      <div
        id="studio-gallery"
        role="region"
        aria-label="Studio examples"
        tabIndex={0}
        className="studio-gallery-scroll min-h-0 flex-1 overflow-y-auto scroll-py-3 focus-visible:outline-primary focus-visible:-outline-offset-2"
      >
        <div className="mx-auto w-full max-w-6xl px-3 py-4 sm:px-5">
          <header className="studio-hero relative mb-4 overflow-hidden rounded-2xl border border-border px-5 py-4 sm:px-7 sm:py-5 lg:px-9 lg:py-6">
            <div className="relative md:w-1/2">
              <h1 className="text-2xl font-semibold leading-tight tracking-tight sm:text-3xl lg:text-4xl">
                Turn ideas into <span className="block text-primary">images and video</span>
              </h1>
              <p className="mt-2 text-sm text-foreground/80">
                Describe a scene in English or Burmese to get started.
              </p>
            </div>
          </header>
          <ExampleGallery
            onUse={(example) => {
              update({
                text: example.prompt,
                kind: example.kind,
                ratio: example.ratio,
                modelKey: null,
                batch: false,
              });
              document.getElementById("prompt")?.focus({ preventScroll: true });
              toast(`“${example.title}” loaded into the composer`);
            }}
          />
        </div>
        <SiteFooter />
      </div>
      <Composer
        draft={draft}
        onChange={update}
        starterEnabled={catalog.starterEnabled}
        models={catalog.models}
        ready={catalog.ready}
        maxBatchSize={catalog.maxBatchSize}
        maxActiveJobs={catalog.maxActiveJobs}
      />
    </>
  );
}
