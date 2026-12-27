import Link from "next/link";
import { ThemeKept } from "@/components/ThemeToggle";
import { EmptyState } from "@/components/ui/EmptyState";
import { PageHeader } from "@/components/ui/PageHeader";

/**
 * An address that leads nowhere: a mistyped one, or a project, board, session or skill that was deleted since.
 * >>> WHY one of our own: the page that Next brings is white in both themes and offers no way on.
 */
export default function NotFound() {
  return (
    <div className="page">
      <ThemeKept />
      <PageHeader title="Not found" />
      <div className="panel">
        <EmptyState title="There is nothing at this address." body="The address is wrong, or what was here was deleted. What is deleted goes to the Bin first."
          action={<Link className="btn" href="/bin">Open the Bin</Link>} />
      </div>
    </div>
  );
}
