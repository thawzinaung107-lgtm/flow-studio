import { Button } from "@/components/ui/button";
import { Plus } from "lucide-react";
import { StudioSheet } from "./preview-drawer";
import type { EditorProjectSummary } from "@/lib/server/editor.server";
export function ProjectsDrawer({
  open,
  projects,
  activeId,
  onClose,
  onOpen,
  onNew,
  onClassic,
}: {
  open: boolean;
  projects: EditorProjectSummary[];
  activeId?: string | undefined;
  onClose: () => void;
  onOpen: (id: string) => void;
  onNew: () => void;
  onClassic?: () => void;
}) {
  if (!open) return null;
  return (
    <StudioSheet title="Projects" open={open} onClose={onClose}>
      <Button className="mb-3 w-full" onClick={onNew}>
        <Plus /> New Project
      </Button>
      {onClassic && (
        <Button className="mb-3 w-full" variant="outline" onClick={onClassic}>
          Classic Editor
        </Button>
      )}
      <div className="space-y-2">
        {projects.map((project) => (
          <button
            key={project.id}
            onClick={() => onOpen(project.id)}
            className={`w-full rounded border p-3 text-left ${project.id === activeId ? "border-[#b8f229]" : "border-[#1e232c]"}`}
          >
            <div className="flex justify-between gap-2">
              <span className="truncate text-sm font-medium">
                {project.title || "Untitled project"}
              </span>
              <span className="rounded-full bg-[#1e232c] px-2 text-[10px] uppercase text-slate-300">
                {project.status}
              </span>
            </div>
            <p className="mt-1 text-xs text-[#8f98a6]">
              {project.audioSeconds ? `${project.audioSeconds.toFixed(1)}s` : "No duration"} ·{" "}
              {project.aspectRatio}
            </p>
          </button>
        ))}
      </div>
    </StudioSheet>
  );
}
