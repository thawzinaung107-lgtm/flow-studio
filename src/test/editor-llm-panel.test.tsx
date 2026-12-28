import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { EditorLlmPanel } from "@/components/editor-llm-panel";

const api = vi.hoisted(() => ({ editorLlmMetadataFn: vi.fn(), editorLlmActionFn: vi.fn() }));
vi.mock("@/lib/vault.functions", () => api);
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
  model: "",
  updatedAt: null,
};
const saved = {
  ...empty,
  configured: true,
  enabled: true,
  model: "demo",
  version: 2,
  updatedAt: "2026-12-28T00:00:00Z",
};
function mount() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <EditorLlmPanel />
    </QueryClientProvider>,
  );
}

it("tests and saves a new key, clears the password, then updates settings and confirms removal", async () => {
  api.editorLlmMetadataFn
    .mockResolvedValueOnce(empty)
    .mockResolvedValueOnce(saved)
    .mockResolvedValueOnce({ ...saved, enabled: false, version: 3 })
    .mockResolvedValue({ ...empty, version: 4 });
  api.editorLlmActionFn.mockResolvedValue({ ok: true });
  mount();
  await screen.findByText("Not configured");
  const password = screen.getByLabelText("API Key");
  expect(password).toHaveAttribute("type", "password");
  expect(password).toHaveValue("");
  expect(screen.getByText("Save Key")).toBeDisabled();
  expect(screen.getByText("Remove Key")).toBeDisabled();
  const key = "synthetic-test-key";
  fireEvent.change(password, { target: { value: key } });
  fireEvent.change(screen.getByLabelText("Model ID"), { target: { value: "demo" } });
  fireEvent.click(screen.getByRole("switch"));
  fireEvent.click(screen.getByText("Test"));
  await screen.findByText("Connection successful.");
  expect(api.editorLlmActionFn).toHaveBeenLastCalledWith({
    data: { action: "test", baseUrl, version: 1, key },
  });
  fireEvent.click(screen.getByText("Save Key"));
  await screen.findByText("Configured");
  expect(api.editorLlmActionFn).toHaveBeenLastCalledWith({
    data: { action: "save", baseUrl, version: 1, key, enabled: true, model: "demo" },
  });
  expect(screen.getByLabelText("API Key")).toHaveValue("");
  expect(screen.getByText("Enabled")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("switch"));
  fireEvent.click(screen.getByText("Save Settings"));
  await screen.findByText("Disabled");
  expect(api.editorLlmActionFn).toHaveBeenLastCalledWith({
    data: { action: "settings", baseUrl, version: 2, enabled: false, model: "demo" },
  });
  fireEvent.click(screen.getByText("Remove Key"));
  fireEvent.click(await screen.findByText("Confirm removal"));
  await screen.findByText("Not configured");
  expect(api.editorLlmActionFn).toHaveBeenLastCalledWith({
    data: { action: "remove", version: 3 },
  });
});

it("refreshes on stale and never renders a server secret or diagnostic", async () => {
  api.editorLlmMetadataFn
    .mockResolvedValueOnce({ ...saved, secret: "do-not-show" })
    .mockResolvedValue({ ...saved, version: 4, model: "new" });
  api.editorLlmActionFn
    .mockResolvedValueOnce({ ok: false, code: "stale" })
    .mockRejectedValueOnce(new Error("do-not-show"));
  mount();
  expect(await screen.findByLabelText("API Key")).toHaveValue("");
  fireEvent.click(screen.getByText("Save Settings"));
  await screen.findByText(/Settings changed elsewhere/);
  expect(screen.getByLabelText("Model ID")).toHaveValue("new");
  fireEvent.click(screen.getByText("Test"));
  await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Request failed"));
  expect(api.editorLlmActionFn).toHaveBeenLastCalledWith({
    data: { action: "test", baseUrl, version: 4 },
  });
  expect(document.body.innerHTML).not.toContain("do-not-show");
});
