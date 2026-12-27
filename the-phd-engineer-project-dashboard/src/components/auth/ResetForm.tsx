"use client";
import { useState, type FormEvent } from "react";
import { Field } from "../ui/Field";
import { explain, request } from "./api";

/**
 * "Forgot your password?" under the sign-in form, when Firebase keeps the passwords.
 *
 * >>> A disclosure, not a page: the person is already on /login with the address typed, and the
 * one field it needs is that address. Opening it fills it in from the sign-in form.
 * >>> RULE: the answer reads the same whether or not the address has an account — the server's
 * own words are shown, and they never say which.
 */
export function ResetForm({ email: typed }: { email: string }) {
  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState("");

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    if (!email.trim()) { setError("Enter the email address you sign in with."); return; }
    setBusy(true); setError("");
    const r = await request("POST", "/api/auth/reset", { email: email.trim() });
    setBusy(false);
    if (!r.ok) { setError(explain(r, "The email was not sent.")); return; }
    setSent(true);
  }

  if (!open) {
    return (
      <button type="button" className="btn btn-ghost btn-block" onClick={() => { setEmail(typed); setOpen(true); }}>
        Forgot your password?
      </button>
    );
  }
  if (sent) {
    return (
      <p className="muted" role="status">
        If an account uses {email.trim()}, an email with a link to choose a new password is on its way. Check the spam folder too.
      </p>
    );
  }
  return (
    <form className="stack" method="post" onSubmit={submit} noValidate>
      <Field label="Email for the reset link" hint="We email a link to choose a new password.">
        <input className="input" type="email" name="reset-email" autoComplete="username" inputMode="email" autoCapitalize="none" spellCheck={false} autoFocus
          value={email} onChange={(e) => { setEmail(e.target.value); setError(""); }} />
      </Field>
      {error && <p className="error-text" role="alert">{error}</p>}
      <div className="cluster">
        <button type="submit" className="btn" disabled={busy}>{busy ? "Sending" : "Send the link"}</button>
        <button type="button" className="btn btn-ghost" onClick={() => setOpen(false)}>Cancel</button>
      </div>
    </form>
  );
}
