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

  it("keeps all prompts and their original generation settings after reordering previews", () => {
    const onUse = vi.fn();
    render(<ExampleGallery onUse={onUse} />);
    const cards = screen.getAllByRole("button");
    expect(cards).toHaveLength(EXAMPLES.length);
    for (const example of EXAMPLES) {
      const card = screen.getByRole("button", { name: `Use example prompt: ${example.title}` });
      expect(card).toHaveAccessibleDescription(example.prompt);
      if (example.lang) expect(screen.getByText(example.prompt)).toHaveAttribute("lang", example.lang);
      fireEvent.click(card);
      expect(onUse).toHaveBeenLastCalledWith(example);
    }
    expect(onUse).toHaveBeenCalledTimes(EXAMPLES.length);
  });
});
