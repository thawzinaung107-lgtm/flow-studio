import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { it, expect, vi, afterEach } from "vitest";
import type { ComponentType, ReactNode } from "react";
const api = vi.hoisted(() => ({
  account: vi.fn(),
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
  accountQuery: { queryKey: ["account"], queryFn: api.account },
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
function mount() {
  api.account.mockResolvedValue({ balance: 100 });
  api.premiumCatalogFn.mockResolvedValue({
    ready: true,
    available: ["seedance"],
    prices: { p720: 4 },
  });
  const Page = Route.options.component as ComponentType;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <Page />
    </QueryClientProvider>,
  );
  fireEvent.change(screen.getByLabelText("Your prompt"), { target: { value: "A forest" } });
}
const generate = () => screen.getByRole("button", { name: /Generate video/ });
it("retains the customer price and retries only the failed account query", async () => {
  api.account.mockRejectedValueOnce(new Error("account"));
  mount();
  expect(await screen.findByText("Could not load your wallet balance.")).toBeInTheDocument();
  expect(screen.getByText("20 credits")).toBeInTheDocument();
  expect(generate()).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Retry wallet" }));
  await waitFor(() => expect(generate()).toBeEnabled());
  expect(api.premiumCatalogFn).toHaveBeenCalledTimes(1);
});
it("retains a zero balance when pricing fails and does not refetch the wallet", async () => {
  api.account.mockResolvedValueOnce({ balance: 0 });
  api.premiumCatalogFn.mockRejectedValueOnce(new Error("catalog"));
  mount();
  expect(await screen.findByText("Could not load Premium pricing.")).toBeInTheDocument();
  expect(screen.getByText("0", { selector: "strong" })).toBeInTheDocument();
  expect(screen.getByText("Unavailable", { selector: "dd" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Retry pricing" }));
  expect(await screen.findByText("20 credits")).toBeInTheDocument();
  expect(generate()).toBeDisabled();
  expect(api.account).toHaveBeenCalledTimes(1);
});
it("recovers independently when both requests fail", async () => {
  api.account.mockRejectedValueOnce(new Error("account"));
  api.premiumCatalogFn.mockRejectedValueOnce(new Error("catalog"));
  mount();
  expect(
    await screen.findByText("Could not load Premium pricing and your wallet balance."),
  ).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Retry pricing" }));
  expect(await screen.findByText("Could not load your wallet balance.")).toBeInTheDocument();
  expect(generate()).toBeDisabled();
  expect(api.account).toHaveBeenCalledTimes(1);
});
