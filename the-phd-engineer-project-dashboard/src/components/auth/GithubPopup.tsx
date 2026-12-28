"use client";

import { useState } from "react";
import { initializeApp, type FirebaseError } from "firebase/app";
import {
  GithubAuthProvider, GoogleAuthProvider, browserPopupRedirectResolver, inMemoryPersistence, initializeAuth,
  linkWithCredential, signInWithCredential, signInWithEmailAndPassword, signInWithPopup,
  type Auth, type OAuthCredential,
} from "firebase/auth";
import { withEndedNotice } from "@/lib/auth/endedNotice";
import { useFocusBack } from "../ui/useFocusBack";
import { explain, request } from "./api";

export type GithubClient = { projectId: string; authDomain: string; apiKey: string };
type Connection = { id: string; username: string };
type Props = { client: GithubClient } & (
  | { next: string }
  | { repo: string; onConnected: (account: Connection) => void }
  | { settings: { id?: string; label: string; username?: string | null }; onConnected: (account: Connection) => void; onBusy: (value: boolean) => void }
);

let popup: Auth | undefined;
function popupAuth(client: GithubClient) {
  // The dashboard owns the session. Do not leave a signed-in Firebase user on this device.
  return popup ??= initializeAuth(initializeApp(client, "phd-github"), {
    persistence: inMemoryPersistence, popupRedirectResolver: browserPopupRedirectResolver,
  });
}

function message(code: string) {
  switch (code) {
    case "auth/popup-blocked": return "Allow pop-ups for this site, then try GitHub again.";
    case "auth/popup-closed-by-user":
    case "auth/cancelled-popup-request": return "GitHub authorization was cancelled. You can try again.";
    case "auth/unauthorized-domain": return "Add this dashboard’s domain to Firebase Authentication’s authorized domains.";
    case "auth/operation-not-allowed": return "Enable GitHub in Firebase Authentication and check the callback address.";
    case "auth/credential-already-in-use": return "This GitHub account is already linked to another account.";
    case "auth/invalid-credential":
    case "auth/wrong-password": return "Could not confirm this account. Check your sign-in details.";
    default: return "Could not complete GitHub authorization. Try again or use another sign-in method.";
  }
}

