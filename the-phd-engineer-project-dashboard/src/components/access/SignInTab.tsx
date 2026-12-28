"use client";
import { useState, type FormEvent } from "react";
import { toast } from "../Toaster";
import { Badge } from "../ui/Badge";
import { CopyButton } from "../ui/CopyButton";
import { Field } from "../ui/Field";
import { keepFocus } from "../ui/keepFocus";
import { explain, request } from "../auth/api";
import { Section } from "./Section";
import type { SignInAnswer, SignInMethodRow } from "./types";
import { useAccessList } from "./useAccessList";

/**
 * How people sign in (owners only): which ways in are on, several browsers at once or one, and how
 * long a browser sign-in lasts.
 *
 * >>> The switch that would lock you out is disabled here and says why, but the SERVER is what
 * refuses it (409 `lockout`), so a stale page or a second owner changing things at the same time
 * cannot lock anyone out; its sentence is shown as it is.
 * >>> A provider that is not set up cannot be switched on from here: its client secret belongs in
 * the deploy's secret store, never in this app. The row says how to set it up, with the redirect
 * address to register.
 */
export function SignInTab() {
  const { data, failed, loaded, reload } = useAccessList<SignInAnswer>("/api/access/sign-in");
  const [failure, setFailure] = useState("");
  const [busy, setBusy] = useState("");

  async function put(body: unknown, done: string, what: string, key: string): Promise<boolean> {
    if (busy) return false;
    setBusy(key);
    const r = await request<SignInAnswer>("PUT", "/api/access/sign-in", body);
    setBusy("");
    if (!r.ok) { setFailure(explain(r, what)); return false; }
    setFailure("");
    toast(done, "success");
    reload();
    return true;
  }

  const methods = data?.methods ?? [];
  // The ways in that would still be on, and usable by you, if `m` were switched off.
  const lastOfYours = (m: SignInMethodRow) => m.on && m.yours && !methods.some((o) => o.id !== m.id && o.on && o.yours);
  const lastOne = (m: SignInMethodRow) => m.on && !methods.some((o) => o.id !== m.id && o.on);

  function toggle(m: SignInMethodRow, on: boolean) {
    void put({ methods: { [m.id]: on } },
      on ? `${m.label} sign-in is on.` : `${m.label} sign-in is off. Browsers already signed in with it stay signed in.`,
      "The setting was not changed.", m.id);
  }

  return (
    <div className="stack-lg">
      <Section title="Ways to sign in" what="The ways to sign in" loaded={loaded} failed={failed} failure={failure} isEmpty={!data}
        empty={<p className="muted">The sign-in settings could not be read.</p>}>
        {data?.fallback && (
          <p className="note note-warn">None of the ways in that are switched on is set up any more, so email and password is on until one is.</p>
        )}
        <ul className="list">
          {methods.map((m) => {
            const why = !(m.configured && m.switchedOn) ? null
              : lastOne(m) ? "At least one way of signing in must stay on."
              : lastOfYours(m) ? "This is the last way in that you use. Keep it on, or first sign in once with another one."
              : null;
            return (
              <li key={m.id} className="row is-top">
                <span className="row-main">
                  <span className="row-title cluster">
                    {m.label}
                    {m.on ? <Badge tone="ok">On</Badge> : m.configured ? <Badge>Off</Badge> : <Badge tone="warn">Not set up</Badge>}
                    {m.yours && <Badge>You use this</Badge>}
                  </span>
                  {m.configured ? (
                    <label className="check-line">
                      <input type="checkbox" checked={m.switchedOn} disabled={busy !== "" || Boolean(why)}
                        onChange={(e) => toggle(m, e.target.checked)} />
                      People can sign in with {m.id === "password" ? "an email and a password" : m.label}
                    </label>
                  ) : (
                    <span className="stack-sm">
                      <span className="row-meta">{m.setUp}</span>
                      {m.redirectUri && (
                        <span className="secret"><code>{m.redirectUri}</code><CopyButton text={m.redirectUri} label="Copy redirect address" /></span>
                      )}
                      <span className="row-meta">{m.switchedOn ? "It is on as soon as it is set up." : "It stays off once set up, until you switch it on here."}</span>
                    </span>
                  )}
                  {why && <span className="hint">{why}</span>}
                </span>
              </li>
            );
          })}
        </ul>
        <p className="hint">Switching a way off stops new sign-ins with it. Browsers already signed in stay signed in; sign a person out under People. Devices signed in with <code className="code">phd login</code>, API tokens and connected apps are not affected.</p>
      </Section>
      {data && <SessionRules data={data} busy={busy !== ""} onSave={put} />}
    </div>
  );
}

