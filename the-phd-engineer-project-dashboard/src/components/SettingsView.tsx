"use client";
import { Suspense, useState } from "react";
import type { CloudStatus } from "@/lib/cloudStatus";
import { humanBytes, listed, plural } from "@/lib/fmt";
import { AbbrManager } from "./AbbrManager";
import { BackupTab } from "./BackupTab";
import { failure, LONG_MS, refusal, send } from "./board/api";
import { ForgeVault } from "./ForgeVault";
import { ResourcesTab } from "./ResourcesTab";
import { useRuntime } from "./RuntimeProvider";
import { ThemeToggle } from "./ThemeToggle";
import { toast } from "./Toaster";
import { Field } from "./ui/Field";
import { LoadFailed } from "./ui/LoadFailed";
import { PageHeader } from "./ui/PageHeader";
import { RelativeTime } from "./ui/RelativeTime";
import { Spinner } from "./ui/Spinner";
import { StatusDot } from "./ui/StatusDot";
import { Tabs, useTabParam } from "./ui/Tabs";
import { useFetched, type Failed } from "./ui/useFetched";

/*
  Settings — one tab per topic.

  >>> API keys are not here: they are on the Access page, with the people and devices they belong
  to.
  >>> The Cloud tab is for admins. The status request answers 403 for everyone else, so the page
  of a member does not ask and leaves the tab out. The Backup tab is for the owner, and the page knows who that is.
*/

const TABS = [
  { id: "general", label: "General" },
  { id: "git", label: "Git credentials" },
  { id: "files", label: "Files" },
  { id: "backup", label: "Backup" },
  { id: "cloud", label: "Cloud" },
  { id: "resources", label: "Resources" },
  { id: "abbreviations", label: "Abbreviations" },
] as const;
type TabId = (typeof TABS)[number]["id"];

export function SettingsView() {
  // The tabs read the URL (useSearchParams), which needs a Suspense boundary.
  return <Suspense fallback={<PageHeader title="Settings" />}><Tabbed /></Suspense>;
}

function Tabbed() {
  const { user, authRequired } = useRuntime();
  const owner = !authRequired || user?.role === "owner";
  const cloud = useFetched<CloudStatus>(owner ? "/api/cloud/status" : null);   // a member would get a 403 on every visit
  const hidden = !owner || (!cloud.data && (cloud.failed?.status === 403 || cloud.failed?.status === 401));

  const tabs = TABS.filter((t) => (t.id === "cloud" ? !hidden : t.id !== "backup" || owner));
  const [tab, setTab] = useTabParam<TabId>("tab", tabs, "general");
  return (
    <>
      <PageHeader title="Settings">
        <Tabs tabs={tabs} value={tab} onChange={(id) => setTab(id as TabId)} param="tab" idBase="settings" label="Settings sections" />
      </PageHeader>
      <div className="tab-panel" role="tabpanel" id={`settings-panel-${tab}`} aria-labelledby={`settings-tab-${tab}`}>
        {tab === "general" && <General />}
        {tab === "git" && <ForgeVault owner={owner} />}
        {tab === "files" && <Retention owner={owner} />}
        {tab === "backup" && owner && <BackupTab />}
        {tab === "cloud" && !hidden && <CloudPanel status={cloud.data} failed={cloud.failed} onStatus={cloud.setData} />}
        {tab === "resources" && <ResourcesTab />}
        {tab === "abbreviations" && <AbbrManager />}
      </div>
    </>
  );
}

function General() {
  return (
    <section className="panel form-narrow" aria-labelledby="settings-appearance">
      <header className="panel-header"><h2 id="settings-appearance" className="section-title">Appearance</h2></header>
      <Field label="Theme" hint="Kept in this browser.">
        <div><ThemeToggle showLabel /></div>
      </Field>
    </section>
  );
}

/* ── Files: how long things are kept ─────────────────────────────────────────────────────────── */

interface FileSettings { attachmentRetentionDays: number; binRetentionDays: number }
interface FilesAnswer {
  settings: FileSettings;
  /** `skills` is absent on a run saved before the skills library had a clean-up of its own. */
  lastRun: { at: string; attachments: { deleted: number; error?: string }; bin: { purged: number; error?: string }; skills?: { uploads: number; purged: number; files?: number; bytes?: number; error?: string } | null } | null;
}

/** The server takes ten years at most, and keeps the older number when it is given anything else (`days` in lib/attachments.ts). */
const MOST_DAYS = 3650;
const isDays = (typed: string): boolean => /^\d{1,4}$/.test(typed.trim()) && Number(typed) <= MOST_DAYS;

