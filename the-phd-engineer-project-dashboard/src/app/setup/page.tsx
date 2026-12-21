import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { authRequired } from "@/lib/runtime";
import { MIN_PASSWORD } from "@/lib/auth/crypto";
import { firebaseGithubClient, providerConfigured } from "@/lib/auth/providers";
import { setupCodeRequired } from "@/lib/auth/signIn";
import { activeMethods, getSignInSettings } from "@/lib/auth/signInSettings";
import { isClaimed } from "@/lib/auth/users";
import { AuthFrame } from "@/components/auth/AuthFrame";
import { JoinForm } from "@/components/auth/JoinForm";
import { ProviderLinks } from "@/components/auth/ProviderLinks";
import { SetupForm } from "@/components/auth/SetupForm";
import { errorSentence, one } from "@/components/auth/visitor";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Set up" };

/*
  Two ways to become a user, one address:

    /setup?invite=<code>   join by invitation — works whether or not you are signed in elsewhere
    /setup                 the one-time owner claim, while the workspace has no owner

  With an owner and no invitation there is nothing to set up: /login.
  >>> A claim through Google / GitHub that failed comes back here as `?error=`. If someone else
  claimed the workspace in the meantime, the code travels on to /login so the reason is still shown.
*/
export default async function SetupPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const q = await searchParams;
  if (!authRequired()) redirect("/");
  const google = providerConfigured("google");
  const github = providerConfigured("github") && !firebaseGithubClient();

  const invite = one(q.invite);
  if (invite) {
    // Only the ways in the owner left on (Access → Sign-in). With password sign-in off, the
    // invited address comes in through a provider that has verified it, and nothing else.
    const { on } = activeMethods(await getSignInSettings());
    return (
      <AuthFrame title="Join this workspace" meta={on.password ? undefined : "Sign in with the provider account that uses the invited address."}>
        {on.password && <JoinForm code={invite} minPassword={MIN_PASSWORD} />}
        {/* An invited address can also come in through a provider that has verified it. */}
        <ProviderLinks next="/" google={on.google} github={on.github} alone={!on.password} />
      </AuthFrame>
    );
  }

  if (await isClaimed()) {
    const code = one(q.error);
    redirect(code ? `/login?error=${encodeURIComponent(code)}` : "/login");
  }
  return (
    <AuthFrame title="Set up this workspace" meta="The account you create here is the owner.">
      <SetupForm codeRequired={setupCodeRequired()} minPassword={MIN_PASSWORD} google={google} github={github} initialError={errorSentence(q.error)} />
    </AuthFrame>
  );
}
