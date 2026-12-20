import { Link } from "@tanstack/react-router";
import { Coins, Images, ListChecks } from "lucide-react";
import { EmptyState } from "@/components/states";
import { Button } from "@/components/ui/button";

const sections = {
  library: {
    icon: Images,
    title: "Sign in to see your saved generations",
    detail: "Find your images and videos here when they’re ready.",
  },
  queue: {
    icon: ListChecks,
    title: "Sign in to see your queue",
    detail: "Track your jobs, check their status and open completed results.",
  },
  credits: {
    icon: Coins,
    title: "Sign in to see your credits",
    detail: "Check your balance, orders and credit history. You can browse plans below.",
  },
};

export function GuestState({ section }: { section: keyof typeof sections }) {
  const { icon, title, detail } = sections[section];
  return (
    <div className="my-6">
      <EmptyState title={title} icon={icon}>
        <p>{detail}</p>
        <Button asChild className="h-10 px-6">
          <Link to="/auth">Sign in</Link>
        </Button>
      </EmptyState>
    </div>
  );
}
