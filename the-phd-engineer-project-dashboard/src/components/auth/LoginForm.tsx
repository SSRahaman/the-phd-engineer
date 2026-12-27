"use client";
import { useRef, useState, type FormEvent } from "react";
import { withEndedNotice } from "@/lib/auth/endedNotice";
import { Field } from "../ui/Field";
import { useEarlyWords } from "../ui/useEarlyWords";
import { explain, request } from "./api";
import { ResetForm } from "./ResetForm";

/**
 * Email + password.
 *
 * >>> After signing in the browser does a FULL navigation, not a client-side one: the root layout
 * read "nobody is signed in" when it rendered this page, and a soft navigation would keep that
 * shell. `next` was validated on the server before it reached this component.
 * >>> RULE: the password lives in this component's state and the request body only — never in
 * the URL, never in storage.
 * >>> `reset`: Firebase keeps the passwords, so "Forgot your password?" can email a link
 * (ResetForm). The app's own passwords have no such link: their person changes them in Access.
 */
export function LoginForm({ next, initialError, reset = false }: { next: string; initialError: string | null; reset?: boolean }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(initialError ?? "");
  const box = useRef<HTMLFormElement>(null), ready = useEarlyWords(box);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    if (!email.trim() || !password) { setError("Enter your email and your password."); return; }
    setBusy(true); setError("");
    const r = await request<{ ended?: number }>("POST", "/api/auth/login", { email: email.trim(), password });
    if (!r.ok) {
      setBusy(false);
      setError(explain(r, "You were not signed in."));
      return;
    }
    // When this sign-in ended older ones (the workspace's limit), the next page says so once.
    window.location.assign(withEndedNotice(next, r.data?.ended ?? 0));
  }

  const form = (
    <form ref={box} className="stack" method="post" onSubmit={submit} noValidate>
      <Field label="Email">
        <input className="input" type="email" name="email" autoComplete="username" inputMode="email" autoCapitalize="none" spellCheck={false} autoFocus
          value={email} onChange={(e) => { setEmail(e.target.value); setError(""); }} />
      </Field>
      <Field label="Password">
        <input className="input" type="password" name="password" autoComplete="current-password"
          value={password} onChange={(e) => { setPassword(e.target.value); setError(""); }} />
      </Field>
      {error && <p className="error-text" role="alert">{error}</p>}
      <button type="submit" className="btn btn-primary btn-block" disabled={busy || !ready}>{busy ? "Signing in" : "Sign in"}</button>
    </form>
  );
  if (!reset) return form;
  // The reset form is a form of its own, beside this one: forms cannot nest.
  return (
    <div className="stack">
      {form}
      <ResetForm email={email.trim()} />
    </div>
  );
}
