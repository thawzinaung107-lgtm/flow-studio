import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ComponentType, ReactNode } from "react";
import { Route } from "@/routes/_authenticated/library";

const mocks = vi.hoisted(() => ({
  isAdmin: false,
  search: {} as { job?: string },
  navigate: vi.fn(),
  sign: vi.fn(async ({ data }: { data: { paths: string[] } }) => ({
    links: Object.fromEntries(data.paths.map((path) => [path, `https://assets.example/${path}`])),
  })),
  tests: vi.fn(async () => ({ items: [] })),
  items: [
    {
      id: "video-1",
      prompt: "Mountain sunrise",
      model_label: "Cinematic Video",
      kind: "video",
      result_path: "owner/mountain.mp4",
      created_at: new Date().toISOString(),
      credits: 1,
    },
    {
      id: "image-1",
      prompt: "မြန်မာ တောင်တန်း",
      model_label: "Burmese Image",
      kind: "image",
      result_path: "owner/mountain.png",
      created_at: new Date().toISOString(),
      credits: 0,
    },
    {
      id: "video-2",
      prompt: "Ocean waves",
      model_label: "Motion Video",
      kind: "video",
      result_path: "owner/ocean.mp4",
      created_at: new Date().toISOString(),
      credits: 1,
    },
  ],
}));

vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: { id: "owner" } }) }));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: unknown) => ({
    options,
    useSearch: () => mocks.search,
    useNavigate: () => mocks.navigate,
  }),
  Link: ({ children }: { children: ReactNode }) => <a>{children}</a>,
}));
vi.mock("@/lib/queries", () => ({
  accountQuery: {
    queryKey: ["account"],
    queryFn: async () => ({ balance: 0, isAdmin: mocks.isAdmin }),
  },
  libraryQuery: { queryFn: async () => mocks.items },
}));
vi.mock("@/lib/studio.functions", () => ({
  mediaLinksFn: mocks.sign,
  providerTestsFn: mocks.tests,
  mediaDownloadFn: vi.fn(),
}));

function mount() {
  const Page = Route.options.component as ComponentType;
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: 0, retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <Page />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  mocks.isAdmin = false;
  mocks.search = {};
  vi.clearAllMocks();
});

describe("Library filters and search", () => {
  it("filters all, image, and video items and searches English and Burmese text", async () => {
    mount();

    expect(await screen.findByRole("button", { name: /All 3/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Images 1/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Videos 2/ })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Images 1/ }));
    expect(screen.getByRole("button", { name: /Open result: မြန်မာ/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Open result: Mountain/ })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /All 3/ }));
    const search = screen.getByRole("searchbox", { name: "Search prompts or models" });
    fireEvent.change(search, { target: { value: "burmese" } });
    expect(screen.getByRole("button", { name: /Open result: မြန်မာ/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Open result: Ocean/ })).not.toBeInTheDocument();

    fireEvent.change(search, { target: { value: "တောင်" } });
    expect(screen.getByRole("button", { name: /Open result: မြန်မာ/ })).toBeInTheDocument();
  });

  it("shows a clear-filters action when no items match", async () => {
    mount();
    const search = await screen.findByRole("searchbox", { name: "Search prompts or models" });
    fireEvent.change(search, { target: { value: "no such result" } });

    expect(screen.getByText("No library items match your filters.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(screen.getByRole("button", { name: /Open result: Mountain/ })).toBeInTheDocument();
  });
});

describe("Library provider tests and deep links", () => {
  it("hides provider test controls and does not fetch them for non-admins", async () => {
    mount();
    await screen.findByRole("button", { name: /All 3/ });

    expect(screen.queryByRole("button", { name: /Show provider tests/ })).not.toBeInTheDocument();
    expect(mocks.tests).not.toHaveBeenCalled();
  });

  it("shows provider test controls for admins", async () => {
    mocks.isAdmin = true;
    mount();
    expect(await screen.findByRole("button", { name: /Show provider tests/ })).toBeInTheDocument();
  });

  it("opens the matching preview from the job search parameter and clears it on close", async () => {
    mocks.search = { job: "video-2" };
    mount();

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Ocean waves")).toBeInTheDocument();

    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => expect(mocks.navigate).toHaveBeenCalledWith({ search: {}, replace: true }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });
});
