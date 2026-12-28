import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { it, expect, vi, afterEach } from "vitest";
import type { ComponentType, ReactNode } from "react";
import { MODELS } from "@/lib/premium-models";
const api = vi.hoisted(() => ({
  premiumCatalogFn: vi.fn(),
  premiumLibraryFn: vi.fn(),
  listPrompts: vi.fn(),
  savePrompt: vi.fn(),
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
  listPrompts: api.listPrompts,
  savePrompt: api.savePrompt,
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
  window.localStorage.clear();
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
      grok_720p: 22,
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

const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
it("previews and undoes enhancement without sending duplicate direction", async () => {
  await mount();
  click("Direction");
  click("slow push-in");
  click("documentary realism");
  fireEvent.change(screen.getByLabelText("Avoid"), { target: { value: "text, watermark" } });
  click("Done");
  click("Enhance");
  const expected = "A forest Direction: slow push-in, documentary realism. Avoid: text, watermark.";
  expect(screen.getByLabelText("Enhanced prompt")).toHaveValue(
    expected + " Natural motion, consistent subject, coherent lighting.",
  );
  click("Apply enhancement");
  click("Undo enhance");
  expect(screen.getByLabelText("Your prompt")).toHaveValue("A forest");
  fireEvent.click(generate());
  await screen.findByRole("alertdialog");
  expect(api.premiumQuoteFn).toHaveBeenCalledWith({
    data: expect.objectContaining({ prompt: expected }),
  });
  click("Confirm 20 credits");
  await waitFor(() =>
    expect(api.premiumSubmitFn).toHaveBeenCalledWith({
      data: expect.objectContaining({ prompt: expected }),
    }),
  );
});
it("rejects a final prompt over the limit and removes motion guidance on switching to image", async () => {
  await mount();
  fireEvent.change(screen.getByLabelText("Your prompt"), { target: { value: "a".repeat(4000) } });
  click("Direction");
  click("slow motion");
  click("Done");
  expect(generate()).toBeDisabled();
  expect(screen.getByText(/Shorten your prompt/)).toBeInTheDocument();
  fireEvent.mouseDown(screen.getByRole("tab", { name: "Image" }), { button: 0 });
  expect(generate()).toBeEnabled();
  click("Direction");
  expect(screen.queryByText("Camera movement")).toBeNull();
  expect(screen.queryByText("Motion")).toBeNull();
});
it("restores an account-scoped preset without saving the draft or references", async () => {
  await mount();
  click("Direction");
  click("35mm lens");
  click("Done");
  fireEvent.change(screen.getByLabelText("Duration"), { target: { value: "12" } });
  click("Presets");
  fireEvent.change(screen.getByLabelText("Preset name"), { target: { value: "Cinema" } });
  click("Save");
  const value = localStorage.getItem("flow-studio.premium.settings.v1.demo");
  expect(value).toContain("35mm lens");
  expect(value).not.toContain("A forest");
  click("Close");
  click(/Kling 3.0 Video/);
  click("Presets");
  click("Apply");
  expect(screen.getByLabelText("Duration")).toHaveValue("12");
  expect(screen.getByLabelText("Your prompt")).toHaveValue("A forest");
  expect(screen.getByText(/A forest Direction: 35mm lens/)).toBeInTheDocument();
});
it("saves and reuses the final prompt through the Studio collection", async () => {
  api.listPrompts.mockResolvedValue([
    { id: "a", title: "Blue hour", prompt: "A night sky", kind: "video" },
  ]);
  api.savePrompt.mockResolvedValue({ ok: true });
  await mount();
  click("Direction");
  click("fog");
  click("Done");
  click("Prompts");
  fireEvent.change(screen.getByLabelText("Prompt title"), { target: { value: "Morning" } });
  click("Save prompt");
  await screen.findByText("Prompt saved.");
  expect(api.savePrompt).toHaveBeenCalledWith({
    data: { title: "Morning", kind: "video", prompt: "A forest Direction: fog." },
  });
  click(/Blue hour/);
  expect(screen.getByLabelText("Your prompt")).toHaveValue("A night sky");
  expect(screen.queryByText("Final prompt")).toBeNull();
});
function libraryMocks() {
  api.premiumLibraryFn.mockResolvedValue({
    more: false,
    items: ["A", "B"].map((id) => ({
      id,
      label: "Image",
      prompt: id,
      url: "https://example.invalid/thumbs/" + id,
      bytes: 1024,
    })),
  });
  api.premiumAnimateFn.mockImplementation(async ({ data }) => ({
    id: "copy-" + data.jobId,
    url: "https://example.invalid/private/" + data.jobId,
  }));
  api.premiumQuoteFn.mockResolvedValue({ ok: true, total: 22, code: "quoted" });
}
async function chooseImage(slot: string, id: string) {
  click("Choose " + slot + " frame from Library");
  fireEvent.click(await screen.findByRole("button", { name: "Select Image — " + id }));
  click(/Add selected/);
  await waitFor(() =>
    expect(
      screen.queryByRole("button", { name: "Choose " + slot + " frame from Library" }),
    ).toBeNull(),
  );
  await waitFor(() =>
    expect(screen.getByRole("button", { name: /Settings · Grok Imagine 1.5/ })).toBeEnabled(),
  );
}
it("allows end-first library selection and swaps both private frame IDs", async () => {
  await mount();
  libraryMocks();
  click(/Grok Imagine 1.5.*Best value/);
  fireEvent.change(screen.getByLabelText("Creation mode"), { target: { value: "startend" } });
  await chooseImage("end", "B");
  expect(generate()).toBeDisabled();
  await chooseImage("start", "A");
  click("Swap frames");
  fireEvent.click(generate());
  await screen.findByRole("alertdialog");
  expect(api.premiumQuoteFn).toHaveBeenCalledWith({
    data: expect.objectContaining({ mode: "startend", images: ["copy-B", "copy-A"] }),
  });
  expect(JSON.stringify(api.premiumQuoteFn.mock.calls)).not.toContain("https:");
});
it("selects references in click order and allows touch reordering", async () => {
  await mount();
  libraryMocks();
  click(/Grok Imagine 1.5.*Best value/);
  fireEvent.change(screen.getByLabelText("Creation mode"), { target: { value: "r2v" } });
  click("Choose from Library");
  fireEvent.click(await screen.findByRole("button", { name: "Select Image — B" }));
  click("Select Image — A");
  expect(api.premiumAnimateFn).not.toHaveBeenCalled();
  click(/Add selected/);
  await screen.findByText("2/5 images");
  await waitFor(() => expect(generate()).toBeEnabled());
  click("Move image 2 earlier");
  fireEvent.click(generate());
  await screen.findByRole("alertdialog");
  expect(api.premiumQuoteFn).toHaveBeenCalledWith({
    data: expect.objectContaining({ images: ["copy-A", "copy-B"] }),
  });
});
it("opens a compact settings sheet on mobile and keeps Seedance text-only", async () => {
  vi.stubGlobal("innerWidth", 390);
  await mount();
  expect(screen.queryByLabelText("Duration")).toBeNull();
  click(/Settings · Seedance/);
  expect(screen.getByRole("dialog", { name: "Generation settings" })).toBeInTheDocument();
  expect(screen.getByLabelText("Creation mode")).toHaveValue("t2v");
  expect(screen.getByLabelText("Creation mode")).toBeDisabled();
  fireEvent.change(screen.getByLabelText("Duration"), { target: { value: "6" } });
  click(/Done · 24 credits/);
  expect(screen.queryByLabelText("Duration")).toBeNull();
  expect(screen.getByText(/Text to video · 6s/)).toBeInTheDocument();
});
