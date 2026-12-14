import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { authRequired } from "@/lib/runtime";
import { MIN_PASSWORD } from "@/lib/auth/crypto";
import { currentPrincipal } from "@/lib/auth/current";
import { providerConfigured } from "@/lib/auth/providers";
import { AccessView } from "@/components/access/AccessView";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Access" };

/*
  Access. The page decides WHAT the viewer may see (their role, whether sign-in is on at all); the
  lists themselves are read by the browser from /api/access/*, which checks every request again.

  >>> RULE: hiding a tab is a courtesy, not the protection. People, invitations and the audit trail
  are refused by the server to anyone without the admin permission, whatever this page renders.
*/
export default async function AccessPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const q = await searchParams;
  const me = await currentPrincipal();
  if (!me) redirect("/login?next=%2Faccess");
  const tab = Array.isArray(q.tab) ? q.tab[0] : q.tab;
  return (
    <AccessView
      required={authRequired()}
      canAdmin={me.scopes.includes("admin")}
      me={{ id: me.userId, email: me.email }}
      initialTab={tab ?? "tokens"}
      minPassword={MIN_PASSWORD}
      providers={providerConfigured("google") || providerConfigured("github")}
    />
  );
}
