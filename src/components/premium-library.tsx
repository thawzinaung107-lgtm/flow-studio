import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Image as ImageIcon } from "lucide-react";
import { premiumLibraryFn } from "@/lib/premium.functions";
import { MAX_INPUT_BYTES } from "@/lib/video-inputs";
import { PremiumSheet } from "./premium-sheet";
import { Button } from "./ui/button";

export function PremiumLibrary({
  owner,
  remaining,
  exclude,
  close,
  choose,
}: {
  owner: string;
  remaining: number;
  exclude: string[];
  close: () => void;
  choose: (ids: string[]) => void;
}) {
  const [page, setPage] = useState(0);
  const [ids, setIds] = useState<string[]>([]);
  const library = useQuery({
    queryKey: ["premium-images", owner, page],
    queryFn: () => premiumLibraryFn({ data: { page } }),
    enabled: !!owner,
    staleTime: 60_000,
    retry: 1,
  });
  return (
    <PremiumSheet
      title="Choose from Library"
      description={
        remaining === 1
          ? "Choose one private image up to 8 MB."
          : "Select images in order, up to 8 MB each."
      }
      close={close}
    >
      {library.isPending ? (
        <p role="status">Loading your images…</p>
      ) : library.isError ? (
        <Button variant="outline" onClick={() => void library.refetch()}>
          Retry loading images
        </Button>
      ) : !library.data.items.length ? (
        <p>No completed images on this page.</p>
      ) : (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {library.data.items.map((item) => {
            const index = ids.indexOf(item.id);
            const tooLarge = (item.bytes ?? 0) > MAX_INPUT_BYTES;
            const used = exclude.includes(item.id);
            return (
              <button
                type="button"
                key={item.id}
                aria-label={`Select ${item.label} — ${item.prompt}`}
                aria-pressed={index >= 0}
                disabled={
                  tooLarge || used || (index === -1 && ids.length === remaining && remaining > 1)
                }
                onClick={() =>
                  setIds(
                    index >= 0
                      ? ids.filter((id) => id !== item.id)
                      : remaining === 1
                        ? [item.id]
                        : [...ids, item.id],
                  )
                }
                className="focus-ring overflow-hidden rounded-xl border border-white/15 text-left aria-pressed:border-amber-200 aria-pressed:bg-amber-200/10 disabled:opacity-50"
              >
                <div className="relative grid aspect-square place-items-center bg-black/40">
                  <ImageIcon className="size-6 text-stone-400" aria-hidden />
                  {item.url && (
                    <img
                      src={item.url}
                      alt=""
                      loading="lazy"
                      className="absolute inset-0 size-full object-cover"
                      onError={(e) => {
                        e.currentTarget.hidden = true;
                      }}
                    />
                  )}
                  {index >= 0 && (
                    <span className="absolute top-2 right-2 grid size-7 place-items-center rounded-full bg-amber-200 text-sm font-semibold text-black">
                      {index + 1}
                    </span>
                  )}
                </div>
                <span className="block p-2 text-xs">
                  <span className="block truncate font-semibold">{item.label}</span>
                  <span className="block truncate text-stone-300">
                    {tooLarge ? "Over 8 MB" : used ? "Already added" : item.prompt}
                  </span>
                </span>
              </button>
            );
          })}
        </div>
      )}
      <div className="sticky bottom-0 flex flex-wrap justify-between gap-2 bg-stone-950 py-2">
        <div className="flex items-center gap-1">
          <Button variant="ghost" disabled={page === 0} onClick={() => setPage(page - 1)}>
            Back
          </Button>
          <span className="text-xs">{page + 1}</span>
          <Button variant="ghost" disabled={!library.data?.more} onClick={() => setPage(page + 1)}>
            Next
          </Button>
        </div>
        <Button
          className="h-11 bg-amber-200 text-black hover:bg-amber-100"
          disabled={!ids.length || ids.length > remaining}
          onClick={() => choose(ids)}
        >
          Add selected ({ids.length}/{remaining})
        </Button>
      </div>
    </PremiumSheet>
  );
}
