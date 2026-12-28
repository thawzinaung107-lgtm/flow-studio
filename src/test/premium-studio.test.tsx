import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { it, expect, vi, afterEach } from "vitest";
import type { ComponentType, ReactNode } from "react";
import { MODELS } from "@/lib/premium-models";
const api = vi.hoisted(() => ({
  premiumCatalogFn: vi.fn(),
  premiumSubmitFn: vi.fn(),
  premiumQuoteFn: vi.fn(),
  premiumMotionFn: vi.fn(),
  premiumAnimateFn: vi.fn(),
}));
const search = vi.hoisted(() => vi.fn());
vi.mock("@/lib/premium.functions", () => api);
const uploadVideoInputFn = vi.hoisted(() => vi.fn());
vi.mock("@/lib/studio.functions", () => ({
  uploadVideoInputFn,
  removeVideoInputFn: vi.fn(),
}));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: { id: "demo" } }) }));
vi.mock("@/lib/queries", () => ({
  accountQuery: { queryKey: ["account"], queryFn: async () => ({ balance: 150 }) },
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (f: unknown) => f }));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: unknown) => ({ options, useSearch: search }),
  Link: ({ children }: { children: ReactNode }) => <span>{children}</span>,
}));
vi.mock("@/components/states", () => ({ RouteError: () => null }));
import { Route } from "@/routes/_authenticated/premium";
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});
async function mount(animate?: string) {
  search.mockReturnValue({ animate });
  api.premiumCatalogFn.mockResolvedValue({
    ready: true,
    available: MODELS.map((m) => m.key),
    prices: {
      p720: 4,
      kling: 100,
      mini: 110,
      lite_base: 2,
      lite_720p: 1,
      gpt: 5,
      flux: 4,
      grokimg_1k_t2i: 5,
    },
  });
  api.premiumSubmitFn.mockResolvedValue({ ok: true, code: "queued" });
  api.premiumQuoteFn.mockResolvedValue({ ok: true, total: 20, code: "quoted" });
  const Page = Route.options.component as ComponentType;
  render(
    <QueryClientProvider client={new QueryClient()}>
      <Page />
    </QueryClientProvider>,
  );
  await screen.findByText("150");
  fireEvent.change(screen.getByLabelText("Your prompt"), { target: { value: "A forest" } });
}
const generate = () => screen.getByRole("button", { name: /Generate (image|video)/ });
it("quotes before confirmation and reuses the batch key for an uncertain retry", async () => {
  await mount();
  api.premiumSubmitFn.mockRejectedValueOnce(new Error("network"));
  fireEvent.click(generate());
  const confirm = await screen.findByRole("button", { name: "Confirm 20 credits" });
  expect(api.premiumQuoteFn).toHaveBeenCalledWith({
    data: expect.objectContaining({
      model: "seedance",
      duration: 5,
      resolution: "720p",
      images: [],
    }),
  });
  expect(api.premiumSubmitFn).not.toHaveBeenCalled();
  fireEvent.click(confirm);
  await screen.findByText(/Submission unconfirmed/);
  fireEvent.click(generate());
  fireEvent.click(await screen.findByRole("button", { name: "Confirm 20 credits" }));
  await screen.findByText("Premium video queued.");
  expect(api.premiumSubmitFn.mock.calls[0]?.[0].data.batchKey).toBeTruthy();
  expect(api.premiumSubmitFn.mock.calls[1]).toEqual(api.premiumSubmitFn.mock.calls[0]);
});
it("does not confirm stale prices", async () => {
  await mount();
  api.premiumQuoteFn.mockResolvedValue({ ok: true, total: 21, code: "quoted" });
  fireEvent.click(generate());
  await screen.findByText(/price changed/i);
  expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  expect(api.premiumSubmitFn).not.toHaveBeenCalled();
});
it("isolates video and image settings and gates missing references", async () => {
  await mount();
  fireEvent.click(screen.getByRole("button", { name: /Kling 3.0 Video/ }));
  expect(screen.getByLabelText("Resolution")).toHaveValue("1080p");
  expect(screen.getByLabelText("Duration")).toHaveValue("8");
  expect(generate()).toBeDisabled();
  fireEvent.mouseDown(screen.getByRole("tab", { name: "Image" }), { button: 0 });
  fireEvent.click(screen.getByRole("button", { name: /GPT Image 2/ }));
  expect(screen.queryByLabelText("Duration")).not.toBeInTheDocument();
  expect(generate()).toBeEnabled();
  expect(screen.getByLabelText("Creation mode").querySelectorAll("option")).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: /FLUX.2 Klein/ }));
  fireEvent.change(screen.getByLabelText("Creation mode"), { target: { value: "i2i" } });
  expect(generate()).toBeDisabled();
  expect(screen.getByText("0/4 images")).toBeInTheDocument();
});
it("prefills Lite image-to-video from an owned Library image and quotes only its private id", async () => {
  const jobId = "11111111-1111-4111-8111-111111111111";
  api.premiumAnimateFn.mockResolvedValue({
    id: "private-id",
    url: "https://example.invalid/preview",
  });
  await mount(jobId);
  expect(api.premiumAnimateFn).toHaveBeenCalledWith({ data: { jobId } });
  await screen.findByAltText("Library image");
  expect(screen.getByLabelText("Creation mode")).toHaveValue("i2v");
  api.premiumQuoteFn.mockResolvedValue({ ok: true, total: 7, code: "quoted" });
  fireEvent.click(generate());
  await waitFor(() =>
    expect(api.premiumQuoteFn).toHaveBeenCalledWith({
      data: expect.objectContaining({ model: "lite", images: ["private-id"], mode: "i2v" }),
    }),
  );
  expect(JSON.stringify(api.premiumQuoteFn.mock.calls)).not.toContain("https:");
});
it("requires a private image and MP4 for motion transfer and quotes their ids", async () => {
  vi.stubGlobal(
    "URL",
    class extends URL {
      static override createObjectURL() {
        return "blob:preview";
      }
      static override revokeObjectURL() {}
    },
  );
  await mount();
  uploadVideoInputFn.mockResolvedValue({ ok: true, id: "image-id" });
  api.premiumMotionFn.mockResolvedValue({ id: "motion-id" });
  api.premiumQuoteFn.mockResolvedValue({ ok: true, total: 110, code: "quoted" });
  fireEvent.click(screen.getByRole("button", { name: /Seedance 2.0 Mini/ }));
  fireEvent.change(screen.getByLabelText("Creation mode"), { target: { value: "motion" } });
  fireEvent.change(screen.getByLabelText("Upload reference images"), {
    target: { files: [new File(["sample"], "ref.jpg", { type: "image/jpeg" })] },
  });
  await screen.findByAltText("ref.jpg");
  await waitFor(() => expect(screen.getByLabelText("Upload motion video")).toBeEnabled());
  expect(generate()).toBeDisabled();
  fireEvent.change(screen.getByLabelText("Upload motion video"), {
    target: { files: [new File(["sample"], "clip.mp4", { type: "video/mp4" })] },
  });
  await screen.findByText("clip.mp4");
  await waitFor(() => expect(generate()).toBeEnabled());
  fireEvent.click(generate());
  await screen.findByRole("button", { name: "Confirm 110 credits" });
  expect(api.premiumQuoteFn).toHaveBeenCalledWith({
    data: expect.objectContaining({
      model: "mini",
      mode: "motion",
      images: ["image-id"],
      motionId: "motion-id",
    }),
  });
});
