import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ExampleGallery, StudioLoading } from "@/components/example-gallery";
import { EXAMPLES } from "@/lib/examples";

afterEach(cleanup);

describe("Studio examples", () => {
  it("announces loading without presenting clickable placeholders", () => {
    render(<StudioLoading />);
    expect(screen.getByRole("status")).toHaveTextContent("Loading Scene Flow studio");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("prioritizes only the first card and offers responsive previews with JPEG fallbacks", () => {
    const { container } = render(<ExampleGallery onUse={vi.fn()} />);
    const previews = container.querySelectorAll("picture");
    expect(previews).toHaveLength(EXAMPLES.length);
    previews.forEach((picture, index) => {
      const image = picture.querySelector("img")!;
      const source = picture.querySelector("source")!;
      const path = image.getAttribute("src")!.replace(/\.jpg$/, "");
      expect(source).toHaveAttribute("type", "image/avif");
      expect(source).toHaveAttribute("srcset", `${path}-400.avif 400w, ${path}-768.avif 768w`);
      expect(source.getAttribute("sizes")).toContain("360px");
      expect(image).toHaveAttribute("loading", index === 0 ? "eager" : "lazy");
      expect(image).toHaveAttribute("fetchpriority", index === 0 ? "high" : "auto");
    });
  });

  it("keeps each image placeholder until its own load or failure event", () => {
    const { container } = render(<ExampleGallery onUse={vi.fn()} />);
    const images = container.querySelectorAll("img");
    const pending = () => container.querySelectorAll('[data-skeleton="image"]').length;
    expect(pending()).toBe(EXAMPLES.length);
    fireEvent.load(images[0]!);
    expect(pending()).toBe(EXAMPLES.length - 1);
    fireEvent.error(images[1]!);
    expect(screen.getByText("Preview unavailable")).toBeInTheDocument();
    expect(pending()).toBe(EXAMPLES.length - 2);
    images.forEach((image, i) => {
      if (i > 1) fireEvent.load(image);
    });
    expect(pending()).toBe(0);
  });

  it("keeps all prompts and their original generation settings after reordering previews", () => {
    const onUse = vi.fn();
    render(<ExampleGallery onUse={onUse} />);
    const cards = screen.getAllByRole("button");
    expect(cards).toHaveLength(EXAMPLES.length);
    for (const example of EXAMPLES) {
      const card = screen.getByRole("button", { name: `Use example prompt: ${example.title}` });
      expect(card).toHaveAccessibleDescription(example.prompt);
      if (example.lang)
        expect(screen.getByText(example.prompt)).toHaveAttribute("lang", example.lang);
      fireEvent.click(card);
      expect(onUse).toHaveBeenLastCalledWith(example);
    }
    expect(onUse).toHaveBeenCalledTimes(EXAMPLES.length);
  });
});
