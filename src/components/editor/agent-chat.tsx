import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Bot, Send, Sparkles, X } from "lucide-react";
import {
  agentExternalToolFn,
  agentMemoryFn,
  agentResumeFn,
  agentRunFn,
  agentRunStatusFn,
  agentStatusFn,
  agentTimelineFn,
  agentToolsFn,
  type JsonValue,
  type Relay,
} from "@/lib/agent.functions";

type Dict = Record<string, JsonValue>;
interface ChatMessage {
  id: string;
  role: "user" | "agent";
  text: string;
}
interface TimelineEvent {
  seq: number;
  type: string;
  tool: string | null;
  status: string;
  cost: number;
  detail: JsonValue;
}
interface RunStatus {
  status: string;
  spent: number;
  iterations: number;
  result: string | null;
}

const TERMINAL = new Set(["completed", "failed", "cancelled"]);
const POLL_MS = 1500;

function dict(value: JsonValue | undefined): Dict {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Dict) : {};
}
function text(value: JsonValue | undefined): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return value === null || value === undefined ? "" : JSON.stringify(value);
}
function errorOf(relay: Relay): string {
  return relay.ok ? "" : text(dict(relay.data ?? {})["error"]) || `Gateway error ${relay.status}`;
}
function parseEvents(relay: Relay): TimelineEvent[] {
  if (!relay.ok) return [];
  const raw = dict(relay.data ?? {})["events"];
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item) => {
    const row = dict(item);
    if (typeof row["seq"] !== "number" || typeof row["type"] !== "string") return [];
    return [
      {
        seq: row["seq"],
        type: row["type"],
        tool: typeof row["tool"] === "string" ? row["tool"] : null,
        status: typeof row["status"] === "string" ? row["status"] : "ok",
        cost: typeof row["cost"] === "number" ? row["cost"] : 0,
        detail: row["detail"] ?? null,
      },
    ];
  });
}
function parseStatus(relay: Relay): RunStatus | null {
  if (!relay.ok) return null;
  const row = dict(relay.data ?? {});
  if (typeof row["status"] !== "string") return null;
  const result = typeof row["result_json"] === "string" ? row["result_json"] : null;
  return {
    status: row["status"],
    spent: typeof row["spent_credits"] === "number" ? row["spent_credits"] : 0,
    iterations: typeof row["iterations"] === "number" ? row["iterations"] : 0,
    result,
  };
}

