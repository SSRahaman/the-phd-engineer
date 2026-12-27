"use client";
import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { fmtDate } from "@/lib/fmt";
import { Field } from "../ui/Field";
import { Spinner } from "../ui/Spinner";
import { explain, request } from "./api";

interface Invite { email: string; role: "owner" | "member"; expiresAt: string }

/**
 * Join by invitation link: says who the link is for, asks for a name and a password.
 *
 * >>> WHY the invitation is looked up from the browser (`GET /api/auth/join`) and not while the
 * page renders: that route counts wrong codes per address. Reading the invitation straight from
 * the store here would be a second, uncounted way to test codes.
 * >>> The email is shown read-only with `autocomplete="username"`, so a password manager files
 * the new password under the address the invitation names.
 */
export function JoinForm({ code, minPassword }: { code: string; minPassword: number }) {
  const [invite, setInvite] = useState<Invite | null>(null);
  const [refused, setRefused] = useState("");
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [problem, setProblem] = useState<{ field: "name" | "password"; text: string } | null>(null);
  // Asked once: a second look-up of a wrong code would count twice against the visitor.
  const asked = useRef(false);

  useEffect(() => {
    if (asked.current) return;
    asked.current = true;
    void request<Invite>("GET", `/api/auth/join?code=${encodeURIComponent(code)}`).then((r) => {
      if (r.ok && r.data) setInvite(r.data);
      else setRefused(explain(r, "The invitation could not be checked."));
    });
  }, [code]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setError(""); setProblem(null);
    if (!name.trim()) { setProblem({ field: "name", text: "Enter your name." }); return; }
    if (password.length < minPassword) { setProblem({ field: "password", text: `Use at least ${minPassword} characters.` }); return; }
    setBusy(true);
    const r = await request("POST", "/api/auth/join", { code, name: name.trim(), password });
    if (!r.ok) { setBusy(false); setError(explain(r, "The account was not created.")); return; }
    window.location.assign("/");
  }

  if (refused) {
    return (
      <div className="stack">
        <p className="error-text" role="alert">{refused}</p>
        <Link className="btn" href="/login">Sign in</Link>
      </div>
    );
  }
  if (!invite) return <p className="cluster muted"><Spinner label="Checking the invitation" /> Checking the invitation</p>;

  return (
    <form className="stack" method="post" onSubmit={submit} noValidate>
      <Field label="Email" hint={`Invited as ${invite.role === "owner" ? "an owner" : "a member"}. The link works until ${fmtDate(invite.expiresAt)}.`}>
        <input className="input" type="email" name="email" autoComplete="username" readOnly value={invite.email} />
      </Field>
      <Field label="Name" error={problem?.field === "name" ? problem.text : undefined}>
        <input className="input" name="name" autoComplete="name" maxLength={80} autoFocus
          value={name} onChange={(e) => { setName(e.target.value); setError(""); setProblem(null); }} />
      </Field>
      <Field label="Password" hint={`At least ${minPassword} characters.`} error={problem?.field === "password" ? problem.text : undefined}>
        <input className="input" type="password" name="new-password" autoComplete="new-password" maxLength={256}
          value={password} onChange={(e) => { setPassword(e.target.value); setError(""); setProblem(null); }} />
      </Field>
      {error && <p className="error-text" role="alert">{error}</p>}
      <button type="submit" className="btn btn-primary btn-block" disabled={busy}>{busy ? "Creating the account" : "Join workspace"}</button>
    </form>
  );
}
