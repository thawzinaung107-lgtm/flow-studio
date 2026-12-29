import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { routeTree } from "@/routeTree.gen";
import { EMPTY_DRAFT, restoreStudioDraft, saveGuestDraft } from "@/lib/draft";

const mocks = vi.hoisted(() => ({
  privateQuery: vi.fn(async () => []),
  submit: vi.fn(),
  sendReceipt: vi.fn(async (_input: { data: FormData }) => ({ ok: true })),
  order: vi.fn(async () => ({ ok: true, orderId: "test-order" })),
  billing: vi.fn(async () => ({
    balance: 0,
    testBalance: 0,
    subscriptions: [],
    ledger: [],
    orders: [],
  })),
  onSignIn: () => {},
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: {
      getSession: async () => ({ data: { session: null } }),
      getUser: async () => ({ data: { user: null } }),
      onAuthStateChange: (fn: (event: string, session: unknown) => void) => {
        mocks.onSignIn = () =>
          fn("SIGNED_IN", { user: { id: "member", email: "guest@example.org" } });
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
  getBilling: mocks.billing,
  createOrderFn: mocks.order,
  submitProofFn: mocks.sendReceipt,
  getOrderInstructions: async () => ({
    methodLabel: "AYA Pay",
    mode: "live",
    planName: "Scene credits",
    credits: 1000,
    amountMmk: 20000,
    recipient: { name: "Test Recipient", number: "09000000001" },
  }),
  submitJobsFn: mocks.submit,
  advanceMyJobsFn: async () => ({ waiting: 0 }),
  getAccount: async () => ({ balance: 0, isAdmin: false }),
  getCatalog: async () => ({
    models: [
      { model_key: "image.medium", kind: "image", label: "Medium", provider: "topapi", credits: 1 },
      {
        model_key: "video.veo-3.1-lite",
        kind: "video",
        label: "Veo Lite",
        provider: "flow2api",
        credits: 10,
      },
      {
        model_key: "video.topapi.omni-flash-10s",
        kind: "video",
        label: "Omni Flash · 10s",
        provider: "topapi",
        credits: 30,
      },
    ],
    starterEnabled: true,
    ready: { image: true, flowVideo: false, topapiVideo: true },
    maxActiveJobs: 3,
    maxBatchSize: 4,
    payments: {
      mode: "live",
      chatPurchase: {
        enabled: true,
        telegram: "https://t.me/aitoolsandnewsbydavid",
        messenger: "https://m.me/1142186085646810",
      },
      methods: [
        { key: "kbzpay", label: "KBZPay", available: true },
        { key: "wavepay", label: "WavePay", available: true },
        { key: "ayapay", label: "AYA Pay", available: true },
      ],
    },
    plans: [
      {
        key: "scene-1000",
        kind: "pack",
        credits: 1000,
        price_mmk: 20000,
        price_mmk_confirmed: true,
        name: "Scene credits",
        id: "pack",
      },
    ],
  }),
}));

// Exercise the real routes and auth listener without loading document styles in jsdom.
beforeAll(() => {
  const options = routeTree.options;
  if (!("shellComponent" in options)) return;
  const shell = options.shellComponent;
  options.shellComponent = undefined;
  return () => {
    options.shellComponent = shell;
  };
});

function visit(path: string) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createRouter({
    routeTree,
    context: { queryClient },
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  render(<RouterProvider router={router} />);
  return router;
}

afterEach(() => {
  cleanup();
  localStorage.clear();
  sessionStorage.clear();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

it.each([
  ["/library", "Sign in to see your saved generations"],
  ["/queue", "Sign in to see your queue"],
  ["/credits", "Sign in to see your credits"],
])("renders the guest CTA at %s without fetching private records", async (path, title) => {
  const router = visit(path);
  await screen.findByRole("heading", { name: title });
  expect(router.state.location.pathname).toBe(path);
  expect(
    screen
      .getAllByRole("link", { name: "Sign in" })
      .some((link) => link.getAttribute("href") === "/auth"),
  ).toBe(true);
  if (path === "/credits") {
    expect(screen.getByRole("link", { name: "Telegram" })).toHaveAttribute(
      "href",
      "https://t.me/aitoolsandnewsbydavid",
    );
    expect(screen.getByRole("link", { name: "Messenger" })).toHaveAttribute(
      "href",
      "https://m.me/1142186085646810",
    );
    expect(screen.getByText("Veo Lite")).toBeInTheDocument();
    expect(screen.getByText("Omni Flash · 10s")).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/TopAPI|Flow2API/i);
    expect(screen.getByText("20,000 MMK")).toBeInTheDocument();
    expect(screen.queryByText("30-day subscriptions")).toBeNull();
    expect(screen.getByText(/No expiry/)).toBeInTheDocument();
  }
  expect(mocks.privateQuery).not.toHaveBeenCalled();
  expect(mocks.billing).not.toHaveBeenCalled();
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
    ...EMPTY_DRAFT,
    text: "Test clip",
    kind: "video" as const,
    outputs: 3,
    voice: "aria" as const,
    videoRatio: "9:16" as const,
    mode: "advanced" as const,
    guidance: { ...EMPTY_DRAFT.guidance, camera: "slow push-in" },
  };
  saveGuestDraft(
    { ...draft, imageIds: ["40daeb4d-9269-4e5d-9a94-bf9cc81132ab"], inputOwner: "other" },
    "video.omni",
  );
  expect(restoreStudioDraft()).toEqual({ ...draft, modelKey: "video.omni" });
});

it("defaults video examples to a ready provider and shows its actual rate", async () => {
  visit("/");
  fireEvent.click(await screen.findByRole("button", { name: /Use example prompt: Bagan/ }));
  expect(screen.getByTestId("settings-summary")).toHaveTextContent("Omni Flash · 10s");
  expect(screen.getByText("1 × 30 = 30 credits")).toBeInTheDocument();
});

it("offers three payment methods and opens the AYA Pay instructions only after ordering", async () => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  visit("/credits");
  await screen.findByRole("heading", { name: "Sign in to see your credits" });
  await act(async () => mocks.onSignIn());
  fireEvent.click(await screen.findByRole("button", { name: "Buy by transfer" }));
  expect(screen.getByRole("radio", { name: "KBZPay" })).toBeEnabled();
  expect(screen.getByRole("radio", { name: "WavePay" })).toBeEnabled();
  fireEvent.click(screen.getByRole("radio", { name: "AYA Pay" }));
  expect(screen.queryByText("Test Recipient")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  expect(await screen.findByText("Send to this AYA Pay account")).toBeInTheDocument();
  expect(mocks.order).toHaveBeenCalledWith({ data: { planId: "pack", method: "ayapay" } });
  expect(screen.getByText("Test Recipient")).toBeInTheDocument();
  expect(screen.getByTestId("order-amount")).toHaveTextContent("20,000 MMK");
  expect(screen.queryByLabelText(/transaction id/i)).toBeNull();
  const send = screen.getByRole("button", { name: "Send receipt for review" });
  expect(send).toBeDisabled();
  const header = Uint8Array.from([255, 216, 255, 224, 0, 16, 74, 70, 73, 70, 0, 1, 1, 0, 0, 1]);
  const image = new File([header], "receipt.jpg", { type: "image/jpeg" });
  // jsdom versions without Blob.arrayBuffer still need a readable slice.
  Object.defineProperty(image, "slice", {
    value: () => ({ arrayBuffer: async () => header.buffer }),
  });
  fireEvent.change(screen.getByLabelText("Receipt photo or screenshot"), {
    target: { files: [image] },
  });
  await waitFor(() => expect(send).toBeEnabled());
  // jsdom does not populate the native file list when firing a synthetic change.
  fireEvent.submit(send.closest("form")!);
  await waitFor(() => expect(mocks.sendReceipt).toHaveBeenCalledTimes(1));
  const call = mocks.sendReceipt.mock.calls[0];
  if (!call) throw new Error("Expected a receipt submission");
  const form = call[0].data;
  expect(form.get("orderId")).toBe("test-order");
  expect(form.has("reference")).toBe(false);
  expect((form.get("file") as File).name).toBe("receipt.jpg");
});

it("loads the voice tray and settings on demand without losing the current prompt", async () => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  visit("/");
  fireEvent.click(await screen.findByRole("button", { name: /Use example prompt: Golden hour/ }));
  const prompt = screen.getByRole("textbox", { name: "Prompt" });
  const text = (prompt as HTMLTextAreaElement).value;
  fireEvent.click(screen.getByRole("button", { name: "Voice" }));
  await screen.findByRole("region", { name: "Voice" });
  fireEvent.click(screen.getByRole("button", { name: "Close voice tray" }));
  fireEvent.click(screen.getByRole("button", { name: /Model and settings:/ }));
  await screen.findByRole("radiogroup", { name: "Model" });
  expect(prompt).toHaveValue(text);
  expect(mocks.submit).not.toHaveBeenCalled();
});