/** A member sees the numbers. The server takes them from an owner only, and said so after everything was filled in. */
function Retention({ owner }: { owner: boolean }) {
  const { data, failed, reload } = useFetched<FilesAnswer>("/api/files/settings");
  const [draft, setDraft] = useState<Partial<{ attachments: string; bin: string }> | null>(null);
  const [busy, setBusy] = useState(false);
  const [checked, setChecked] = useState(false);

  if (!data) return failed ? <LoadFailed what="The file settings" {...failed} /> : <Spinner label="Loading file settings" />;
  const shown = { attachments: String(data.settings.attachmentRetentionDays), bin: String(data.settings.binRetentionDays), ...draft };
  const ran = data.lastRun, skills = ran?.skills;
  const said = (all: (string | false | undefined)[]) => all.filter((x): x is string => Boolean(x));
  const unfinished = said([ran?.attachments?.error && "attachments", ran?.bin?.error && "the Bin", skills?.error && "skills"]);
  // A part that broke off may have removed something and still says 0. What the skills library did is said only when it did
  // something, so the line stays short on an ordinary day.
  const did = ran ? said([
    !(ran.attachments?.error && !ran.attachments.deleted) && `${plural(ran.attachments?.deleted ?? 0, "attachment")} removed`,
    !(ran.bin?.error && !ran.bin.purged) && `${plural(ran.bin?.purged ?? 0, "bin item")} purged`,
    (skills?.uploads ?? 0) > 0 && `${plural(skills!.uploads, "unfinished skill upload")} cleared`,
    (skills?.purged ?? 0) > 0 && `${plural(skills!.purged, "deleted skill")} removed for good`,
    // Absent on a run saved before the clean-up looked at the bucket.
    (skills?.files ?? 0) > 0 && `${plural(skills!.files!, "unused skill file")} removed (${humanBytes(skills!.bytes ?? 0)})`,
  ]) : [];
  // >>> RULE: an empty field is no 0. That is the word for "keep for ever", and nobody chooses it by clearing a field (#card1661).
  const wrong = (days: string) => checked && !isDays(days) ? `Type a whole number from 0 to ${MOST_DAYS}.` : undefined;

  async function save() {
    if (draft === null) return;
    setChecked(true);
    if (!isDays(shown.attachments) || !isDays(shown.bin)) return;
    const was = data!.settings, attachments = Number(shown.attachments), bin = Number(shown.bin);
    setBusy(true);
    // Only what was changed here. Somebody else can have changed the other number since this page was opened (#card1566).
    const reply = await send("PUT", "/api/files/settings", { ...(attachments !== was.attachmentRetentionDays && { attachmentRetentionDays: attachments }), ...(bin !== was.binRetentionDays && { binRetentionDays: bin }) });
    setBusy(false);
    if (reply.status === 403) { toast("Only an owner can change how long files are kept.", "error"); return; }
    if (!reply.ok) { toast(failure("The settings were not saved.", reply), "error"); return; }
    toast("Settings saved.", "success");
    setDraft(null);
    setChecked(false);
    reload();
  }

  return (
    <section className="panel form-narrow" aria-labelledby="settings-retention">
      <header className="panel-header"><h2 id="settings-retention" className="section-title">Retention</h2></header>
      {failed && <LoadFailed what="The file settings" {...failed} />}
      <form className="stack" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <Field label="Unused attachments, days" hint="Pasted files that nothing uses are removed after this long. 0 keeps them." error={wrong(shown.attachments)}>
          <input className="input w-short" disabled={!owner} inputMode="numeric" maxLength={4} value={shown.attachments} onChange={(e) => setDraft({ ...draft, attachments: e.target.value })} />
        </Field>
        <Field label="Bin, days" hint="Deleted things stay restorable this long. 0 keeps them until you empty the bin." error={wrong(shown.bin)}>
          <input className="input w-short" disabled={!owner} inputMode="numeric" maxLength={4} value={shown.bin} onChange={(e) => setDraft({ ...draft, bin: e.target.value })} />
        </Field>
        <div className="cluster">
          {owner ? <button type="submit" className="btn btn-primary" disabled={busy} aria-disabled={draft === null || undefined}>Save</button>
            : <span className="muted">Only an owner can change how long files are kept.</span>}
          {ran && (
            <span className="meta">
              Last clean-up <RelativeTime iso={ran.at} />{did.length > 0 && `: ${did.join(", ")}`}.
              {unfinished.length > 0 && ` The clean-up of ${listed(unfinished)} did not finish and runs again tomorrow.`}
            </span>
          )}
        </div>
      </form>
    </section>
  );
}

/* ── Cloud: is this deployment wired up ──────────────────────────────────────────────────────── */

const TONE = { ok: "ok", warn: "warn", fail: "danger" } as const;
const STATE = { ok: "Working", warn: "Needs attention", fail: "Failing" } as const;

