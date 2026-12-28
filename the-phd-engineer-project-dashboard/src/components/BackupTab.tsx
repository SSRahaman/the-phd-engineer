"use client";
import { useRef, useState, type FormEvent } from "react";
import { COLLECTION_PLAN, FOLDER_PLAN, TABLE_PLAN } from "@/lib/backup/plan";
import { plural } from "@/lib/fmt";
import { explain, request } from "./auth/api";
import { useRuntime } from "./RuntimeProvider";
import { CopyButton } from "./ui/CopyButton";
import { Field } from "./ui/Field";
import { useEarlyWords } from "./ui/useEarlyWords";

/*
  Settings → Backup, for the owner (#card1351, #card1352): everything in one file, and the credentials in a
  second one behind a passphrase. The rules of both files are in src/lib/backup/README.md.
*/
export function BackupTab() {
  return <div className="stack"><Workspace /><Credentials /></div>;
}

const CHECK = "npm run backup:check -- ";
const PLAN = [TABLE_PLAN, COLLECTION_PLAN, FOLDER_PLAN].flatMap((p) => Object.values(p) as ({ in: string } | { out: string })[]);
const IN = [...new Set(PLAN.flatMap((c) => ("in" in c ? [c.in] : [])))], OUT = [...new Set(PLAN.flatMap((c) => ("out" in c ? [c.out] : [])))];

function Workspace() {
  const { db } = useRuntime();
  const form = useRef<HTMLFormElement>(null);
  const [busy, setBusy] = useState(false);
  const [state, setState] = useState<{ started: true } | { problem: string } | null>(null);

  /*
    >>> WHY it asks first: the browser sends the form itself, so that the file goes to the disk and not through
    this page. A refusal (the sign-in has ended) would then replace the page with a line of code.
  */
  async function start(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true); setState(null);
    const may = await request("GET", "/api/settings/backup");
    if (!may.ok) { setBusy(false); setState({ problem: explain(may, "The download did not start.") }); return; }
    form.current?.submit();   // it does not call this function again
    setState({ started: true });
    // The second click of a double-click would read everything once more, and that is billed.
    setTimeout(() => setBusy(false), 3000);
  }

  return (
    <section className="panel" aria-labelledby="backup-all">
      <header className="panel-header"><h2 id="backup-all" className="section-title">Everything in one file</h2></header>
      <form ref={form} className="stack" method="post" action="/api/settings/backup" onSubmit={start}>
        <dl className="facts">
          <dt>In the file</dt>
          <dd>Projects, boards and cards, notes, documentation, the Drive, Claude sessions, the skills library, the people, the settings and every uploaded file.</dd>
          <dt>Not in it</dt>
          <dd>Passwords, git tokens and the settings that connect this dashboard to Google, GitHub or a storage service. They have their own file below. Browser sign-ins, access tokens and invitations are in neither file: after a restore, people sign in again and computers are connected again.</dd>
          <dt>What for</dt>
          <dd>A copy that is yours, and the way to move to a Mac mini of your own. The setup of the Mac asks for it.</dd>
          <dt>Keep it safe</dt>
          <dd>Anyone who has the file can read all of it, also what was written in Claude sessions. Keep it where only you can open it.</dd>
          <dt>Time</dt>
          <dd>A large dashboard takes some minutes. Leave the browser open until its list of downloads says that the file is finished. If the download fails, delete the file and start again.</dd>
          {db === "firestore" && <><dt>Cost</dt><dd>Each download reads everything once. Google Cloud bills about one read for each card, page, message and other entry.</dd></>}
        </dl>
        <details>
          <summary className="link">The whole list</summary>
          <div className="split">
            <div className="stack-sm"><h3 className="label">In the file</h3><ul className="bullets">{IN.map((t) => <li key={t}>{t}</li>)}</ul></div>
            <div className="stack-sm"><h3 className="label">Left out, and why</h3><ul className="bullets">{OUT.map((t) => <li key={t}>{t}</li>)}</ul></div>
          </div>
        </details>
        {state && "problem" in state && <p className="error-text" role="alert">{state.problem}</p>}
        <div className="cluster">
          <button type="submit" className="btn btn-primary" disabled={busy}>Download backup</button>
          {state && "started" in state && <span className="meta" role="status">The download has started. Your browser&apos;s list of downloads shows how far it is.</span>}
        </div>
        <div className="stack-sm">
          <p className="muted">Check the file before you rely on it. Open Terminal, type <code className="code">cd</code> and a space, drag the folder <code className="code">the-phd-engineer-project-dashboard</code> into the window and press Enter. Then paste this command, drag the file into the window and press Enter.</p>
          <div className="command"><code>{CHECK}</code><CopyButton text={CHECK} name="Copy command" /></div>
        </div>
      </form>
    </section>
  );
}

