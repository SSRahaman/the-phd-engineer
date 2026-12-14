import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { currentPrincipal } from "@/lib/auth/current";
import { ActivateForm } from "@/components/auth/ActivateForm";
import { PageHeader } from "@/components/ui/PageHeader";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Approve a device" };

/*
  Where `phd login` sends a person: the terminal prints a code and opens this page (often as
  /activate?code=…). Behind sign-in — the proxy sends a visitor to /login?next= and back.
*/
export default async function ActivatePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const q = await searchParams;
  const code = (Array.isArray(q.code) ? q.code[0] : q.code) ?? "";
  const me = await currentPrincipal();
  if (!me) redirect(`/login?next=${encodeURIComponent(code ? `/activate?code=${code}` : "/activate")}`);
  // An open local dashboard has no accounts, so there is no "as whom" to show.
  const who = me.kind === "local" ? null : me.email && me.email !== me.name ? `${me.name} (${me.email})` : me.name;
  return (
    <div className="page page-focus">
      <PageHeader title="Approve a device" />
      <div className="panel">
        <ActivateForm initialCode={code.slice(0, 40)} who={who} mine={me.scopes} role={me.role} />
      </div>
    </div>
  );
}
