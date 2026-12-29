import { Button } from "@/components/ui/button";
import { Eye } from "lucide-react";
export function MobileActionBar({
  onPreview,
  onPrimary,
  disabled,
  label,
}: {
  onPreview: () => void;
  onPrimary: () => void;
  disabled?: boolean;
  label: string;
}) {
  return (
    <div className="fixed inset-x-0 bottom-0 z-30 flex gap-2 border-t border-[#1e232c] bg-[#0b0d10]/95 p-2 backdrop-blur md:hidden">
      <Button
        className="size-11"
        size="icon"
        variant="outline"
        aria-label="Preview"
        onClick={onPreview}
      >
        <Eye />
      </Button>
      <Button
        disabled={disabled}
        className="h-11 flex-1 bg-[#b8f229] text-black hover:bg-[#d1ff63]"
        onClick={onPrimary}
      >
        {label}
      </Button>
    </div>
  );
}
