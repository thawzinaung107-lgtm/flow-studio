import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { ChevronRight, FolderOpen, Users, Coins, Bot } from "lucide-react";
import type { Stage } from "./studio-types";

const stages: Array<[Stage, string]> = [
  ["setup", "Setup"],
  ["storyboard", "Storyboard"],
  ["produce", "Produce"],
  ["export", "Export"],
];
export function StudioTopBar({
  stage,
  onStage,
  onProjects,
  onAssets,
  credits,
  label = "Next",
  disabled,
  onNext,
  onAgent,
  agentOpen,
}: {
  stage: Stage;
  onStage: (stage: Stage) => void;
  onProjects: () => void;
  onAssets: () => void;
  credits?: number | undefined;
  label?: string;
  disabled?: boolean;
  onNext: () => void;
  onAgent?: () => void;
  agentOpen?: boolean;
}) {
  return (
    <header className="sticky top-0 z-30 flex h-12 items-center gap-2 border-b border-[#1e232c] bg-[#0b0d10]/95 px-3 backdrop-blur">
      <a href="/" className="hidden shrink-0 text-sm font-semibold text-[#f3f5f7] sm:block">
        Scene Flow
      </a>
      <Button size="sm" variant="ghost" aria-label="Projects" onClick={onProjects}>
        <FolderOpen />
        <span className="hidden md:inline">Projects</span>
      </Button>
      <nav
        aria-label="Editor stages"
        className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto"
      >
        {stages.map(([id, label], index) => (
          <button
            key={id}
            aria-current={stage === id ? "step" : undefined}
            onClick={() => onStage(id)}
            className={cn(
              "whitespace-nowrap rounded px-2 py-1 text-xs",
              stage === id
                ? "bg-[#b8f229] font-semibold text-[#0b0d10]"
                : "text-[#8f98a6] hover:bg-[#11141a] hover:text-white",
            )}
          >
            <span className="mr-1 opacity-60">{index + 1}</span>
            {label}
          </button>
        ))}
      </nav>
      <Button size="icon-sm" variant="ghost" aria-label="Cast and assets" onClick={onAssets}>
        <Users />
      </Button>
      <Button
        size="sm"
        variant="ghost"
        aria-label="Open agent chat"
        aria-pressed={agentOpen}
        onClick={() => onAgent?.()}
        className={cn(agentOpen && "bg-[#b8f229]/15 text-[#b8f229]")}
      >
        <Bot />
        <span className="hidden lg:inline">Agent</span>
      </Button>
      <span className="flex items-center gap-1 rounded-full border border-[#1e232c] px-2 py-1 text-xs text-slate-300">
        <Coins className="size-3" />
        {credits ?? "—"}
      </span>
      <Button
        className="hidden bg-[#b8f229] text-black hover:bg-[#d1ff63] md:inline-flex"
        size="sm"
        disabled={disabled}
        onClick={onNext}
      >
        {label} <ChevronRight />
      </Button>
    </header>
  );
}
