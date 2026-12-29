import { ImageOff } from "lucide-react";
import { useEffect, useRef, useState, type ComponentPropsWithoutRef } from "react";

type PreviewProps = Pick<
  ComponentPropsWithoutRef<"img">,
  "alt" | "width" | "height" | "loading" | "fetchPriority" | "style" | "className"
> & { src: string; avif?: { srcSet: string; sizes: string } };

// The parent reserves the frame. Each preview loads independently of the catalog.
export function PreviewImage({ src, alt, avif, ...props }: PreviewProps) {
  const ref = useRef<HTMLImageElement>(null);
  const [state, setState] = useState<"loading" | "loaded" | "error">("loading");

  useEffect(() => {
    // A cached image may have finished before React attached the event handlers.
    const image = ref.current;
    if (image?.complete) setState(image.naturalWidth > 0 ? "loaded" : "error");
  }, [src]);

  if (state === "error") {
    return alt ? (
      <span className="font-semibold">{alt}</span>
    ) : (
      <span className="absolute inset-0 flex items-center justify-center gap-2 bg-secondary text-sm text-muted-foreground">
        <ImageOff aria-hidden className="size-4" /> Preview unavailable
      </span>
    );
  }

  const image = (
    <img
      {...props}
      ref={ref}
      src={src}
      alt={alt}
      decoding="async"
      onLoad={() => setState("loaded")}
      onError={() => setState("error")}
    />
  );

  return (
    <>
      {state === "loading" && (
        <span
          aria-hidden="true"
          data-skeleton="image"
          className="pointer-events-none absolute inset-0 rounded-[inherit] bg-muted-foreground/20 motion-safe:animate-pulse"
        />
      )}
      {avif ? (
        <picture>
          <source type="image/avif" {...avif} />
          {image}
        </picture>
      ) : (
        image
      )}
    </>
  );
}
