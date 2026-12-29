import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { NotebookPen, Pencil, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { EmptyState, LoadingRows, PageHeader, RouteError } from "@/components/states";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/hooks/use-auth";
import { stashPrompt } from "@/lib/draft";
import { EXAMPLES } from "@/lib/examples";
import { promptsQuery } from "@/lib/queries";
import { deletePrompt, savePrompt } from "@/lib/studio.functions";

export const Route = createFileRoute("/prompts")({
  head: () => ({
    meta: [
      { title: "Prompts · Scene Flow" },
      {
        name: "description",
        content:
          "Save prompts you like and reuse them in the studio. Includes example prompts to start from.",
      },
      { property: "og:title", content: "Prompts · Scene Flow" },
      {
        property: "og:description",
        content: "Save prompts you like and reuse them in the studio.",
      },
      { property: "og:type", content: "website" },
    ],
  }),
  errorComponent: RouteError,
  component: Prompts,
});

interface Editing {
  id?: string;
  title: string;
  prompt: string;
  kind: "image" | "video";
}

function Prompts() {
  const { user, ready } = useAuth();
  const queryClient = useQueryClient();
  const prompts = useQuery({ ...promptsQuery, enabled: !!user });
  const save = useServerFn(savePrompt);
  const remove = useServerFn(deletePrompt);
  const [editing, setEditing] = useState<Editing | null>(null);
  const done = () => queryClient.invalidateQueries({ queryKey: ["prompts"] });

  const saveMutation = useMutation({
    mutationFn: (e: Editing) =>
      save({
        data: {
          title: e.title.trim(),
          prompt: e.prompt.trim(),
          kind: e.kind,
          ...(e.id ? { id: e.id } : {}),
        },
      }),
    onSuccess: () => {
      setEditing(null);
      void done();
      toast.success("Prompt saved");
    },
    onError: () => toast.error("The prompt couldn't be saved"),
  });
  const deleteMutation = useMutation({
    mutationFn: (id: string) => remove({ data: { id } }),
    onSuccess: () => {
      void done();
      toast.success("Prompt deleted");
    },
    onError: () => toast.error("The prompt couldn't be deleted"),
  });

  return (
    <div>
      <PageHeader
        title="Prompts"
        lead="Keep the ones that work and reuse them."
        action={
          user ? (
            <Button onClick={() => setEditing({ title: "", prompt: "", kind: "image" })}>
              <Plus /> New
            </Button>
          ) : undefined
        }
      />

      <section aria-labelledby="saved-heading">
        <h2 id="saved-heading" className="mb-3 text-sm font-medium text-muted-foreground">
          Your saved prompts
        </h2>
        {!ready ? (
          <LoadingRows label="Checking your account" rows={2} />
        ) : !user ? (
          <EmptyState icon={NotebookPen} title="Sign in to save prompts">
            <p>
              Your drafts stay in this browser. With an account, saved prompts follow you
              everywhere.
            </p>
            <Button asChild>
              <Link to="/auth">Sign in</Link>
            </Button>
          </EmptyState>
        ) : prompts.isPending ? (
          <LoadingRows label="Loading your prompts" rows={3} />
        ) : prompts.isError ? (
          <div role="alert" className="rounded-xl border border-destructive/30 p-6 text-sm">
            Your prompts couldn't be loaded.{" "}
            <button
              className="focus-ring rounded underline underline-offset-4"
              onClick={() => void prompts.refetch()}
            >
              Try again
            </button>
          </div>
        ) : prompts.data.length === 0 ? (
          <EmptyState icon={NotebookPen} title="No saved prompts yet">
            <p>Save one from the studio, or add one here.</p>
          </EmptyState>
        ) : (
          <ul className="grid gap-3 md:grid-cols-2">
            {prompts.data.map((p) => (
              <li key={p.id} className="rounded-xl border border-border bg-card p-4">
                <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2">
                  <h3 className="truncate text-sm font-medium">{p.title}</h3>
                  <span className="rounded-full bg-secondary px-2 py-0.5 text-[11px] capitalize text-muted-foreground">
                    {p.kind}
                  </span>
                </div>
                <p
                  dir="auto"
                  className="leading-loose mt-2 line-clamp-3 break-words text-sm text-muted-foreground"
                >
                  {p.prompt}
                </p>
                <div className="mt-3 flex flex-wrap gap-2">
                  <Button
                    asChild
                    size="sm"
                    onClick={() => stashPrompt(p.prompt, p.kind === "video" ? "video" : "image")}
                  >
                    <Link to="/">Use in studio</Link>
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() =>
                      setEditing({
                        id: p.id,
                        title: p.title,
                        prompt: p.prompt,
                        kind: p.kind === "video" ? "video" : "image",
                      })
                    }
                  >
                    <Pencil /> Edit
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label={`Delete ${p.title}`}
                    disabled={deleteMutation.isPending}
                    onClick={() => deleteMutation.mutate(p.id)}
                  >
                    <Trash2 />
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="example-prompts-heading" className="mt-10">
        <h2 id="example-prompts-heading" className="mb-3 text-sm font-medium text-muted-foreground">
          Example prompts
        </h2>
        <ul className="grid gap-3 md:grid-cols-2">
          {EXAMPLES.map((e) => (
            <li key={e.id} className="rounded-xl border border-border p-4">
              <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2">
                <h3 className="truncate text-sm font-medium">{e.title}</h3>
                <span className="rounded-full bg-primary px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-primary-foreground">
                  Example
                </span>
              </div>
              <p
                lang={e.lang}
                dir="auto"
                className={`mt-2 line-clamp-3 break-words text-sm text-muted-foreground ${e.lang ? "leading-loose" : ""}`}
              >
                {e.prompt}
              </p>
              <Button
                asChild
                size="sm"
                variant="outline"
                className="mt-3"
                onClick={() => stashPrompt(e.prompt, e.kind)}
              >
                <Link to="/">Use in studio</Link>
              </Button>
            </li>
          ))}
        </ul>
      </section>

      <Dialog open={!!editing} onOpenChange={(o) => !o && setEditing(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{editing?.id ? "Edit prompt" : "New prompt"}</DialogTitle>
          </DialogHeader>
          {editing ? (
            <form
              className="space-y-4"
              onSubmit={(ev) => {
                ev.preventDefault();
                if (editing.title.trim() && editing.prompt.trim()) saveMutation.mutate(editing);
              }}
            >
              <div className="space-y-1.5">
                <Label htmlFor="p-title">Name</Label>
                <Input
                  id="p-title"
                  maxLength={80}
                  value={editing.title}
                  onChange={(ev) => setEditing({ ...editing, title: ev.target.value })}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="p-text">Prompt</Label>
                <Textarea
                  id="p-text"
                  dir="auto"
                  rows={6}
                  value={editing.prompt}
                  onChange={(ev) => setEditing({ ...editing, prompt: ev.target.value })}
                  className="leading-loose"
                />
              </div>
              <div
                role="radiogroup"
                aria-label="Type"
                className="inline-flex rounded-lg bg-secondary p-1"
              >
                {(["image", "video"] as const).map((k) => (
                  <button
                    key={k}
                    type="button"
                    role="radio"
                    aria-checked={editing.kind === k}
                    onClick={() => setEditing({ ...editing, kind: k })}
                    className="focus-ring h-8 rounded-md px-3 text-sm capitalize text-muted-foreground aria-checked:bg-primary aria-checked:text-primary-foreground"
                  >
                    {k}
                  </button>
                ))}
              </div>
              <DialogFooter>
                <Button
                  type="submit"
                  disabled={
                    !editing.title.trim() || !editing.prompt.trim() || saveMutation.isPending
                  }
                >
                  {saveMutation.isPending ? "Saving…" : "Save"}
                </Button>
              </DialogFooter>
            </form>
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}