interface Made { name: string; file: string; holds: { gitSignIns: number; passwords: number; settings: number }; unreadable: string[] }

/**
 * >>> RULE: the passphrase and the file are gone from this page once the file is saved. What stays is its name
 * and how many of each thing it holds.
 * >>> RULE: the two fields have no limit. A browser cuts a pasted text at the limit without a word, and the file
 * would open only with a part of the passphrase. The server says when one is too long.
 */
function Credentials() {
  const [passphrase, setPassphrase] = useState("");
  const [again, setAgain] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<{ field: "first" | "again" | "form"; text: string } | null>(null);
  const [saved, setSaved] = useState<Omit<Made, "file"> | null>(null);
  const form = useRef<HTMLFormElement>(null), ready = useEarlyWords(form);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy || !passphrase) return;
    if (passphrase !== again) { setProblem({ field: "again", text: "The two are not the same." }); return; }
    setBusy(true); setProblem(null); setSaved(null);
    const r = await request<Made>("POST", "/api/settings/backup/credentials", { passphrase });
    setBusy(false);
    if (!r.ok || !r.data) { setProblem({ field: r.code === "weak_passphrase" ? "first" : "form", text: explain(r, "The file was not made.") }); return; }
    const { file, ...rest } = r.data;
    save(rest.name, file);
    setPassphrase(""); setAgain(""); setSaved(rest);
  }

  const err = (field: "first" | "again") => (problem?.field === field ? problem.text : undefined);
  return (
    <section className="panel" aria-labelledby="backup-credentials">
      <header className="panel-header"><h2 id="backup-credentials" className="section-title">Credentials file</h2></header>
      <div className="stack">
        <dl className="facts">
          <dt>In the file</dt>
          <dd>The git sign-ins with their tokens, the passwords (protected, nobody can read them back) and the settings that connect this dashboard to Google, GitHub or a storage service.</dd>
          <dt>What for</dt>
          <dd>With it, a restored dashboard works at once. Without it, people set new passwords and you add the git accounts again.</dd>
          <dt>Keep it safe</dt>
          <dd>The file is locked with your passphrase. Without the passphrase nobody can open it, and nobody can find the passphrase for you. Keep the two in different places.</dd>
        </dl>
        <form ref={form} className="stack form-narrow" method="post" onSubmit={submit} noValidate>
          <Field label="Passphrase" error={err("first")} hint="At least 10 characters. Several words are hard to guess and easy to remember.">
            <input className="input" type="password" name="passphrase" autoComplete="off"
              value={passphrase} onChange={(e) => { setPassphrase(e.target.value); setProblem(null); }} />
          </Field>
          <Field label="Passphrase again" error={err("again")}>
            <input className="input" type="password" name="passphrase-again" autoComplete="off"
              value={again} onChange={(e) => { setAgain(e.target.value); setProblem(null); }} />
          </Field>
          {problem?.field === "form" && <p className="error-text" role="alert">{problem.text}</p>}
          <div className="cluster">
            <button type="submit" className="btn" disabled={busy || !ready} aria-disabled={!passphrase || undefined}>{busy ? "Making the file" : "Download credentials file"}</button>
          </div>
        </form>
        {saved && (
          <div className="note stack-sm" role="status">
            <p><span className="mono">{saved.name}</span> holds {plural(saved.holds.gitSignIns, "git sign-in")}, {plural(saved.holds.passwords, "password")} and {plural(saved.holds.settings, "setting")}. The command above checks this file too, and asks for the passphrase.</p>
            {saved.unreadable.length > 0 && <p>Not in it: {saved.unreadable.join(", ")}. The dashboard cannot open {saved.unreadable.length > 1 ? "these tokens any more. Add the accounts" : "this token any more. Add the account"} again under Git credentials.</p>}
          </div>
        )}
      </div>
    </section>
  );
}

function save(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
