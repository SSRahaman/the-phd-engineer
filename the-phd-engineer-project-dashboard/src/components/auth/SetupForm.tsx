"use client";
import { useRef, useState, type FormEvent } from "react";
import { Field } from "../ui/Field";
import { useEarlyWords } from "../ui/useEarlyWords";
import { explain, request } from "./api";

type Provider = "google" | "github";
const PROVIDER_NAME: Record<Provider, string> = { google: "Google", github: "GitHub" };

/**
 * The one-time claim of a fresh workspace: whoever completes this form becomes its owner.
 *
 * >>> The setup code is what stands between a stranger who found the address and the workspace.
 * Claiming with Google / GitHub POSTS the code first (`/api/auth/{provider}/start`): the server
 * checks it before leaving for the provider and carries the fact in a signed cookie — so the code
 * is never in a URL (address bar, history, logs).
 * >>> RULE: the password and the code live in this component's state and the request body only.
 */
export function SetupForm({ codeRequired, minPassword, google, github, initialError }: {
  codeRequired: boolean;
  minPassword: number;
  google: boolean;
  github: boolean;
  initialError: string | null;
}) {
  const [setupCode, setSetupCode] = useState("");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState<"" | "password" | Provider>("");
  const [error, setError] = useState(initialError ?? "");
  const [problem, setProblem] = useState<{ field: "code" | "name" | "email" | "password"; text: string } | null>(null);

  const form = useRef<HTMLFormElement>(null), ready = useEarlyWords(form);

  const clear = () => { setError(""); setProblem(null); };
  const codeMissing = (): boolean => {
    if (!codeRequired || setupCode.trim()) return false;
    setProblem({ field: "code", text: "Enter the setup code first." });
    return true;
  };

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    clear();
    if (codeMissing()) return;
    if (!name.trim()) { setProblem({ field: "name", text: "Enter your name." }); return; }
    if (!email.trim()) { setProblem({ field: "email", text: "Enter your email address." }); return; }
    if (password.length < minPassword) { setProblem({ field: "password", text: `Use at least ${minPassword} characters.` }); return; }
    setBusy("password");
    const r = await request("POST", "/api/auth/setup", { setupCode: codeRequired ? setupCode.trim() : undefined, name: name.trim(), email: email.trim(), password });
    if (!r.ok) { setBusy(""); setError(explain(r, "The workspace was not claimed.")); return; }
    // A full navigation: the root layout has to read the new session.
    window.location.assign("/");
  }

  async function withProvider(p: Provider) {
    if (busy) return;
    clear();
    if (codeMissing()) return;
    setBusy(p);
    const r = await request<{ url: string }>("POST", `/api/auth/${p}/start`, { setupCode: codeRequired ? setupCode.trim() : undefined });
    if (!r.ok || !r.data?.url) { setBusy(""); setError(explain(r, `${PROVIDER_NAME[p]} sign-in could not be started.`)); return; }
    window.location.assign(r.data.url);
  }

  const err = (field: "code" | "name" | "email" | "password") => (problem?.field === field ? problem.text : undefined);
  const providers = ([google && "google", github && "github"] as const).filter((p): p is Provider => Boolean(p));

  return (
    <>
      <form ref={form} className="stack" method="post" onSubmit={submit} noValidate>
        {codeRequired && (
          <Field label="Setup code" hint="You got this code together with the address when the dashboard was put online. On the server it is the setting PHD_SETUP_CODE." error={err("code")}>
            <input className="input mono" name="setup-code" autoComplete="one-time-code" autoCapitalize="none" spellCheck={false} autoFocus
              value={setupCode} onChange={(e) => { setSetupCode(e.target.value); clear(); }} />
          </Field>
        )}
        <Field label="Name" error={err("name")}>
          <input className="input" name="name" autoComplete="name" maxLength={80} autoFocus={!codeRequired}
            value={name} onChange={(e) => { setName(e.target.value); clear(); }} />
        </Field>
        <Field label="Email" error={err("email")}>
          <input className="input" type="email" name="email" autoComplete="username" inputMode="email" autoCapitalize="none" spellCheck={false}
            value={email} onChange={(e) => { setEmail(e.target.value); clear(); }} />
        </Field>
        <Field label="Password" hint={`At least ${minPassword} characters.`} error={err("password")}>
          <input className="input" type="password" name="new-password" autoComplete="new-password" maxLength={256}
            value={password} onChange={(e) => { setPassword(e.target.value); clear(); }} />
        </Field>
        {error && <p className="error-text" role="alert">{error}</p>}
        <button type="submit" className="btn btn-primary btn-block" disabled={Boolean(busy) || !ready}>{busy === "password" ? "Creating the account" : "Create owner account"}</button>
      </form>
      {providers.length > 0 && (
        <>
          <div className="or-line">or</div>
          <div className="stack-sm">
            {providers.map((p) => (
              <button key={p} type="button" className="btn btn-block" disabled={Boolean(busy)} onClick={() => void withProvider(p)}>
                {busy === p ? `Opening ${PROVIDER_NAME[p]}` : `Claim with ${PROVIDER_NAME[p]}`}
              </button>
            ))}
          </div>
        </>
      )}
    </>
  );
}
