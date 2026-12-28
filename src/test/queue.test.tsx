import { cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { Route } from "@/routes/_authenticated/queue";

const jobs = [
  {
    id: "running-job",
    status: "running",
    kind: "image",
    prompt: "A running image",
    model_label: "Image model",
    credits: 1,
    created_at: new Date().toISOString(),
  },
  {
    id: "succeeded-job",
    status: "succeeded",
    kind: "video",
    prompt: "A finished video",
    model_label: "Video model",
    credits: 1,
    created_at: new Date().toISOString(),
  },
  ...["failed", "needs_review", "canceled", "cancelled"].map((status) => ({
    id: status,
    status,
    kind: "image",
    prompt: `Job ${status}`,
    model_label: "Image model",
    credits: 1,
    error_message: "TopAPI SECRET_ERROR raw error",
    error_code: "SECRET_ERROR",
    created_at: new Date().toISOString(),
  })),
];

vi.mock("@tanstack/react-start", () => ({ useServerFn: () => vi.fn() }));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: unknown) => ({ options }),
  Link: ({
    to,
    search,
    children,
  }: {
    to: string;
    search?: { job?: string };
    children: ReactNode;
  }) => <a href={search?.job ? `${to}?job=${search.job}` : to}>{children}</a>,
}));
vi.mock("@/lib/queries", () => ({
  jobsQuery: { queryKey: ["jobs"], queryFn: async () => jobs },
}));
vi.mock("@/lib/studio.functions", () => ({ cancelJobFn: vi.fn() }));

afterEach(() => cleanup());

it("keeps queue notices customer-facing and deep-links succeeded jobs", async () => {
  const Page = Route.options.component as () => ReactNode;
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <Page />
    </QueryClientProvider>,
  );

  expect(await screen.findAllByText(/Loading · \d+%/)).toHaveLength(2);
  expect(screen.getByText("Done")).toBeInTheDocument();
  expect(screen.getByText("Refunded")).toBeInTheDocument();
  expect(screen.getAllByText("Canceled")).toHaveLength(2);
  expect(screen.getAllByRole("progressbar")).toHaveLength(2);
  expect(screen.queryByRole("note")).not.toBeInTheDocument();
  expect(document.body).not.toHaveTextContent("SECRET_ERROR");
  expect(document.body).not.toHaveTextContent("TopAPI");
  expect(screen.getByRole("link", { name: "View in library" })).toHaveAttribute(
    "href",
    "/library?job=succeeded-job",
  );
});
