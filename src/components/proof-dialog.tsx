import { useQuery } from "@tanstack/react-query";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

/** Shows a receipt through a link that expires after a minute; it is fetched again each time. */
export function ProofImage({
  orderId,
  load,
}: {
  orderId: string;
  load: () => Promise<{ url: string | null }>;
}) {
  const link = useQuery({
    queryKey: ["proof-link", orderId],
    queryFn: load,
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });
  if (link.isPending)
    return (
      <div
        role="status"
        aria-label="Loading receipt"
        className="h-48 animate-pulse rounded-lg bg-secondary"
      />
    );
  if (link.isError || !link.data.url) {
    return (
      <p role="alert" className="rounded-lg border border-destructive/30 p-3 text-sm">
        The receipt couldn't be opened. Close this and try again.
      </p>
    );
  }
  return (
    <img
      src={link.data.url}
      alt="Receipt screenshot"
      className="max-h-[60vh] w-full rounded-lg border border-border bg-background object-contain"
    />
  );
}

export function ProofDialog({
  orderId,
  onClose,
  load,
}: {
  orderId: string | null;
  onClose: () => void;
  load: (orderId: string) => Promise<{ url: string | null }>;
}) {
  return (
    <Dialog open={!!orderId} onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Receipt</DialogTitle>
          <DialogDescription>Private. This view stops working after a minute.</DialogDescription>
        </DialogHeader>
        {orderId ? <ProofImage orderId={orderId} load={() => load(orderId)} /> : null}
      </DialogContent>
    </Dialog>
  );
}
