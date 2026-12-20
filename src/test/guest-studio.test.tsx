import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { routeTree } from "@/routeTree.gen";
import { EMPTY_DRAFT, restoreStudioDraft, saveGuestDraft } from "@/lib/draft";

const mocks = vi.hoisted(() => ({
  privateQuery: vi.fn(async () => []),
  submit: vi.fn(),
  onSignIn: () => {},
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: {
      getSession: async () => ({ data: { session: null } }),
      getUser: async () => ({ data: { user: null } }),
      onAuthStateChange: (fn: (event: string, session: unknown) => void) => {
        mocks.onSignIn = () => fn("SIGNED_IN", { user: { id: "member", email: "guest@example.org" } });
        return { data: { subscription: { unsubscribe: vi.fn() } } };
      },
      signInWithPassword: async () => {
        mocks.onSignIn();
        return { error: null };
      },
    },
  },
}));
vi.mock("@tanstack/react-start", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  useServerFn: (fn: unknown) => fn,
}));
vi.mock("@/lib/studio.functions", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  listLibrary: mocks.privateQuery,
  listJobs: mocks.privateQuery,
  getBilling: mocks.privateQuery,
  submitJobsFn: mocks.submit,
  advanceMyJobsFn: async () => ({ waiting: 0 }),
  getAccount: async () => ({ balance: 0, isAdmin: false }),
  getCatalog: async () => ({
    models: [
      { model_key: "image.medium", kind: "image", label: "Medium", provider: "topapi", credits: 1 },
      { model_key: "video.veo-3.1-lite", kind: "video", label: "Veo Lite", provider: "flow2api", credits: 10 },
      { model_key: "video.topapi.omni-flash-10s", kind: "video", label: "Omni Flash", provider: "topapi", credits: 30 },
    ],
    starterEnabled: true, ready: { image: true, flowVideo: false, topapiVideo: true }, maxActiveJobs: 3, maxBatchSize: 4,
    payments: { mode: "test", methods: [] }, plans: [{ key: "scene-1000", kind: "pack", credits: 1000, price_mmk: 20000, price_mmk_confirmed: true, name: "Scene credits", id: "pack" }],
  }),
}));

// Exercise the real routes and auth listener without loading document styles in jsdom.
beforeAll(() => {
  const shell = routeTree.options.shellComponent;
  routeTree.options.shellComponent = undefined;
  return () => { routeTree.options.shellComponent = shell; };
});

function visit(path: string) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createRouter({
    routeTree, context: { queryClient }, history: createMemoryHistory({ initialEntries: [path] }),
  });
  render(<RouterProvider router={router} />);
  return router;
}

afterEach(() => {
  cleanup();
  localStorage.clear();
  sessionStorage.clear();
  vi.clearAllMocks();
});

it.each([
  ["/library", "Sign in to see your saved generations"],
  ["/queue", "Sign in to see your queue"],
  ["/credits", "Sign in to see your credits"],
])("renders the guest CTA at %s without fetching private records", async (path, title) => {
  const router = visit(path);
  await screen.findByRole("heading", { name: title });
  expect(router.state.location.pathname).toBe(path);
  expect(screen.getAllByRole("link", { name: "Sign in" }).some((link) => link.getAttribute("href") === "/auth")).toBe(true);
  if (path === "/credits") {
    expect(screen.getByText("20,000 MMK")).toBeInTheDocument();
    expect(screen.queryByText("30-day subscriptions")).toBeNull();
    expect(screen.getByText(/No expiry/)).toBeInTheDocument();
  }
  expect(mocks.privateQuery).not.toHaveBeenCalled();
});

it("returns from sign-in with the edited example and settings, without submitting", async () => {
  const router = visit("/");
  fireEvent.click(await screen.findByRole("button", { name: /Use example prompt: Golden hour/ }));
  expect(screen.getByText(/Sign in to get 2 free videos/)).toBeInTheDocument();
  const prompt = screen.getByRole("textbox", { name: "Prompt" });
  expect((prompt as HTMLTextAreaElement).value).toContain("fisherman");
  const edited = "အင်းလေးကန်မှာ နေဝင်ချိန်";
  fireEvent.change(prompt, { target: { value: edited } });
  fireEvent.click(screen.getByRole("radio", { name: "Advanced" }));
  fireEvent.click(screen.getByRole("link", { name: "Sign in to generate" }));
  await screen.findByRole("heading", { name: "Welcome back" });
  localStorage.clear(); // A lost shared draft must not erase the sign-in tab’s copy.
  fireEvent.change(screen.getByLabelText("Email"), { target: { value: "guest@example.org" } });
  fireEvent.change(screen.getByLabelText("Password"), { target: { value: "test-only-password" } });
  fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
  await waitFor(() => expect(screen.getByRole("textbox", { name: "Prompt" })).toHaveValue(edited));
  expect(router.state.location.pathname).toBe("/");
  expect(screen.getByRole("radio", { name: "Advanced" })).toHaveAttribute("aria-checked", "true");
  expect(screen.getByTestId("settings-summary")).toHaveTextContent("Medium · 9:16");
  const generate = screen.getByRole("button", { name: "Generate" });
  await waitFor(() => expect(generate).toBeEnabled());
  fireEvent.click(generate);
  expect(await screen.findByRole("button", { name: "Generate for free" })).toBeEnabled();
  expect(mocks.submit).not.toHaveBeenCalled();
});

it("restores video settings but never transfers account-specific image IDs", () => {
  const draft = {
    ...EMPTY_DRAFT, text: "Test clip", kind: "video" as const, outputs: 3,
    voice: "aria" as const, videoRatio: "9:16" as const, mode: "advanced" as const,
    guidance: { ...EMPTY_DRAFT.guidance, camera: "slow push-in" },
  };
  saveGuestDraft({ ...draft, imageIds: ["40daeb4d-9269-4e5d-9a94-bf9cc81132ab"], inputOwner: "other" }, "video.omni");
  expect(restoreStudioDraft()).toEqual({ ...draft, modelKey: "video.omni" });
});

it("defaults video examples to a ready provider and shows its actual rate", async () => {
  visit("/");
  fireEvent.click(await screen.findByRole("button", { name: /Use example prompt: Bagan/ }));
  expect(screen.getByTestId("settings-summary")).toHaveTextContent("Omni Flash");
  expect(screen.getByText("1 × 30 = 30 credits")).toBeInTheDocument();
});
