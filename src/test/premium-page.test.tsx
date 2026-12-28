import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, cleanup, fireEvent, within, waitFor } from "@testing-library/react";
import { it, expect, vi, afterEach } from "vitest";
import type { ComponentType, ReactNode } from "react";
const api = vi.hoisted(() => ({
  premiumQuoteFn: vi.fn(),
  premiumCatalogFn: vi.fn(),
  premiumSubmitFn: vi.fn(),
}));
vi.mock("@/lib/premium.functions", () => api);
vi.mock("@/lib/studio.functions", () => ({
  uploadVideoInputFn: vi.fn(),
  removeVideoInputFn: vi.fn(),
}));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: { id: "demo" } }) }));
vi.mock("@/lib/queries", () => ({
  accountQuery: { queryKey: ["account"], queryFn: async () => ({ balance: 100 }) },
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (f: unknown) => f }));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: unknown) => ({ options }),
  Link: ({ children }: { children: ReactNode }) => <span>{children}</span>,
}));
vi.mock("@/components/states", () => ({ RouteError: () => null }));
import { Route } from "@/routes/_authenticated/premium";
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});
async function mount() {
  api.premiumCatalogFn.mockResolvedValue({
    ready: true,
    available: ["seedance", "kling"],
    prices: { p480: null, p720: 4, p1080: null, kling: 45 },
  });
  api.premiumQuoteFn.mockResolvedValue({ ok: true, total: 20, code: "quoted" });
  api.premiumSubmitFn.mockResolvedValue({ ok: true, code: "queued" });
  const Page = Route.options.component as ComponentType;
  render(
    <QueryClientProvider client={new QueryClient()}>
      <Page />
    </QueryClientProvider>,
  );
  fireEvent.change(screen.getByLabelText("Your prompt"), { target: { value: "A forest" } });
  await waitFor(() => expect(screen.getByRole("button", { name: /Generate video/ })).toBeEnabled());
}
it("isolates Kling inputs and blocks unpriced Seedance options", async () => {
  await mount();
  const mode = screen.getByLabelText("Creation mode");
  expect(within(mode).getAllByRole("option")).toHaveLength(1);
  fireEvent.change(screen.getByLabelText("Resolution"), { target: { value: "480p" } });
  expect(screen.getByRole("button", { name: /Generate video/ })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: /Kling 3.0 Video/ }));
  expect(within(mode).getAllByRole("option")).toHaveLength(1);
  expect(mode).toHaveValue("i2v");
  expect(screen.getByRole("button", { name: /Generate video/ })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: /Seedance 2.5/ }));
  expect(mode).toHaveValue("t2v");
});
it("only submits a paid job after explicit confirmation", async () => {
  await mount();
  fireEvent.click(screen.getByRole("button", { name: /Generate video/ }));
  expect(api.premiumSubmitFn).not.toHaveBeenCalled();
  fireEvent.click(await screen.findByRole("button", { name: "Confirm 20 credits" }));
  await waitFor(() =>
    expect(api.premiumSubmitFn).toHaveBeenCalledWith({
      data: expect.objectContaining({
        expectedTotal: 20,
        model: "seedance",
        duration: 5,
        images: [],
      }),
    }),
  );
});
