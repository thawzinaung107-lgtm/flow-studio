import { useState } from "react";
import { Save } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { useIsMobile } from "@/hooks/use-mobile";
import type { EditorAsset } from "@/lib/editor-storyboard";
import { AssetBiblePanel } from "./asset-bible-panel";

type Props = {
  open: boolean;
  assets: EditorAsset[];
  onClose: () => void;
  onChange: (assets: EditorAsset[]) => void;
  onSave: () => void;
  onExtract?: (() => void) | undefined;
  locked?: boolean;
};

export function AssetBibleDrawer({
  open,
  assets,
  onClose,
  onChange,
  onSave,
  onExtract,
  locked = false,
}: Props) {
  const mobile = useIsMobile();
  const [uploading, setUploading] = useState(false);
  const invalid = assets.some(
    (asset) =>
      !asset.name.trim() || asset.name.trim().length > 120 || asset.description.length > 2000,
  );
  return (
    <Sheet
      open={open}
      onOpenChange={(next) => {
        if (!next && !uploading) onClose();
      }}
    >
      <SheetContent
        side={mobile ? "bottom" : "right"}
        className="flex max-h-[92dvh] w-full flex-col gap-3 border-[#1e232c] bg-[#11141a] p-4 text-[#f3f5f7] max-md:rounded-t-2xl md:max-h-none md:max-w-md"
      >
        <SheetTitle className="text-base text-inherit">
          Cast &amp; Assets ({assets.length})
        </SheetTitle>
        <SheetDescription className="sr-only">
          Edit the characters, locations, props and styles for this project.
        </SheetDescription>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
          <AssetBiblePanel
            assets={assets}
            onChange={onChange}
            locked={locked}
            onUploading={setUploading}
            canExtract={!!onExtract}
            onExtract={() => onExtract?.()}
          />
        </div>
        {invalid && (
          <p className="text-xs text-amber-200">
            Use names of 1–120 characters and descriptions of up to 2,000 characters.
          </p>
        )}
        <Button
          disabled={locked || uploading || invalid}
          className="min-h-11 bg-[#b8f229] text-black hover:bg-[#c6f65e]"
          onClick={onSave}
        >
          <Save /> Save Assets
        </Button>
      </SheetContent>
    </Sheet>
  );
}
