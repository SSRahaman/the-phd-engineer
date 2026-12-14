import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { authRequired } from "@/lib/runtime";
import { providerConfigured } from "@/lib/auth/providers";
import { isClaimed } from "@/lib/auth/users";
import { AuthFrame } from "@/components/auth/AuthFrame";
import { LoginForm } from "@/components/auth/LoginForm";
import { ProviderLinks } from "@/components/auth/ProviderLinks";
import { alreadySignedIn, errorSentence, nextPath, one } from "@/components/auth/visitor";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Sign in" };

/*
  Sign in. A title and the form — nothing else.

  Decided on the server, before anything is shown:
    sign-in is off            → there is nothing to sign in to: home
    no owner yet              → /setup (the one-time claim)
    already signed in         → `next`, or home
  >>> What is offered (password always; Google / GitHub when configured) is read from the same
  functions `GET /api/auth/state` answers with, so the buttons are in the first paint.
*/
export default async function LoginPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const q = await searchParams;
  if (!authRequired()) redirect("/");
  const next = nextPath(q.next);
  if (!(await isClaimed())) {
    // A Google/GitHub sign-in refused because nobody owns the workspace yet lands here first: keep its reason.
    const code = one(q.error);
    redirect(code ? `/setup?error=${encodeURIComponent(code)}` : "/setup");
  }
  if (await alreadySignedIn()) redirect(next);
  // A failed claim through a provider comes back to /setup and may be forwarded here once an owner exists.
  const error = errorSentence(q.error);
  return (
    <AuthFrame title="Sign in">
      <LoginForm next={next} initialError={error} key={one(q.error) ?? ""} />
      <ProviderLinks next={next} google={providerConfigured("google")} github={providerConfigured("github")} />
    </AuthFrame>
  );
}
