import { Clapperboard, CornerLeftUp, Image as ImageIcon } from "lucide-react";
import { EXAMPLES, type Example } from "@/lib/examples";

export function ExampleGallery({ onUse }: { onUse: (example: Example) => void }) {
  return (
    <section aria-labelledby="examples-heading" >
      <div className="mb-4 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 id="examples-heading" className="text-lg font-semibold tracking-tight">Start from an example</h2>
        <p className="text-xs text-muted-foreground">Curated examples to show prompt styles. Not made by your account.</p>
      </div>
      <ul className="columns-1 gap-4 min-[520px]:columns-2 lg:columns-3">
        {EXAMPLES.map((example) => (
          <li key={example.id} className="mb-4 break-inside-avoid">
            <button
              type="button"
              onClick={() => onUse(example)}
              aria-label={`Use example prompt: ${example.title}`}
              className="group focus-ring relative block w-full overflow-hidden rounded-xl border border-border bg-card text-left transition-shadow hover:shadow-glow focus-visible:shadow-glow"
            >
              <img
                src={example.image}
                alt={example.title}
                width={example.width}
                height={example.height}
                loading="lazy"
                decoding="async"
                className="block h-auto w-full transition-transform duration-500 group-hover:scale-[1.03] motion-reduce:transition-none"
              />
              <span className="absolute left-2.5 top-2.5 flex gap-1.5">
                <span className="rounded-full bg-primary px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-primary-foreground">Example</span>
                <span className="inline-flex items-center gap-1 rounded-full bg-background/80 px-2 py-0.5 text-[11px] font-medium backdrop-blur-sm">
                  {example.kind === "video" ? <Clapperboard className="size-3" aria-hidden /> : <ImageIcon className="size-3" aria-hidden />}
                  {example.kind === "video" ? "Video prompt · still shown" : "Image prompt"}
                </span>
              </span>
              <span className="block border-t border-border p-3">
                <span className="flex items-center justify-between gap-3">
                  <span className="min-w-0 truncate text-sm font-medium">{example.title}</span>
                  <span className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-primary">
                    <CornerLeftUp className="size-3.5" aria-hidden /> Use prompt
                  </span>
                </span>
                <span lang={example.lang} className={`mt-1.5 line-clamp-2 text-xs text-muted-foreground group-hover:line-clamp-none group-focus-visible:line-clamp-none ${example.lang ? "leading-loose" : ""}`}>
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