export function GithubPopup(props: Props) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [expanded, setExpanded] = useState(false);
  const [privateRepos, setPrivateRepos] = useState(false);
  const [pending, setPending] = useState<{ credential: OAuthCredential; email: string } | null>(null);
  const [password, setPassword] = useState("");
  // The first button of either kind. Cancel leads back to it.
  const [, startButton, closing] = useFocusBack();

  async function run(link?: "google" | "password") {
    if (busy) return;
    setBusy(true);
    if ("settings" in props) props.onBusy(true);
    setError("");
    try {
      const auth = popupAuth(props.client);
      const provider = new GithubAuthProvider();
      provider.addScope(!("next" in props) ? (privateRepos ? "repo" : "public_repo") : "user:email");
      provider.setCustomParameters({ prompt: "select_account" });
      let accessToken: string | undefined;
      let idToken: string | undefined;
      if (pending && link && "next" in props) {
        const current = link === "google" ? await signInWithPopup(auth, new GoogleAuthProvider())
          : await signInWithEmailAndPassword(auth, pending.email, password);
        if (current.user.email?.toLowerCase() !== pending.email.toLowerCase()) {
          setError("Choose the same email address you use for GitHub."); return;
        }
        await linkWithCredential(current.user, pending.credential);
        accessToken = pending.credential.accessToken;
        setPending(null);
        const signed = await signInWithCredential(auth, pending.credential);
        idToken = await signed.user.getIdToken();
      } else {
        try {
          const result = await signInWithPopup(auth, provider);
          accessToken = GithubAuthProvider.credentialFromResult(result)?.accessToken;
          if ("next" in props) idToken = await result.user.getIdToken();
        } catch (e) {
          const failure = e as FirebaseError;
          if (failure.code !== "auth/account-exists-with-different-credential") throw e;
          const credential = GithubAuthProvider.credentialFromError(failure);
          const email = failure.customData?.email;
          if ("next" in props) {
            if (!credential?.accessToken || typeof email !== "string" || !email) {
              setError("This email already uses another sign-in method. Sign in with that method."); return;
            }
            setPending({ credential, email });
            return;
          }
          // Project connections need only the grant. Never link a dashboard login here.
          accessToken = credential?.accessToken;
        }
      }
      if (!accessToken) { setError("GitHub did not return access. Try again."); return; }
      if (!("next" in props)) {
        const settings = "settings" in props ? props.settings : null;
        const result = settings?.id
          ? await request<Connection>("PATCH", "/api/settings/forge/" + encodeURIComponent(settings.id),
              { token: accessToken, tokenType: "oauth", label: settings.label })
          : await request<Connection>("POST", "/api/settings/forge/github", "repo" in props
              ? { repo: props.repo, accessToken } : { source: "settings", label: props.settings.label, accessToken });
        if (!result.ok || !result.data) { setError(explain(result, "Could not connect GitHub.")); return; }
        setExpanded(false);
        setPrivateRepos(false);
        if ("repo" in props) window.dispatchEvent(new Event("github-connected"));
        props.onConnected(result.data);
      } else {
        const result = await request<{ ended: number }>("POST", "/api/auth/github/firebase", { idToken, accessToken });
        if (!result.ok) { setError(explain(result, "You were not signed in.")); return; }
        window.location.assign(withEndedNotice(props.next, result.data?.ended ?? 0));
      }
    } catch (e) {
      setError(message((e as FirebaseError).code));
    } finally {
      await popup?.signOut().catch(() => {});
      setPassword("");
      setBusy(false);
      if ("settings" in props) props.onBusy(false);
    }
  }

  if ("repo" in props && !expanded) return (
    <button ref={startButton} type="button" className="btn btn-sm" onClick={() => setExpanded(true)}>Connect GitHub</button>
  );
  return (
    <div className="stack-sm" aria-busy={busy}>
      {!("next" in props) ? (
        <>
          {"repo" in props ? <p className="hint">Save a GitHub account for {props.repo}. Local sync works without this step.</p>
            : <p className="hint">{props.settings.id ? "Authorize @" + props.settings.username + " to replace saved access for all assigned projects." : "Choose the GitHub account you want to add."}</p>}
          <label className="cluster">
            <input type="checkbox" checked={privateRepos} disabled={busy} onChange={e => setPrivateRepos(e.target.checked)} />
            Include private repositories
          </label>
          <p className="hint">GitHub will request read and write access to {privateRepos ? "public and private" : "public"} repositories across this account.
            {" "}For access to just one repository, {"settings" in props ? "choose Fine-grained token above" : <a className="link" href="/settings?tab=git" target="_blank" rel="noreferrer">add a fine-grained token</a>}.</p>
          <div className="cluster">
            <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => run()}>{busy ? "Connecting…" : "settings" in props && props.settings.id ? "Reconnect with GitHub" : "Authorize on GitHub"}</button>
            {"repo" in props && <button type="button" className="btn btn-sm" disabled={busy} onClick={() => { closing(); setExpanded(false); setError(""); setPrivateRepos(false); }}>Cancel</button>}
          </div>
        </>
      ) : pending ? (
        <>
          <p className="hint">You already sign in as {pending.email}. Confirm that account once to link GitHub.</p>
          <button type="button" className="btn btn-block" disabled={busy} onClick={() => run("google")}>Link using Google</button>
          <input className="input" type="password" aria-label="Existing password" autoComplete="current-password" placeholder="Existing password" value={password} disabled={busy} onChange={e => setPassword(e.target.value)} />
          <button type="button" className="btn btn-block" disabled={busy || !password} onClick={() => run("password")}>Link using password</button>
          <button type="button" className="btn btn-block" disabled={busy} onClick={() => { closing(); setPending(null); setPassword(""); setError(""); }}>Cancel</button>
        </>
      ) : (
        <button ref={startButton} type="button" className="btn btn-block" disabled={busy} onClick={() => run()}>{busy ? "Waiting for GitHub…" : "Log in with GitHub"}</button>
      )}
      {error && <p className="error-text" role="alert">{error}</p>}
    </div>
  );
}