export function AgentChat({ onClose }: { onClose: () => void }) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [events, setEvents] = useState<TimelineEvent[]>([]);
  const [brief, setBrief] = useState("");
  const [runId, setRunId] = useState("");
  const [status, setStatus] = useState<RunStatus | null>(null);
  const [error, setError] = useState("");
  const [memory, setMemory] = useState<Dict>({});
  const [toolCount, setToolCount] = useState(0);
  const cursor = useRef(0);
  const scroll = useRef<HTMLDivElement | null>(null);
  const externalRun = useRef("");
  const lastBrief = useRef("");

  const configured = useStatus();
  useEffect(() => {
    if (!configured) return;
    void agentMemoryFn().then((relay) => setMemory(dict(dict(relay.data ?? {})["entries"])));
    void agentToolsFn().then((relay) => {
      const tools = dict(relay.data ?? {})["tools"];
      setToolCount(Array.isArray(tools) ? tools.length : 0);
    });
  }, [configured]);

  const say = useCallback((role: ChatMessage["role"], body: string) => {
    setMessages((prev) => [...prev, { id: `${Date.now()}-${prev.length}`, role, text: body }]);
  }, []);

  const poll = useCallback(async () => {
    if (!runId) return;
    try {
      const [statusRelay, timelineRelay] = await Promise.all([
        agentRunStatusFn({ data: { runId } }),
        agentTimelineFn({ data: { runId, after: cursor.current } }),
      ]);
      const nextStatus = parseStatus(statusRelay);
      if (nextStatus) setStatus(nextStatus);
      const incoming = parseEvents(timelineRelay);
      if (incoming.length) {
        cursor.current = incoming[incoming.length - 1]!["seq"];
        setEvents((prev) => [...prev, ...incoming]);
      }
      if (nextStatus && TERMINAL.has(nextStatus["status"])) {
        say("agent", nextStatus.result ?? `Run ${nextStatus.status}.`);
        void agentMemoryFn().then((relay) => setMemory(dict(dict(relay.data ?? {})["entries"])));
      }
    } catch {
      setError("Could not reach the agent. Try again.");
    }
  }, [runId, say]);

  useEffect(() => {
    if (!runId || (status && TERMINAL.has(status.status))) return;
    const timer = setInterval(() => void poll(), POLL_MS);
    return () => clearInterval(timer);
  }, [runId, status, poll]);
  // A paid tool runs on the app server; report its result once, then keep polling the timeline.
  useEffect(() => {
    if (status?.status !== "awaiting_external" || !runId || externalRun.current === runId) return;
    externalRun.current = runId;
    const detail = dict(
      [...events].reverse().find((event) => event.type === "external_required")?.detail,
    );
    const args = dict(detail["args"]);
    const prompt = text(args["prompt"]) || lastBrief.current;
    if (!prompt) {
      setError("The agent did not supply a prompt for the paid tool.");
      return;
    }
    say("agent", "Running the image tool with real credits…");
    void agentExternalToolFn({ data: { runId, prompt } })
      .then((relay) => {
        const tool = dict(relay.data ?? {})["tool"];
        const row = dict(tool);
        if (relay.ok) {
          say("agent", `Image job queued (${text(row["credits"])} credits).`);
        } else {
          setError(errorOf(relay));
        }
        void poll();
      })
      .catch(() => setError("Could not run the image tool."));
  }, [status, runId, events, say, poll]);

  useEffect(() => {
    const node = scroll.current;
    if (node && typeof node.scrollTo === "function") {
      node.scrollTo({ top: node.scrollHeight });
    }
  }, [messages, events]);

  const start = async () => {
    const value = brief.trim();
    if (!value || (status && !TERMINAL.has(status.status) && status.status !== "awaiting_approval"))
      return;
    setError("");
    setEvents([]);
    setStatus(null);
    cursor.current = 0;
    externalRun.current = "";
    lastBrief.current = value;
    say("user", value);
    setBrief("");
    try {
      const relay = await agentRunFn({ data: { brief: value, maxCredits: 8 } });
      if (!relay.ok) {
        setError(errorOf(relay));
        return;
      }
      const id = text(dict(relay.data ?? {})["runId"]);
      if (!id) {
        setError("The agent did not return a run id.");
        return;
      }
      setRunId(id);
      say("agent", "Planning your request…");
    } catch {
      setError("Could not start the agent run.");
    }
  };

  const resume = async (approve: boolean) => {
    if (!runId) return;
    setError("");
    try {
      const relay = await agentResumeFn({ data: { runId, approve } });
      if (!relay.ok) {
        setError(errorOf(relay));
        return;
      }
      say("agent", approve ? "Approved. Continuing…" : "Run cancelled.");
      if (approve) setStatus((prev) => (prev ? { ...prev, status: "running" } : prev));
      else await poll();
    } catch {
      setError("Could not update the approval.");
    }
  };

  const awaiting = status?.status === "awaiting_approval";
  const busy = !!status && !TERMINAL.has(status.status) && !awaiting;

  return (
    <aside
      aria-label="Agent chat"
      className="fixed inset-y-0 right-0 z-40 flex w-full max-w-md flex-col border-l border-[#1e232c] bg-[#0b0d10] text-[#f3f5f7] shadow-2xl md:top-12"
    >
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-[#1e232c] px-3">
        <Bot className="size-4 text-[#b8f229]" />
        <span className="text-sm font-semibold">Agent</span>
        <span className="rounded-full border border-[#1e232c] px-2 py-0.5 text-[10px] text-slate-400">
          {configured ? `${toolCount} tools` : "not configured"}
        </span>
        <span className="ml-auto text-[11px] text-slate-400">
          {status ? `${status.status} · ${status.spent} credits` : "idle"}
        </span>
        <Button size="icon-sm" variant="ghost" aria-label="Close agent chat" onClick={onClose}>
          <X />
        </Button>
      </header>

      {Object.keys(memory).length > 0 && (
        <div className="flex shrink-0 flex-wrap gap-1 border-b border-[#1e232c] px-3 py-2">
          {Object.entries(memory)
            .slice(0, 8)
            .map(([key, value]) => (
              <span
                key={key}
                title={text(value)}
                className="rounded bg-[#11141a] px-2 py-0.5 text-[10px] text-slate-400"
              >
                {key}
              </span>
            ))}
        </div>
      )}

      <div ref={scroll} className="min-h-0 flex-1 space-y-3 overflow-y-auto px-3 py-4">
        {messages.length === 0 && (
          <div className="rounded-lg border border-[#1e232c] bg-[#11141a] p-4 text-sm text-slate-400">
            <Sparkles className="mb-2 size-5 text-[#b8f229]" />
            Describe the video you want. The agent plans tools, shows each step, and asks before
            spending credits.
          </div>
        )}
        {messages.map((message) => (
          <div
            key={message.id}
            className={
              message.role === "user"
                ? "ml-8 rounded-lg bg-[#b8f229] p-3 text-sm text-[#0b0d10]"
                : "mr-8 rounded-lg border border-[#1e232c] bg-[#11141a] p-3 text-sm"
            }
          >
            {message.text}
          </div>
        ))}
        {events.length > 0 && (
          <ol aria-label="Run timeline" className="space-y-1 border-l border-[#1e232c] pl-3">
            {events.map((event) => (
              <li key={event.seq} className="text-[11px] text-slate-400">
                <span className="text-slate-500">#{event.seq}</span>{" "}
                <span className="text-slate-200">{event["tool"] ?? event.type}</span>{" "}
                <span>{event.status}</span>
                {event["cost"] > 0 && <span className="text-[#b8f229]"> · {event.cost} cr</span>}
              </li>
            ))}
          </ol>
        )}
        {awaiting && (
          <div className="flex gap-2 rounded-lg border border-[#b8f229]/40 p-3">
            <Button size="sm" className="bg-[#b8f229] text-black" onClick={() => void resume(true)}>
              Approve &amp; continue
            </Button>
            <Button size="sm" variant="ghost" onClick={() => void resume(false)}>
              Deny
            </Button>
          </div>
        )}
        {error && (
          <p role="alert" className="rounded-lg border border-red-500/40 p-3 text-xs text-red-300">
            {error}
          </p>
        )}
      </div>

      <div className="shrink-0 space-y-2 border-t border-[#1e232c] p-3">
        <Textarea
          aria-label="Describe your video"
          placeholder="A Burmese tea shop launch video…"
          value={brief}
          rows={2}
          onChange={(event) => setBrief(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              void start();
            }
          }}
        />
        <div className="flex items-center gap-2">
          <span className="text-[11px] text-slate-500">Cap 8 credits · approval required</span>
          <Button
            size="sm"
            className="ml-auto bg-[#b8f229] text-black hover:bg-[#d1ff63]"
            disabled={!configured || busy || !brief.trim()}
            onClick={() => void start()}
          >
            Send <Send />
          </Button>
        </div>
      </div>
    </aside>
  );
}

function useStatus(): boolean {
  const [configured, setConfigured] = useState(false);
  useEffect(() => {
    void agentStatusFn()
      .then((result) => setConfigured(result.configured))
      .catch(() => setConfigured(false));
  }, []);
  return configured;
}
