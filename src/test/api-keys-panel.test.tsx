import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { heldKeyStatus } from "@/lib/server/provider-keys.server";
const state = vi.hoisted(() => ({ env: false, calls: 0 }));
vi.mock("@tanstack/react-start", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  useServerFn: (fn: unknown) => fn,
}));
vi.mock("@/lib/queries", () => ({
  apiKeysQuery: {
    queryKey: ["admin", "api-keys"],
    queryFn: async () => ({
      topapi: {
        source: state.env ? "env" : "missing",
        dashboardStored: false,
        envPresent: state.env,
        canStore: false,
        changedAt: null,
        inFlight: 0,
      },
    }),
  },
}));
vi.mock("@/lib/admin.functions", () => ({
  saveTopApiKeyFn: async () => {
    state.calls++;
  },
  testTopApiKeyFn: async () => {
    state.calls++;
  },
  removeTopApiKeyFn: async () => {
    state.calls++;
  },
}));
import { ApiKeysPanel } from "@/components/api-keys-panel";
afterEach(cleanup);
describe("API Keys: hold for Vault", () => {
  it.each([false, true])(
    "shows the environment state but disables all management (environment set: %s)",
    async (env) => {
      state.env = env;
      state.calls = 0;
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const view = render(
        <QueryClientProvider client={client}>
          <ApiKeysPanel />
        </QueryClientProvider>,
      );
      expect(
        await screen.findByText("Vault unavailable — dashboard keys on hold"),
      ).toBeInTheDocument();
      expect(
        screen.getByText(env ? "Server environment key in use" : "No key set"),
      ).toBeInTheDocument();
      expect(
        screen.getByText(/both TopAPI images and TopAPI · Omni Flash video/),
      ).toBeInTheDocument();
      const input = screen.getByLabelText("TopAPI key") as HTMLInputElement;
      expect(input).toBeDisabled();
      expect(input.type).toBe("password");
      expect(input.value).toBe("");
      for (const name of ["Test & save", "Test saved connection", "Remove dashboard key"]) {
        const button = screen.getByRole("button", { name });
        expect(button).toBeDisabled();
        fireEvent.click(button);
      }
      // Even a synthetic submit event cannot trigger a key mutation while storage is on hold.
      fireEvent.submit(view.container.querySelector("form")!);
      expect(state.calls).toBe(0);
      expect(
        client
          .getMutationCache()
          .getAll()
          .every((m) => m.state.variables === undefined),
      ).toBe(true);
      expect(heldKeyStatus(env).canStore).toBe(false);
    },
  );
});
