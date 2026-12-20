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
      { title: "Flow Studio · AI image and video studio" },
      { name: "description", content: "Write a prompt, pick a model, see the credit cost up front and queue images or video. Works with Burmese prompts." },
      { property: "og:title", content: "Flow Studio · AI image and video studio" },
      { property: "og:description", content: "Write a prompt, pick a model, see the credit cost up front and queue images or video." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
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
      <header className="mb-5">
        <h1 className="text-xl font-semibold tracking-tight sm:text-2xl">Studio</h1>
        <p className="mt-1 text-sm text-muted-foreground">Start from an example or write your own prompt in the composer below.</p>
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
