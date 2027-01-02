import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Relay } from "@/lib/agent.functions";

const state = vi.hoisted(() => ({
  configured: true,
  runRelay: null as Relay | null,
  statusRelay: null as Relay | null,
  timelineRelay: null as Relay | null,
}));

vi.mock("@/lib/agent.functions", () => ({
  agentStatusFn: vi.fn(async () => ({ configured: state.configured })),
  agentToolsFn: vi.fn(async () => ({ ok: true, status: 200, data: { tools: ["a", "b", "c"] } })),
  agentMemoryFn: vi.fn(async () => ({ ok: true, status: 200, data: { entries: {} } })),
  agentRunFn: vi.fn(
    async () =>
      state.runRelay ?? { ok: false, status: 502, data: { error: "agent_not_configured" } },
  ),
  agentRunStatusFn: vi.fn(
    async () => state.statusRelay ?? { ok: true, status: 200, data: { status: "running" } },
  ),
  agentTimelineFn: vi.fn(
    async () => state.timelineRelay ?? { ok: true, status: 200, data: { events: [] } },
  ),
  agentResumeFn: vi.fn(async () => ({ ok: true, status: 202, data: { status: "running" } })),
  agentExternalToolFn: vi.fn(async () => ({
    ok: true,
    status: 202,
    data: { tool: { ok: true, credits: 1, replayed: false } },
  })),
}));

import { AgentChat } from "@/components/editor/agent-chat";
import { agentExternalToolFn, agentResumeFn, agentRunFn } from "@/lib/agent.functions";

const ok = (data: Record<string, unknown>, status = 200): Relay => ({
  ok: true,
  status,
  data: data as Relay["data"],
});

beforeEach(() => {
  state.configured = true;
  state.runRelay = ok({ runId: "run-1" }, 202);
  state.statusRelay = ok({ status: "running", spent_credits: 0, iterations: 1 });
  state.timelineRelay = ok({
    events: [{ seq: 1, type: "plan", tool: null, status: "ok", cost: 0, detail: null }],
  });
  vi.clearAllMocks();
});

describe("Agent chat", () => {
  it("shows a disabled composer when the gateway is not configured", async () => {
    state.configured = false;
    render(<AgentChat onClose={vi.fn()} />);
    expect(await screen.findByText("not configured")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Send/ })).toBeDisabled();
  });

  it("sends the brief through the server function and shows the run", async () => {
    render(<AgentChat onClose={vi.fn()} />);
    expect(await screen.findByText("3 tools")).toBeInTheDocument();
    fireEvent.change(screen.getByRole("textbox", { name: /Describe your video/ }), {
      target: { value: "A Burmese tea shop launch video" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Send/ }));
    await waitFor(() => expect(agentRunFn).toHaveBeenCalled());
    expect(agentRunFn).toHaveBeenCalledWith({
      data: { brief: "A Burmese tea shop launch video", maxCredits: 8 },
    });
    expect(await screen.findByText("A Burmese tea shop launch video")).toBeInTheDocument();
    expect(await screen.findByText("Planning your request…")).toBeInTheDocument();
  });

  it("renders the polled timeline and asks before spending credits", async () => {
    state.statusRelay = ok({
      status: "awaiting_approval",
      spent_credits: 0,
      iterations: 1,
      result_json: null,
    });
    state.timelineRelay = ok({
      events: [
        {
          seq: 1,
          type: "step",
          tool: "generate_image",
          status: "awaiting_approval",
          cost: 5,
          detail: null,
        },
      ],
    });
    render(<AgentChat onClose={vi.fn()} />);
    expect(await screen.findByText("3 tools")).toBeInTheDocument();
    fireEvent.change(screen.getByRole("textbox", { name: /Describe your video/ }), {
      target: { value: "Make a poster" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Send/ }));
    expect(
      await screen.findByText("Approve & continue", {}, { timeout: 5000 }),
    ).toBeInTheDocument();
    expect(screen.getByText("generate_image")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Approve/ }));
    await waitFor(() =>
      expect(agentResumeFn).toHaveBeenCalledWith({
        data: { runId: "run-1", approve: true },
      }),
    );
  });

  it("runs the paid tool on the app server when the run needs external execution", async () => {
    state.statusRelay = ok({
      status: "awaiting_external",
      spent_credits: 0,
      iterations: 1,
      result_json: null,
    });
    state.timelineRelay = ok({
      events: [
        {
          seq: 1,
          type: "external_required",
          tool: "generate_image",
          status: "ok",
          cost: 5,
          detail: { cost: 5, args: { prompt: "A Burmese tea shop launch video" } },
        },
      ],
    });
    render(<AgentChat onClose={vi.fn()} />);
    expect(await screen.findByText("3 tools")).toBeInTheDocument();
    fireEvent.change(screen.getByRole("textbox", { name: /Describe your video/ }), {
      target: { value: "A Burmese tea shop launch video" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Send/ }));
    await waitFor(() => expect(agentExternalToolFn).toHaveBeenCalledTimes(1), { timeout: 5000 });
    expect(agentExternalToolFn).toHaveBeenCalledWith({
      data: { runId: "run-1", prompt: "A Burmese tea shop launch video" },
    });
    expect(await screen.findByText("Image job queued (1 credits).")).toBeInTheDocument();
  });

  it("reports gateway errors instead of leaking request details", async () => {
    state.runRelay = { ok: false, status: 502, data: { error: "gateway_unavailable" } };
    render(<AgentChat onClose={vi.fn()} />);
    expect(await screen.findByText("3 tools")).toBeInTheDocument();
    fireEvent.change(screen.getByRole("textbox", { name: /Describe your video/ }), {
      target: { value: "Hello" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Send/ }));
    expect(await screen.findByRole("alert")).toHaveTextContent("gateway_unavailable");
  });
});
