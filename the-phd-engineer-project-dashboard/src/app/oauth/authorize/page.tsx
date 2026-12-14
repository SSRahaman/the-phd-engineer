import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { currentPrincipal } from "@/lib/auth/current";
import { readAuthorizeRequest } from "@/lib/auth/oauthServer";
import { ConsentForm } from "@/components/auth/ConsentForm";
import { PageHeader } from "@/components/ui/PageHeader";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Connect an app" };

/*
  The consent screen of the OAuth server: an MCP client sends the person here, and the answer
  (Allow / Deny) goes to POST /api/access/oauth/decision, which says where the browser goes next.

  >>> RULE: an invalid request is SHOWN, here, and the browser goes nowhere — not even when the
  redirect address itself checked out. Anyone can register a client with any address, so
  "/oauth/authorize?<bad request>" would otherwise be a link on this dashboard's own domain that
  forwards to a stranger's site. The app's own page times out; the person starts again from it.
*/
export default async function AuthorizePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const raw = await searchParams;
  const q: Record<string, string | undefined> = {};
  const back = new URLSearchParams();
  for (const [k, v] of Object.entries(raw)) {
    const one = Array.isArray(v) ? v[0] : v;
    if (typeof one !== "string") continue;
    q[k] = one;
    back.set(k, one);
  }

  const me = await currentPrincipal();
  if (!me) redirect(`/login?next=${encodeURIComponent(`/oauth/authorize?${back.toString()}`)}`);

  const check = await readAuthorizeRequest(q);
  if (!check.ok) {
    return (
      <div className="page page-focus">
        <PageHeader title="Connect an app" />
        <div className="panel stack-sm" role="alert">
          <p className="row-title">This request cannot be approved.</p>
          <p className="muted">{check.message}{check.redirect ? " Nothing was shared. Start the connection again from the app, or update the app." : ""}</p>
        </div>
      </div>
    );
  }

  const who = me.kind === "local" ? null : me.email && me.email !== me.name ? `${me.name} (${me.email})` : me.name;
  return (
    <div className="page page-focus">
      <PageHeader title="Connect an app" />
      <div className="panel">
        <ConsentForm rq={check.request} who={who} mine={me.scopes} role={me.role} />
      </div>
    </div>
  );
}
