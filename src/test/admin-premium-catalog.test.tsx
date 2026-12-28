import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { AdminPremiumPricing } from "@/components/admin-premium-pricing";
import { DEFAULT_FINANCE, MODELS, OPTIONS } from "@/lib/premium-models";

const api = vi.hoisted(() => ({
  premiumAdminFn: vi.fn(),
  premiumAdminStatusFn: vi.fn(),
  premiumSaveFn: vi.fn(),
}));
vi.mock("@/lib/premium.functions", () => api);
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
afterEach(cleanup);

it("saves model visibility, finance and target prices together while retaining disabled rates", async () => {
  const enabled = MODELS.map((model) => model.key);
  const prices = Object.fromEntries(OPTIONS.map((option) => [option.key, option.suggested]));
  api.premiumAdminFn.mockResolvedValue({
    ready: true,
    enabled,

    prices,
    finance: DEFAULT_FINANCE,
  });
  api.premiumAdminStatusFn.mockResolvedValue({
    available: enabled.slice(1),
    balance: 1234,
    connected: true,
  });
  api.premiumSaveFn.mockResolvedValue({ ok: true });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <AdminPremiumPricing />
    </QueryClientProvider>,
  );
  await screen.findByText("1,234 credits");
  expect(screen.getByText("Maintenance")).toBeInTheDocument();
  expect(screen.getAllByRole("switch")).toHaveLength(8);
  fireEvent.click(screen.getByRole("switch", { name: "Enable Seedance 2.5" }));
  const save = screen.getByRole("button", { name: "Save Premium prices" });
  const margin = screen.getByLabelText("Target margin (%)");
  fireEvent.change(margin, { target: { value: "96" } });
  expect(save).toBeDisabled();
  fireEvent.change(margin, { target: { value: "75" } });
  fireEvent.click(
    screen.getByRole("button", { name: "Apply target rate for Seedance 2.5 · 480p" }),
  );
  fireEvent.change(screen.getByLabelText(/Seedance.*720p.*per second/), { target: { value: "" } });
  fireEvent.click(save);
  await screen.findByText("Premium prices saved.");
  expect(api.premiumSaveFn).toHaveBeenCalledWith({
    data: {
      enabled: enabled.slice(1),
      finance: { ...DEFAULT_FINANCE, margin: 75 },
      prices: { ...prices, p480: 7, p720: null },
    },
  });
});

it("keeps rates editable when the wallet check fails", async () => {
  api.premiumAdminFn.mockResolvedValue({
    ready: true,
    prices: { p720: 8 },
    enabled: [],
    finance: DEFAULT_FINANCE,
  });
  api.premiumAdminStatusFn.mockRejectedValue(new Error("unavailable"));
  render(
    <QueryClientProvider client={new QueryClient()}>
      <AdminPremiumPricing />
    </QueryClientProvider>,
  );
  expect(await screen.findByText("Disconnected")).toBeInTheDocument();
  expect(await screen.findByLabelText(/Seedance.*720p.*per second/)).toHaveValue("8");
  expect(screen.getAllByRole("switch")).toHaveLength(8);
});
