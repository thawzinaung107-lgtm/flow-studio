import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { AdminPremiumPricing } from "@/components/admin-premium-pricing";

const api = vi.hoisted(() => ({
  premiumAdminFn: vi.fn(),
  premiumAdminStatusFn: vi.fn(),
  premiumSaveFn: vi.fn(),
}));
vi.mock("@/lib/premium.functions", () => api);
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

function mount(ready = true) {
  api.premiumAdminStatusFn.mockResolvedValue({ balance: 0, connected: true, available: [] });
  api.premiumAdminFn.mockResolvedValue({
    ready,
    prices: { p480: 2, p720: 4, p1080: null, kling: 100 },
  });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <AdminPremiumPricing />
    </QueryClientProvider>,
  );
}

it("saves per-second rates and a flat Kling price, disabling blank options", async () => {
  mount();
  api.premiumSaveFn.mockResolvedValue({ ok: true });
  const change = (name: RegExp, value: string) =>
    fireEvent.change(screen.getByLabelText(name), { target: { value } });
  const save = await screen.findByRole("button", { name: "Save Premium prices" });
  expect(save).toBeDisabled();
  change(/Seedance.*480p.*per second/, "");
  change(/Seedance.*1080p.*per second/, "1");
  change(/Kling.*10s.*720p.*per generation/, "10000");
  fireEvent.click(save);
  await screen.findByText("Premium prices saved.");
  expect(api.premiumSaveFn).toHaveBeenCalledWith({
    data: { p480: null, p720: 4, p1080: 1, kling: 10000 },
  });
});

it("blocks invalid rates and keeps edits after a failed save", async () => {
  mount();
  api.premiumSaveFn.mockResolvedValue({ ok: false });
  const input = await screen.findByLabelText(/Seedance.*720p/);
  const save = screen.getByRole("button", { name: "Save Premium prices" });
  for (const value of ["0", "1.5", "10001", "abc"]) {
    fireEvent.change(input, { target: { value } });
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(save).toBeDisabled();
  }
  fireEvent.change(input, { target: { value: "5" } });
  fireEvent.click(save);
  await screen.findByRole("alert");
  expect(input).toHaveValue("5");
  expect(save).toBeEnabled();
});

it("does not allow edits before Premium pricing is ready", async () => {
  mount(false);
  await screen.findByRole("alert");
  expect(screen.queryByRole("button", { name: "Save Premium prices" })).toBeNull();
  expect(await screen.findByText("0 credits")).toBeInTheDocument();
});
