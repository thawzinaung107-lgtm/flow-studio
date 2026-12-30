import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { Muse2ApiPanel } from "@/components/muse2api-panel";

const api = vi.hoisted(() => ({ muse2ApiMetadataFn: vi.fn(), muse2ApiActionFn: vi.fn() }));
vi.mock("@/lib/muse2api-admin.functions", () => api);
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});
const baseUrl = "https://example.org/v1";
const empty = {
  configured: false,
  enabled: false,
  version: 1,
  baseUrl,
  updatedAt: null,
};
const saved = {
  ...empty,
  configured: true,
  enabled: true,
  version: 2,
  updatedAt: "2026-12-28T00:00:00Z",
};
function mount() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <Muse2ApiPanel />
    </QueryClientProvider>,
  );
}

it("tests and saves a new key, clears the password, then updates settings and confirms removal", async () => {
  api.muse2ApiMetadataFn
    .mockResolvedValueOnce(empty)
    .mockResolvedValueOnce(saved)
    .mockResolvedValueOnce({ ...saved, enabled: false, version: 3 })
    .mockResolvedValue({ ...empty, version: 4 });
  api.muse2ApiActionFn.mockResolvedValue({ ok: true });
  mount();
  await screen.findByText("Not configured");
  const password = screen.getByLabelText("API Key");
  expect(password).toHaveAttribute("type", "password");
  expect(password).toHaveValue("");
  expect(screen.getByText("Save Key")).toBeDisabled();
  expect(screen.getByText("Remove Key")).toBeDisabled();
  const key = "synthetic-test-key";
  fireEvent.change(password, { target: { value: key } });
  fireEvent.click(screen.getByRole("switch"));
  fireEvent.click(screen.getByText("Test"));
  await screen.findByText("Connection successful.");
  expect(api.muse2ApiActionFn).toHaveBeenLastCalledWith({
    data: { action: "test", baseUrl, version: 1, key },
  });
  fireEvent.click(screen.getByText("Save Key"));
  await screen.findByText("Configured");
  expect(api.muse2ApiActionFn).toHaveBeenLastCalledWith({
    data: { action: "save", baseUrl, version: 1, key, enabled: true },
  });
  expect(screen.getByLabelText("API Key")).toHaveValue("");
  expect(screen.getByText("Enabled")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("switch"));
  fireEvent.click(screen.getByText("Save Settings"));
  await screen.findByText("Disabled");
  expect(api.muse2ApiActionFn).toHaveBeenLastCalledWith({
    data: { action: "settings", baseUrl, version: 2, enabled: false },
  });
  fireEvent.click(screen.getByText("Remove Key"));
  fireEvent.click(await screen.findByText("Confirm removal"));
  await screen.findByText("Not configured");
  expect(api.muse2ApiActionFn).toHaveBeenLastCalledWith({
    data: { action: "remove", version: 3 },
  });
});

it("refreshes on stale and never renders a server secret or diagnostic", async () => {
  api.muse2ApiMetadataFn
    .mockResolvedValueOnce({ ...saved, secret: "do-not-show" })
    .mockResolvedValue({ ...saved, version: 4, baseUrl: "https://new.example.org" });
  api.muse2ApiActionFn
    .mockResolvedValueOnce({ ok: false, code: "stale" })
    .mockRejectedValueOnce(new Error("do-not-show"));
  mount();
  expect(await screen.findByLabelText("API Key")).toHaveValue("");
  fireEvent.click(screen.getByText("Save Settings"));
  await screen.findByText(/Settings changed elsewhere/);
  expect(screen.getByLabelText("Base URL")).toHaveValue("https://new.example.org");
  fireEvent.click(screen.getByText("Test"));
  await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Request failed"));
  expect(api.muse2ApiActionFn).toHaveBeenLastCalledWith({
    data: { action: "test", baseUrl: "https://new.example.org", version: 4 },
  });
  expect(document.body.innerHTML).not.toContain("do-not-show");
});

it("requires a fresh key when changing the stored destination before testing or saving settings", async () => {
  api.muse2ApiMetadataFn.mockResolvedValue(saved);
  api.muse2ApiActionFn.mockResolvedValue({ ok: false, code: "reenter_key" });
  mount();
  await screen.findByText("Configured");
  fireEvent.change(screen.getByLabelText("Base URL"), {
    target: { value: "https://other.example.org" },
  });
  fireEvent.click(screen.getByText("Test"));
  await screen.findByText(/Enter the API key again/);
  expect(api.muse2ApiActionFn).toHaveBeenLastCalledWith({
    data: {
      action: "test",
      baseUrl: "https://other.example.org",
      version: 2,
    },
  });
  fireEvent.click(screen.getByText("Save Settings"));
  await waitFor(() => expect(api.muse2ApiActionFn).toHaveBeenCalledTimes(2));
  expect(api.muse2ApiActionFn).toHaveBeenLastCalledWith({
    data: {
      action: "settings",
      baseUrl: "https://other.example.org",
      version: 2,
      enabled: true,
    },
  });
  fireEvent.change(screen.getByLabelText("API Key"), { target: { value: "replacement-key" } });
  api.muse2ApiActionFn.mockResolvedValue({ ok: true });
  fireEvent.click(screen.getByText("Save Key"));
  await screen.findByText("Muse2API settings saved.");
  expect(api.muse2ApiActionFn).toHaveBeenLastCalledWith({
    data: {
      action: "save",
      baseUrl: "https://other.example.org",
      version: 2,
      enabled: true,
      key: "replacement-key",
    },
  });
  expect(screen.getByLabelText("API Key")).toHaveValue("");
});