function CloudPanel({ status, failed, onStatus }: { status: CloudStatus | null | undefined; failed: Failed | null; onStatus: (s: CloudStatus) => void }) {
  const [busy, setBusy] = useState(false);

  async function setup() {
    setBusy(true);
    const reply = await send<CloudStatus>("POST", "/api/cloud/setup", undefined, LONG_MS);
    setBusy(false);
    if (!reply.data) { toast(refusal("The folders were not created.", reply), "error"); return; }
    onStatus(reply.data);
  }

  if (!status) return failed ? <LoadFailed what="The cloud setup" {...failed} /> : <Spinner label="Checking the cloud setup" />;
  const empty = status.bucket.folders.some((f) => f.present === false && !f.emptied);

  return (
    <div className="stack">
      {failed && <LoadFailed what="The cloud setup" {...failed} />}
      <section className="panel" aria-labelledby="cloud-checks">
        <header className="panel-header">
          <h2 id="cloud-checks" className="section-title">Checks</h2>
          <span className="meta">{status.mode === "hosted" ? "Hosted" : "Local"}, checked <RelativeTime iso={status.at} /></span>
        </header>
        <ul className="list">
          {status.checks.map((c) => (
            <li key={c.id} className="row is-top">
              <span className="row-main">
                <span className="row-title">{c.label}</span>
                <span className="row-meta">{c.detail}</span>
                {c.fix && <span className="row-meta">{c.fix}</span>}
              </span>
              <span className="row-end"><StatusDot tone={TONE[c.state]} label={STATE[c.state]} /></span>
            </li>
          ))}
        </ul>
      </section>

      <section className="panel" aria-labelledby="cloud-bucket">
        <header className="panel-header">
          <h2 id="cloud-bucket" className="section-title">Bucket folders</h2>
          <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void setup()}>{busy ? "Creating" : "Create folders"}</button>
        </header>
        <div className="stack">
          <dl className="facts">
            <dt>Storage</dt><dd>{status.bucket.backend}</dd>
            <dt>Bucket</dt><dd className="mono">{status.bucket.name ?? "Not set"}</dd>
            {status.bucket.prefix && <><dt>Prefix</dt><dd className="mono">{status.bucket.prefix}</dd></>}
            <dt>Database</dt><dd>{status.database.backend === "sqlite" ? "SQLite, a file on this machine" : status.database.backend === "postgres" ? "PostgreSQL" : status.database.backend}{status.database.emulator ? ", emulator" : ""}</dd>
            {status.database.schema && <><dt>Schema</dt><dd className="mono">{status.database.schema}</dd></>}
            {status.database.file && <><dt>Database file</dt><dd className="mono">{status.database.file}</dd></>}
            {status.database.project && <><dt>Project</dt><dd className="mono">{status.database.project}</dd></>}
            {status.database.databaseId && <><dt>Database id</dt><dd className="mono">{status.database.databaseId}</dd></>}
            {status.database.prefix && <><dt>Collection prefix</dt><dd className="mono">{status.database.prefix}</dd></>}
          </dl>
          {status.bucket.folders.length === 0 ? <p className="muted">This storage has no folder layout.</p> : (
            <table className="table">
              <thead><tr><th>Folder</th><th>Holds</th><th>State</th></tr></thead>
              <tbody>
                {status.bucket.folders.map((f) => (
                  <tr key={f.prefix}>
                    <td data-label="Folder" className="mono">{f.prefix}</td>
                    <td data-label="Holds">{f.holds}</td>
                    <td data-label="State"><StatusDot tone={f.present ? "ok" : "muted"} label={f.present ? "Present" : f.present === null ? "Unknown" : "Empty"} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {empty && <p className="meta">An empty folder appears in the storage by itself with its first file. “Create folders” makes it now.</p>}
        </div>
      </section>

      <section className="panel" aria-labelledby="cloud-indexes">
        <header className="panel-header">
          <h2 id="cloud-indexes" className="section-title">Database indexes</h2>
          <span className="meta">{status.indexes.declared.length} declared, {status.indexes.missing ? `${status.indexes.missing.length} missing` : "not checked"}</span>
        </header>
        <div className="stack">
          {status.indexes.missing && status.indexes.missing.length > 0 && (
            <div className="note note-warn stack-sm">
              {/* The line is not there when the time was over between two of these questions (`unasked` in cloudStatus.ts). */}
              <span>Missing or still being built. {status.checks.find((c) => c.id === "indexes")?.fix ?? "There was no time left to ask for all of them. Press Create folders above. It waits longer, and then this note says what to do."}</span>
              <ul className="mono-list">{status.indexes.missing.map((i) => <li key={i}>{i}</li>)}</ul>
            </div>
          )}
          {status.indexes.declared.length === 0 ? <p className="muted">This database declares no indexes.</p> : (
            <details>
              <summary className="link">Declared indexes ({status.indexes.declared.length})</summary>
              <ul className="mono-list scroll-box">{status.indexes.declared.map((i) => <li key={i}>{i}</li>)}</ul>
            </details>
          )}
        </div>
      </section>
    </div>
  );
}
