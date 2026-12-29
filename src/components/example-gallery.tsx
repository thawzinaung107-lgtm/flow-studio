import { Clapperboard, CornerLeftUp, Image as ImageIcon } from "lucide-react";
import { PreviewImage } from "@/components/preview-image";
import { EXAMPLES, type Example } from "@/lib/examples";

// Keep the wide shots together in the first desktop row. Only the preview is cropped.
const gallery = [
  ...EXAMPLES.filter((example) => example.ratio === "16:9"),
  ...EXAMPLES.filter((example) => example.ratio !== "16:9"),
];
const grid = "grid gap-4 sm:grid-cols-2 lg:grid-cols-3";

export function StudioLoading() {
  return (
    <div
      role="status"
      data-skeleton="studio"
      className="mx-auto w-full max-w-6xl overflow-hidden px-3 pt-4 sm:px-5"
    >
      <span className="sr-only">Loading Scene Flow studio</span>
      <div aria-hidden className="motion-safe:animate-pulse">
        <div className="mb-5 h-36 rounded-2xl bg-card sm:h-40" />
        <div className="mb-3 h-6 w-48 rounded-md bg-secondary" />
        <div className={grid}>
          {gallery.map(({ id }) => (
            <div key={id} className="overflow-hidden rounded-xl border bg-card">
              <div className="aspect-video bg-secondary" />
              <div className="space-y-3 p-4">
                <div className="h-4 w-2/3 rounded bg-muted-foreground/25" />
                <div className="h-3 rounded bg-muted-foreground/15" />
                <div className="h-3 w-4/5 rounded bg-muted-foreground/15" />
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

export function ExampleGallery({ onUse }: { onUse: (example: Example) => void }) {
  return (
    <section aria-labelledby="examples-heading">
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 id="examples-heading" className="text-lg font-semibold tracking-tight">
          Start from an example
        </h2>
        <p className="text-[13px] text-muted-foreground">
          Choose a sample to replace your current prompt.
        </p>
      </div>
      <ul className={grid}>
        {gallery.map((example, index) => (
          <li key={example.id} className="min-w-0">
            <button
              type="button"
              onClick={() => onUse(example)}
              aria-label={`Use example prompt: ${example.title}`}
              aria-describedby={`example-${example.id}`}
              className="group focus-ring flex h-full w-full cursor-pointer flex-col overflow-hidden rounded-xl border border-border bg-card text-left transition-[border-color,box-shadow] hover:border-primary/65 hover:shadow-glow focus-visible:border-primary focus-visible:shadow-glow"
            >
              <span
                className={`relative block w-full shrink-0 overflow-hidden bg-secondary sm:max-lg:aspect-[4/3] ${
                  example.ratio === "16:9" ? "aspect-video" : "aspect-square lg:aspect-[4/5]"
                }`}
              >
                <PreviewImage
                  src={example.image}
                  alt=""
                  style={{ objectPosition: example.previewPosition }}
                  width={example.width}
                  height={example.height}
                  avif={{
                    srcSet: `/gallery/${example.id}-400.avif 400w, /gallery/${example.id}-768.avif 768w`,
                    sizes:
                      "(min-width: 1152px) 360px, (min-width: 1024px) calc((100vw - 72px) / 3), (min-width: 640px) calc((100vw - 56px) / 2), calc(100vw - 24px)",
                  }}
                  loading={index === 0 ? "eager" : "lazy"}
                  fetchPriority={index === 0 ? "high" : "auto"}
                  className="absolute inset-0 size-full object-cover motion-safe:transition-transform motion-safe:duration-500 motion-safe:group-hover:scale-[1.03]"
                />
                <span className="absolute inset-x-2.5 top-2.5 flex flex-wrap gap-1.5">
                  <span className="rounded-full bg-primary px-2 py-1 text-xs font-semibold uppercase tracking-wide text-primary-foreground">
                    Example
                  </span>
                  <span className="inline-flex items-center gap-1 rounded-full bg-background/95 px-2 py-1 text-xs font-medium text-foreground backdrop-blur-md">
                    {example.kind === "video" ? (
                      <Clapperboard className="size-3.5" aria-hidden />
                    ) : (
                      <ImageIcon className="size-3.5" aria-hidden />
                    )}
                    {example.kind === "video" ? "Video prompt · still shown" : "Image prompt"}
                  </span>
                </span>
              </span>
              <span className="block w-full border-t border-border p-3">
                <span className="flex flex-wrap items-center justify-between gap-1">
                  <span className="text-sm font-semibold">{example.title}</span>
                  <span className="inline-flex items-center gap-1 rounded-full bg-primary/10 px-2 py-1 text-xs font-semibold text-primary transition-colors group-hover:bg-primary group-hover:text-primary-foreground group-focus-visible:bg-primary group-focus-visible:text-primary-foreground">
                    <CornerLeftUp className="size-3.5" aria-hidden /> Use prompt
                  </span>
                </span>
                <span
                  id={`example-${example.id}`}
                  lang={example.lang}
                  className={`mt-2 block text-sm text-muted-foreground ${example.lang === "my" ? "leading-7" : "leading-[1.55]"}`}
                >
                  {example.prompt}
                </span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
