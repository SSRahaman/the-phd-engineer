"use client";
import { useState, type FormEvent } from "react";
import { withEndedNotice } from "@/lib/auth/endedNotice";
import { Field } from "../ui/Field";
import { explain, request } from "./api";

/**
 * Email + password.
 *
 * >>> After signing in the browser does a FULL navigation, not a client-side one: the root layout
 * read "nobody is signed in" when it rendered this page, and a soft navigation would keep that
 * shell. `next` was validated on the server before it reached this component.
 * >>> RULE: the password lives in this component's state and the request body only — never in
 * the URL, never in storage.
 */
export function LoginForm({ next, initialError }: { next: string; initialError: string | null }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(initialError ?? "");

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

  return (
    <form className="stack" onSubmit={submit} noValidate>
      <Field label="Email">
        <input className="input" type="email" name="email" autoComplete="username" inputMode="email" autoCapitalize="none" spellCheck={false} autoFocus
          value={email} onChange={(e) => { setEmail(e.target.value); setError(""); }} />
      </Field>
      <Field label="Password">
        <input className="input" type="password" name="password" autoComplete="current-password"
          value={password} onChange={(e) => { setPassword(e.target.value); setError(""); }} />
      </Field>
      {error && <p className="error-text" role="alert">{error}</p>}
      <button type="submit" className="btn btn-primary btn-block" disabled={busy}>{busy ? "Signing in" : "Sign in"}</button>
    </form>
  );
}
