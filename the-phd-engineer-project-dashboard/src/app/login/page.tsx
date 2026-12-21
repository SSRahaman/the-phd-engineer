import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { authRequired } from "@/lib/runtime";
import { firebaseReady } from "@/lib/auth/firebase";
import { activeMethods, getSignInSettings } from "@/lib/auth/signInSettings";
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
  >>> What is offered (each way in that is set up and that the owner has not switched off in
  Access → Sign-in) is read from the same function `GET /api/auth/state` answers with, so the
  buttons are in the first paint. With password sign-in off, the page is the provider buttons.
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
  const { on } = activeMethods(await getSignInSettings());
  return (
    <AuthFrame title="Sign in">
      {on.password
        // "Forgot your password?" only where something can answer it: Firebase emails the link.
        ? <LoginForm next={next} initialError={error} reset={firebaseReady() !== null} key={one(q.error) ?? ""} />
        : error && <p className="error-text" role="alert">{error}</p>}
      <ProviderLinks next={next} google={on.google} github={on.github} alone={!on.password} />
      {on.google && <a className="link" href="/shared">Open Guest Portal</a>}
    </AuthFrame>
  );
}
