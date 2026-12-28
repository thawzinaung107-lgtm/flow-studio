import { Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";

export function ScriptBriefPanel({
  value,
  onChange,
  locked,
  canPlan,
  onPlan,
}: {
  value: string;
  onChange: (value: string) => void;
  locked: boolean;
  canPlan: boolean;
  onPlan: () => void;
}) {
  return (
    <fieldset disabled={locked} className="min-w-0 space-y-3 rounded-xl border bg-card p-3">
      <h3 className="text-sm font-semibold">Script Brief</h3>
      <Textarea
        aria-label="Script draft"
        dir="auto"
        className="leading-relaxed"
        rows={9}
        placeholder="Write or paste a script for your storyboard…"
        maxLength={20000}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
        <Button
          variant="outline"
          size="sm"
          disabled={!canPlan || !value.trim()}
          onClick={onPlan}
          title={
            canPlan
              ? "Replace scene drafts using this script"
              : "AI assistance is currently unavailable."
          }
        >
          <Sparkles aria-hidden /> AI Plan Scenes
        </Button>
        <span>{value.length} / 20,000</span>
      </div>
    </fieldset>
  );
}
