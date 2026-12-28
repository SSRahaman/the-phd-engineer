"use client";
import { useRef, useState, type FormEvent } from "react";
import { plural } from "@/lib/fmt";
import { toast } from "../Toaster";
import { Field } from "../ui/Field";
import { useEarlyWords } from "../ui/useEarlyWords";
import { explain, request } from "../auth/api";

/**
 * Change your own password.
 *
 * >>> The current password is asked for because a browser left open must not be enough to lock
 * its owner out. An account that only ever signed in with Google / GitHub has none: the server
 * then accepts an empty one, and the hint says so (the page cannot see which kind this is).
 * >>> The hidden email field is for password managers: it tells them WHICH saved login the new
 * password belongs to.
 */
export function PasswordTab({ email, minPassword, providers }: { email: string | null; minPassword: number; providers: boolean }) {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<{ field: "current" | "next" | "form"; text: string } | null>(null);
  const form = useRef<HTMLFormElement>(null), ready = useEarlyWords(form);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    if (next.length < minPassword) { setProblem({ field: "next", text: `Use at least ${minPassword} characters.` }); return; }
    setBusy(true); setProblem(null);
    const r = await request<{ endedSessions: number }>("PUT", "/api/access/password", { current, next });
    setBusy(false);
    if (!r.ok) {
      // 403 without a code is the one refusal about the CURRENT password; everything else is about the request.
      setProblem({ field: r.status === 403 && !r.code ? "current" : "form", text: explain(r, "The password was not changed.") });
      return;
    }
    setCurrent(""); setNext("");
    const ended = r.data?.endedSessions ?? 0;
    toast(ended > 0 ? `Password changed. ${plural(ended, "other browser")} signed out.` : "Password changed.", "success");
  }

  const err = (field: "current" | "next") => (problem?.field === field ? problem.text : undefined);
  return (
    <form ref={form} className="card form-card" method="post" onSubmit={submit} noValidate>
      <h2 className="section-title">Password</h2>
      {email && <input className="sr-only" type="email" name="email" autoComplete="username" value={email} readOnly tabIndex={-1} aria-hidden />}
      <Field label="Current password" error={err("current")} hint={providers ? "Leave it empty if you only sign in with Google or GitHub and have not set one." : undefined}>
        <input className="input" type="password" name="current-password" autoComplete="current-password"
          maxLength={256} /* >>> WHY only here: a new one was cut at 256 until 28 December 2026, and the whole one would not match it (#card1796). */
          value={current} onChange={(e) => { setCurrent(e.target.value); setProblem(null); }} />
      </Field>
      <Field label="New password" error={err("next")} hint={`At least ${minPassword} characters. Changing it signs out your other browsers.`}>
        <input className="input" type="password" name="new-password" autoComplete="new-password"
          value={next} onChange={(e) => { setNext(e.target.value); setProblem(null); }} />
      </Field>
      {problem?.field === "form" && <p className="error-text" role="alert">{problem.text}</p>}
      <div className="cluster">
        <button type="submit" className="btn btn-primary" disabled={busy || !ready}>{busy ? "Changing" : "Change password"}</button>
      </div>
    </form>
  );
}