function SessionRules({ data, busy, onSave }: { data: SignInAnswer; busy: boolean; onSave: (body: unknown, done: string, what: string, key: string) => Promise<boolean> }) {
  const s = data.settings;
  const b = data.bounds;
  // Only the fields that were touched. This page reads again when the reader comes back to it, and the others then show what is stored.
  const [draft, setDraft] = useState<Partial<{ several: boolean; limit: string; days: string }> | null>(null);
  const shown = { several: s.multipleSessions, limit: s.maxSessions === null ? "" : String(s.maxSessions), days: String(s.sessionDays), ...draft };
  const limit = shown.limit.trim() === "" ? null : Number(shown.limit);
  const days = Number(shown.days);
  const limitBad = shown.several && limit !== null && !(Number.isInteger(limit) && limit >= b.maxSessions.min && limit <= b.maxSessions.max);
  const daysBad = !(Number.isInteger(days) && days >= b.sessionDays.min && days <= b.sessionDays.max);

  async function save(e: FormEvent) {
    e.preventDefault();
    if (limitBad || daysBad || draft === null) return;
    // Only what was changed here. Another owner can have changed the rest since this page was opened (#card1566).
    const changed = {
      ...(shown.several !== s.multipleSessions && { multipleSessions: shown.several }),
      ...(shown.several && limit !== s.maxSessions && { maxSessions: limit }),
      ...(days !== s.sessionDays && { sessionDays: days }),
    };
    const ok = !Object.keys(changed).length || await onSave(changed, "Saved. It applies from the next sign-in.", "The settings were not saved.", "sessions");
    if (ok) setDraft(null);
  }

  return (
    <section className="panel form-narrow" aria-labelledby="signin-browsers">
      <header className="panel-header"><h2 id="signin-browsers" className="section-title">Browsers per person</h2></header>
      <form className="stack" onSubmit={save} noValidate>
        <label className="check-line">
          <input type="checkbox" checked={shown.several} disabled={busy} onChange={(e) => setDraft({ ...draft, several: e.target.checked })} />
          A person may be signed in on several browsers at once
        </label>
        {shown.several ? (
          <Field label="At most, browsers" hint={`Empty for no limit, or ${b.maxSessions.min} to ${b.maxSessions.max}. Over it, a new sign-in signs that person out of the browser they used least recently.`}
            error={limitBad ? `Enter a whole number from ${b.maxSessions.min} to ${b.maxSessions.max}, or leave it empty.` : undefined}>
            <input className="input w-short" type="number" min={b.maxSessions.min} max={b.maxSessions.max} inputMode="numeric" placeholder="No limit" value={shown.limit} disabled={busy}
              onChange={(e) => setDraft({ ...draft, limit: e.target.value })} />
          </Field>
        ) : (
          <p className="hint">Signing in on one browser signs that person out of every other browser, and tells them so.</p>
        )}
        <Field label="A sign-in lasts, days" hint={`${b.sessionDays.min} to ${b.sessionDays.max}, counted from when the person signed in. A shorter time also signs out browsers that signed in longer ago.`}
          error={daysBad ? `Enter a whole number of days from ${b.sessionDays.min} to ${b.sessionDays.max}.` : undefined}>
          <input className="input w-short" type="number" min={b.sessionDays.min} max={b.sessionDays.max} inputMode="numeric" value={shown.days} disabled={busy}
            onChange={(e) => setDraft({ ...draft, days: e.target.value })} />
        </Field>
        <p className="hint">Devices signed in with <code className="code">phd login</code> and API tokens have their own lifetimes and are never signed out by these limits.</p>
        <div className="cluster">
          <button type="submit" className="btn btn-primary" disabled={busy || limitBad || daysBad} aria-disabled={draft === null || undefined}>Save</button>
          {draft !== null && <button type="button" className="btn" disabled={busy} onClick={(e) => { keepFocus(e.currentTarget); setDraft(null); }}>Cancel</button>}
        </div>
      </form>
    </section>
  );
}
