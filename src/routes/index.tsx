import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Composer } from "@/components/composer";
import { ExampleGallery } from "@/components/example-gallery";
import { RouteError } from "@/components/states";
import { EMPTY_DRAFT, readDraft, writeDraft, type Draft } from "@/lib/draft";
import { catalogQuery } from "@/lib/queries";

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      { title: "Scene Flow · AI image and video studio" },
      { name: "description", content: "Write a prompt, pick a model, see the credit cost up front and queue images or video. Works with Burmese prompts." },
      { property: "og:title", content: "Scene Flow · AI image and video studio" },
      { property: "og:description", content: "Write a prompt, pick a model, see the credit cost up front and queue images or video." },
      { property: "og:type", content: "website" },
    ],
  }),
  loader: ({ context }) => context.queryClient.ensureQueryData(catalogQuery),
  errorComponent: RouteError,
  notFoundComponent: () => <p className="text-sm text-muted-foreground">Not found.</p>,
  component: Studio,
});

function Studio() {
  const { data: catalog } = useSuspenseQuery(catalogQuery);
  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT);

  // Restore the draft kept in this browser once the page is live.
  useEffect(() => {
    setDraft(readDraft());
  }, []);
  // Only a change the person makes is written back, so loading can never wipe a stored draft.
  const update = (patch: Partial<Draft>) =>
    setDraft((current) => {
      const next = { ...current, ...patch };
      writeDraft(next);
      return next;
    });

  return (
    <div>
      <header className="studio-hero relative mb-6 overflow-hidden rounded-2xl border border-border px-5 py-6 sm:p-8 lg:p-10">
        <div className="relative md:w-1/2">
          <h1 className="text-2xl font-semibold leading-tight tracking-tight sm:text-3xl lg:text-4xl">
            Turn ideas into <span className="block text-primary">images and video</span>
          </h1>
          <p className="mt-3 text-sm text-foreground/80">Write a prompt below or choose an example to get started.</p>
        </div>
      </header>
      <ExampleGallery
        onUse={(example) => {
          update({ text: example.prompt, kind: example.kind, ratio: example.ratio, modelKey: null, batch: false });
          document.getElementById("prompt")?.focus({ preventScroll: true });
          toast(`“${example.title}” loaded into the composer`);
        }}
      />
      <Composer
        draft={draft}
        onChange={update}
        models={catalog.models}
        ready={catalog.ready}
        maxBatchSize={catalog.maxBatchSize}
        maxActiveJobs={catalog.maxActiveJobs}
      />
    </div>
  );
}
