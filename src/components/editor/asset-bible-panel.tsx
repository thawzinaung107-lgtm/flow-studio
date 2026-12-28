import { useState } from "react";
import { ImagePlus, Plus, Sparkles, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import type { EditorAsset } from "@/lib/editor-storyboard";
import { uploadVideoInputFn } from "@/lib/studio.functions";
import { INPUT_ACCEPT, MAX_INPUT_BYTES, inputMessage } from "@/lib/video-inputs";

const sections = [
  ["character", "Characters"],
  ["location", "Locations"],
  ["prop", "Props"],
  ["style", "Style"],
] as const;

export function AssetBiblePanel({
  assets,
  onChange,
  locked,
  onUploading,
  canExtract,
  onExtract,
}: {
  assets: EditorAsset[];
  onChange: (assets: EditorAsset[]) => void;
  locked: boolean;
  onUploading: (busy: boolean) => void;
  canExtract: boolean;
  onExtract: () => void;
}) {
  const [uploading, setUploading] = useState<string | null>(null);
  function edit(id: string, patch: Partial<EditorAsset>) {
    onChange(assets.map((asset) => (asset.id === id ? { ...asset, ...patch } : asset)));
  }
  async function upload(id: string, file: File) {
    if (file.size > MAX_INPUT_BYTES) {
      toast.error(inputMessage("too_large"));
      return;
    }
    const data = new FormData();
    data.set("file", file);
    setUploading(id);
    onUploading(true);
    try {
      const result = await uploadVideoInputFn({ data });
      if (result.ok) edit(id, { imageInputId: result.id });
      else toast.error(inputMessage(result.code));
    } catch {
      toast.error("Could not upload this reference. Try again.");
    } finally {
      setUploading(null);
      onUploading(false);
    }
  }
  return (
    <fieldset
      disabled={locked || !!uploading}
      className="min-w-0 space-y-3 rounded-xl border bg-card p-3"
    >
      <h3 className="text-sm font-semibold">Asset Bible</h3>
      <p className="text-xs leading-relaxed text-muted-foreground">
        Tag assets on each beat. Styles apply to every beat. Reference images guide supported video
        models.
      </p>
      <Button
        size="sm"
        variant="outline"
        disabled={!canExtract}
        onClick={onExtract}
        title={canExtract ? undefined : "AI assistance is currently unavailable."}
      >
        <Sparkles aria-hidden /> Auto-extract with AI
      </Button>
      {sections.map(([kind, label]) => (
        <section key={kind} className="space-y-2 border-t pt-2">
          <div className="flex items-center justify-between">
            <h4 className="text-xs font-semibold">{label}</h4>
            <Button
              size="sm"
              variant="ghost"
              aria-label={`Add ${kind}`}
              disabled={assets.length >= 100}
              onClick={() =>
                onChange([...assets, { id: crypto.randomUUID(), kind, name: "", description: "" }])
              }
            >
              <Plus aria-hidden /> Add
            </Button>
          </div>
          {assets
            .filter((asset) => asset.kind === kind)
            .map((asset, index) => {
              const prefix = `${kind} ${index + 1}`;
              return (
                <div key={asset.id} className="space-y-2 rounded-lg bg-muted/40 p-2">
                  <div className="flex items-center gap-1">
                    <Input
                      dir="auto"
                      aria-label={`${prefix} name`}
                      placeholder="Name"
                      maxLength={120}
                      required
                      value={asset.name}
                      onChange={(e) => edit(asset.id, { name: e.target.value })}
                    />
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      aria-label={`Remove ${prefix}`}
                      onClick={() => onChange(assets.filter((a) => a.id !== asset.id))}
                    >
                      <Trash2 aria-hidden />
                    </Button>
                  </div>
                  <Textarea
                    dir="auto"
                    aria-label={`${prefix} description`}
                    placeholder="Visual details to keep consistent"
                    className="leading-relaxed"
                    rows={3}
                    maxLength={2000}
                    value={asset.description}
                    onChange={(e) => edit(asset.id, { description: e.target.value })}
                  />
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <label className="flex cursor-pointer items-center gap-1 rounded py-1 focus-within:ring-1">
                      <ImagePlus className="size-4" aria-hidden />
                      {uploading === asset.id
                        ? "Uploading…"
                        : asset.imageInputId
                          ? "Replace image"
                          : "Add reference image"}
                      <input
                        type="file"
                        className="sr-only"
                        accept={INPUT_ACCEPT}
                        aria-label={`${prefix} reference image`}
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          e.target.value = "";
                          if (file) void upload(asset.id, file);
                        }}
                      />
                    </label>
                    {asset.imageInputId && (
                      <Button
                        size="xs"
                        variant="ghost"
                        onClick={() => edit(asset.id, { imageInputId: null })}
                      >
                        Remove image
                      </Button>
                    )}
                  </div>
                </div>
              );
            })}
        </section>
      ))}
    </fieldset>
  );
}
