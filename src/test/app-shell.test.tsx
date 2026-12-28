import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AnchorHTMLAttributes, ReactNode } from "react";
import { AppShell } from "@/components/app-shell";

const mocks = vi.hoisted(() => ({
  user: { id: "user", email: "test@example.com" } as { id: string; email: string } | null,
}));

vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: mocks.user, ready: true }) }));
vi.mock("@/components/job-progress", () => ({ JobProgress: () => null }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { auth: { signOut: vi.fn() } } }));
vi.mock("@/lib/queries", () => ({
  accountQuery: { queryKey: ["account"], queryFn: async () => ({ balance: 0, isAdmin: false }) },
  jobsQuery: { queryKey: ["jobs"], queryFn: async () => [] },
}));
vi.mock("@tanstack/react-router", () => ({
  Link: ({
    to,
    activeOptions: _activeOptions,
    children,
    ...props
  }: AnchorHTMLAttributes<HTMLAnchorElement> & {
    to: string;
    activeOptions?: unknown;
    children: ReactNode;
  }) => (
    <a href={to} {...props}>
      {children}
    </a>
  ),
  useLocation: ({ select }: { select: (location: { pathname: string }) => boolean }) =>
    select({ pathname: "/" }),
  useNavigate: () => vi.fn(),
}));

function renderShell(statuses: string[] = []) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  client.setQueryData(
    ["jobs"],
    statuses.map((status) => ({ status })),
  );
  const view = render(
    <QueryClientProvider client={client}>
      <AppShell>Content</AppShell>
    </QueryClientProvider>,
  );
  return { client, ...view };
}

afterEach(() => {
  cleanup();
  mocks.user = { id: "user", email: "test@example.com" };
});

describe("AppShell navigation", () => {
  it("keeps six desktop links and five mobile links", () => {
    renderShell();
    const [desktop, mobile] = screen.getAllByRole("navigation", { name: "Main" }) as [
      HTMLElement,
      HTMLElement,
    ];
    expect(
      within(desktop)
        .getAllByRole("link")
        .map((link) => link.textContent),
    ).toEqual(["Studio", "Editor", "Library", "Queue", "Prompts", "Credits"]);
    expect(
      within(mobile)
        .getAllByRole("link")
        .map((link) => link.textContent),
    ).toEqual(["Studio", "Editor", "Library", "Queue", "Credits"]);
    expect(within(mobile).getByRole("link", { name: "Queue" })).toHaveAttribute("href", "/queue");
    expect(mobile.querySelector("ul")).toHaveClass("grid-cols-5");
  });

  it("keeps the generation switch labels and destinations with decorative icons", () => {
    renderShell();
    const modes = within(screen.getByRole("navigation", { name: "Generation mode" }));
    for (const [name, href] of [
      ["Studio", "/"],
      ["Premium", "/premium"],
    ] as const) {
      const link = modes.getByRole("link", { name });
      expect(link).toHaveAttribute("href", href);
      expect(link.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
    }
  });

  it("offers Prompts in the signed-in account menu", async () => {
    renderShell();
    const button = await screen.findByRole("button", { name: "Account menu" });
    fireEvent.keyDown(button, { key: "Enter" });
    expect(await screen.findByRole("menuitem", { name: "Prompts" })).toHaveAttribute(
      "href",
      "/prompts",
    );
  });

  it("updates both badges from active jobs and hides them for guests or no active jobs", async () => {
    const { client, rerender } = renderShell([
      "queued",
      "dispatching",
      "running",
      "succeeded",
      "failed",
    ]);
    expect(screen.getAllByRole("link", { name: "Queue, 3 active" })).toHaveLength(2);
    expect(screen.getAllByText("3")).toHaveLength(2);
    act(() =>
      client.setQueryData(
        ["jobs"],
        Array.from({ length: 10 }, () => ({ status: "running" })),
      ),
    );
    expect(await screen.findAllByRole("link", { name: "Queue, 10 active" })).toHaveLength(2);
    expect(screen.getAllByText("9+")).toHaveLength(2);
    act(() => client.setQueryData(["jobs"], [{ status: "succeeded" }]));
    expect(await screen.findAllByRole("link", { name: "Queue" })).toHaveLength(2);
    expect(screen.queryByText("9+")).not.toBeInTheDocument();
    act(() => client.setQueryData(["jobs"], [{ status: "queued" }]));
    mocks.user = null;
    rerender(
      <QueryClientProvider client={client}>
        <AppShell>Content</AppShell>
      </QueryClientProvider>,
    );
    expect(screen.getAllByRole("link", { name: "Queue" })).toHaveLength(2);
    expect(screen.queryByText("1")).not.toBeInTheDocument();
  });
});
