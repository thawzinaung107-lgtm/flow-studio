import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import type { ComponentType, ReactNode } from "react";
import { Route } from "@/routes/_authenticated/library";

const mocks = vi.hoisted(() => ({
  navigate: vi.fn(),
  sign: vi.fn(async ({ data }: { data: { paths: string[] } }) => ({
    links: Object.fromEntries(data.paths.map((path) => [path, "https://assets.example/" + path])),
  })),
  tests: vi.fn(async () => ({
    items: [
      {
        path: "owner/smoke-tests/run/demo.webm",
        run: "run",
        name: "demo.webm",
        kind: "video",
        bytes: 120,
      },
    ],
  })),
}));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: { id: "owner" } }) }));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: unknown) => ({
    options,
    useSearch: () => ({}),
    useNavigate: () => vi.fn(),
  }),
  Link: ({ children }: { children: ReactNode }) => <a>{children}</a>,
}));
vi.mock("@/lib/queries", () => ({
  accountQuery: { queryKey: ["account"], queryFn: async () => ({ balance: 0, isAdmin: true }) },
  libraryQuery: {
    queryFn: async () => [
      {
        id: "job",
        prompt: "Mountain",
        model_label: "Model",
        kind: "video",
        result_path: "owner/a.mp4",
        created_at: new Date().toISOString(),
        credits: 0,
      },
      { id: "job2", prompt: "River", kind: "video", result_path: "owner/b.mp4" },
      {
        id: "job3",
        prompt: "Photo",
        model_label: "Model",
        created_at: new Date().toISOString(),
        credits: 0,
        kind: "image",
        result_path: "owner/photo.png",
      },
    ],
  },
}));
vi.mock("@/lib/studio.functions", () => ({
  mediaLinksFn: mocks.sign,
  providerTestsFn: mocks.tests,
  mediaDownloadFn: vi.fn(),
}));

function mount() {
  const Page = Route.options.component as ComponentType;
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: 0 } } });
  render(
    <QueryClientProvider client={client}>
      <Page />
    </QueryClientProvider>,
  );
}
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

it("only signs thumbnails before a click, even for a broken poster", async () => {
  mount();
  const tile = await screen.findByRole("button", { name: /Open result: Mountain/ });
  await waitFor(() => expect(tile.querySelector("img")?.getAttribute("loading")).toBe("lazy"));
  expect(mocks.sign.mock.calls.map(([v]) => v.data.paths)).toEqual([
    ["owner/thumbs/a.mp4.jpg", "owner/thumbs/b.mp4.jpg", "owner/thumbs/photo.png.jpg"],
  ]);
  expect(mocks.tests).not.toHaveBeenCalled();
  fireEvent.error(tile.querySelector("img")!);
  expect(document.querySelector("video")).toBeNull();
  expect(mocks.sign).toHaveBeenCalledTimes(1);
  fireEvent.click(tile);
  await waitFor(() =>
    expect(document.querySelector("video")?.src).toBe("https://assets.example/owner/a.mp4"),
  );
  expect(mocks.sign).toHaveBeenLastCalledWith({ data: { paths: ["owner/a.mp4"] } });
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  await waitFor(() => expect(document.querySelector("video")).toBeNull());
});

it("waits for a click before requesting a full image even when its thumbnail fails", async () => {
  mount();
  const tile = await screen.findByRole("button", { name: /Open result: Photo/ });
  await waitFor(() =>
    expect(tile.querySelector("img")?.src).toBe(
      "https://assets.example/owner/thumbs/photo.png.jpg",
    ),
  );
  fireEvent.error(tile.querySelector("img")!);
  expect(tile.querySelector("img")).toBeNull();
  expect(mocks.sign).toHaveBeenCalledTimes(1);
  fireEvent.click(tile);
  await waitFor(() =>
    expect(screen.getByRole("dialog").querySelector("img")?.src).toBe(
      "https://assets.example/owner/photo.png",
    ),
  );
  expect(mocks.sign).toHaveBeenLastCalledWith({ data: { paths: ["owner/photo.png"] } });
});

it("defers provider files and only requests the selected test video", async () => {
  mount();
  await screen.findByRole("button", { name: /Open result: River/ });
  fireEvent.click(screen.getByRole("button", { name: /Show provider tests/ }));
  const tile = await screen.findByRole("button", { name: /Open provider test/ });
  await waitFor(() =>
    expect(tile.querySelector("img")?.src).toContain("/owner/thumbs/t/run/demo.webm.jpg"),
  );
  expect(document.querySelector("video")).toBeNull();
  expect(mocks.sign).toHaveBeenCalledTimes(2);
  fireEvent.click(tile);
  await waitFor(() =>
    expect(document.querySelector("video")?.src).toBe(
      "https://assets.example/owner/smoke-tests/run/demo.webm",
    ),
  );
});
