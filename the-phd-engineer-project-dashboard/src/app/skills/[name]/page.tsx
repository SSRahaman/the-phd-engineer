import { FullScreenReader } from "@/components/MarkdownViewer";
import type { Metadata } from "next";
import { Fragment } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Check, Download, TriangleAlert } from "lucide-react";
import { currentPrincipal } from "@/lib/auth/current";
import { SKILL_FLAGS, SkillError, standardChecks } from "@/lib/skills/contract";
import { viewerOf } from "@/lib/skills/http";
import { skillDiff } from "@/lib/skills/read";
import { skillDetail } from "@/lib/skills/service";
import { humanBytes, plural } from "@/lib/fmt";
import { AddSkill } from "@/components/skills/AddSkill";
import { FileBrowser, type Compare } from "@/components/skills/FileBrowser";
import { PublishButton, RejectButton, SkillSettings } from "@/components/skills/SkillActions";
import { changesText, checksSummary, fileHref, needsReview, requestSender, skillBadges, skillMdHtml, versionBadge } from "@/components/skills/skillView";
import { Badge } from "@/components/ui/Badge";
import { EmptyState } from "@/components/ui/EmptyState";
import { LiveRefresh } from "@/components/ui/LiveRefresh";
import { PageHeader } from "@/components/ui/PageHeader";
import { RelativeTime } from "@/components/ui/RelativeTime";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ name: string }>; searchParams: Promise<{ v?: string }> };

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  return { title: (await params).name };
}

/*
  One skill: what it says, what is in it, its versions, and who has it.

  >>> RULE: the page shows ONE version at a time — the published one, or the one named by `?v=`.
  A waiting version is read here BEFORE it is published: its SKILL.md, its files, its flags. That
  is the whole point of "waiting": nothing follows a version until the owner has seen it.
  >>> RULE: same functions as the API (`skillDetail` with this viewer's rights). A read-only viewer
  is shown the published version and nothing about what waits.
  >>> A file is offered as a download and is never run by the page: the file route serves it as an
  attachment with `nosniff` and a sandbox policy (src/app/api/skills/[name]/file/route.ts).
*/

export default async function SkillPage({ params, searchParams }: Params) {
  const { name } = await params;
  const wanted = Number((await searchParams).v);
  const p = await currentPrincipal();
  const viewer = p ? viewerOf(p) : { canWrite: false, canPublish: false };
  const detail = await skillDetail(decodeURIComponent(name), Number.isInteger(wanted) && wanted > 0 ? wanted : undefined, viewer)
    .catch((e: unknown) => { if (e instanceof SkillError && e.status === 404) return null; throw e; });
  if (!detail || !detail.shown) notFound();

  const { skill, shown, versions, files, installs } = detail;
  const version = versions.find((v) => v.seq === shown.seq);
  const pending = skill.pending ? versions.find((v) => v.seq === skill.pending!.seq) : undefined;
  const live = skill.published?.seq === shown.seq;
  const here = `/skills/${skill.name}`;
  const zip = `/api/skills/${encodeURIComponent(skill.name)}/package.zip?seq=${shown.seq}`;
  const html = skillMdHtml(detail.skillMd);
  // The standard checks, shown for a version that is waiting (the reviewer decides on them).
  const checks = version && version.state === "pending" ? standardChecks(version, !skill.published) : [];
  const verdict = checksSummary(checks);
  // A version that is not the published one is shown AGAINST the published one: what a reviewer
  // needs is what would change for Claude and the devices. Same function as GET …/diff.
  // >>> WHY a failed comparison does not fail the page: the files themselves can still be read,
  // and the page says the comparison is missing instead of showing an unmarked tree as "no change".
  const base = skill.published && skill.published.seq !== shown.seq ? skill.published : null;
  const compare: Compare | null = base
    ? await skillDiff(skill.name, base.seq, shown.seq, viewer).then(
      (d) => ({ from: base.seq, fromLabel: base.label, changes: { added: d.added, changed: d.changed, removed: d.removed }, truncated: d.truncated }),
      () => null,
    )
    : null;

  return (
    <div className="page">
      <LiveRefresh areas={["skills", "devices"]} />
      <PageHeader title={skill.title || skill.name} back={{ href: "/skills", label: "App global skills" }}
        meta={<><span className="mono">{skill.name}</span> · {shown.label} · {plural(files.length, "file")} · {humanBytes(version?.bytes ?? skill.bytes)}</>}
        actions={<>
          <a className="btn" href={zip}><Download size={14} aria-hidden /> Download .zip</a>
          {viewer.canWrite && <AddSkill into={skill.name} label={viewer.canPublish ? "New version" : "Request an update"} className="btn" owner={viewer.canPublish} />}
        </>}>
        <div className="cluster">{skillBadges(skill).map((b) => <Badge key={b.text} tone={b.tone}>{b.text}</Badge>)}</div>
      </PageHeader>

      {/* The page's sections, a panel's gap apart (ui-spec: `--s-4` between panels). */}
      <div className="stack">
      {pending && pending.seq !== shown.seq && (
        <div className="notice notice-accent notice-action" role="status">
          <span>
            <strong>{pending.label} is waiting to be published.</strong>{" "}
            Sent by {requestSender({ by: pending.createdBy, from: pending.by })} <RelativeTime iso={pending.createdAt} />: {changesText(pending.changes)}.
            {needsReview(pending.flags) && " It needs a look first."}
            {pending.note && ` What changed: ${pending.note}`}
          </span>
          <Link className="btn btn-sm" href={`${here}?v=${pending.seq}`}>Look at it</Link>
          {detail.canPublish && !needsReview(pending.flags) && <PublishButton name={skill.name} seq={pending.seq} label={pending.label} primary />}
        </div>
      )}

      {!live && version && (
        <div className="notice notice-action" role="status">
          <span>
            <strong>This is {shown.label}, which is not published.</strong>{" "}
            {version.state === "pending" ? `An update request from ${requestSender({ by: version.createdBy, from: version.by })}. Claude and the devices do not get it until ${detail.canPublish ? "you publish it" : "the owner publishes it"}.` : `It was ${version.state === "rejected" ? "rejected" : "replaced by a later version"}.`}
            {version.state === "pending" && version.note && ` What changed: ${version.note}`}
          </span>
          {skill.published && <Link className="btn btn-sm" href={here}>Show {skill.published.label}</Link>}
          {detail.canPublish && version.state === "pending" && <RejectButton name={skill.name} seq={version.seq} label={version.label} />}
          {detail.canPublish && <PublishButton name={skill.name} seq={version.seq} label={version.label} back={version.state !== "pending"} primary={version.state === "pending"} />}
        </div>
      )}

      {/*
        What this version was checked against when it arrived, each line passed or to look at.
        >>> WHY every line and not only the failures: with only the failures shown, a version with
        none shows nothing, and "nothing" reads as "nothing was checked".
      */}
      {checks.length > 0 && (
        <section className="panel" aria-labelledby="skill-checks">
          <div className="panel-header">
            <h2 id="skill-checks" className="section-title">Standard checks</h2>
            <Badge tone={verdict.tone}>{verdict.text}</Badge>
          </div>
          <dl className="facts">
            {checks.map((c) => (
              <Fragment key={c.id}>
                <dt className={`fact-mark${c.ok ? "" : c.blocks ? " is-block" : " is-look"}`}>
                  {c.ok ? <Check size={14} aria-hidden /> : <TriangleAlert size={14} aria-hidden />}
                  {c.label}<span className="sr-only">{c.ok ? " (passed)" : c.blocks ? " (look at this before publishing)" : " (to look at)"}</span>
                </dt>
                <dd>{c.text}</dd>
              </Fragment>
            ))}
          </dl>
          {version && version.flagPaths.length > 0 && (
            <>
              <p className="meta">The files behind &quot;Secrets&quot; and &quot;Scripts&quot;:</p>
              <ul className="mono-list">{version.flagPaths.map((path) => <li key={path}>{path}</li>)}</ul>
            </>
          )}
        </section>
      )}

      <section className="panel" aria-label="SKILL.md">
        <div className="panel-header"><h2 className="section-title">SKILL.md</h2><a href={fileHref(skill.name, "SKILL.md", shown.seq)}>Download</a></div>
        {skill.description && <p className="muted">{version?.description || skill.description}</p>}
        {html ? <FullScreenReader title="SKILL.md"><div className="phd-rich" dangerouslySetInnerHTML={{ __html: html }} /></FullScreenReader> : <p className="meta">SKILL.md has no text below its header.</p>}
      </section>

      <section className="panel" aria-label="Use it">
        <div className="panel-header"><h2 className="section-title">Use it</h2><Link href="/connect">Connect Claude</Link></div>
        <dl className="facts">
          <dt>In Claude</dt>
          <dd>Once Claude is connected to this dashboard, ask for the skill by name. Claude reads <span className="mono">SKILL.md</span> first and opens the other files only when the task needs them, so a large skill costs nothing until it is used.</dd>
          <dt>Sync this skill</dt>
          <dd><code>phd skills sync {skill.name}</code> gets the newer version, or sends your changes for the owner to publish. If both sides changed, it stops and lists the files. Update phd first on this computer: open <Link href="/connect">Connect</Link>.</dd>
          <dt>Download manually</dt>
          <dd><code>phd skills install {skill.name} --full</code></dd>
          <dt>Upload manually</dt>
          <dd><code>phd skills push ~/.claude/skills/{skill.name}</code> sends your changes for review.</dd>
          <dt>Auto-sync</dt>
          <dd>{skill.autoInstall ? "Enabled" : "Off"} · Run <code>phd skills sync</code> to download the selected global skills now. <code>phd skills status</code> shows skipped edits. Project folders stay separate.</dd>
          <dt>In claude.ai</dt>
          <dd>Download the .zip above and add it under Skills in Claude&apos;s settings.</dd>
        </dl>
      </section>

      <section className="panel" id="files" aria-label="Files">
        <div className="panel-header">
          <h2 className="section-title">Files</h2>
          <span className="meta">
            {plural(files.length, "file")} in {shown.label}
            {compare && `. Against ${compare.fromLabel}: ${changesText({ added: compare.changes.added.length, changed: compare.changes.changed.length, removed: compare.changes.removed.length })}`}
          </span>
        </div>
        {base && !compare && <p className="notice">The comparison with {base.label} could not be made just now, so no file is marked as changed. Reload the page to try again.</p>}
        <FileBrowser key={shown.seq} name={skill.name} seq={shown.seq} label={shown.label} compare={compare}
          files={files.map((f) => ({ path: f.path, size: f.size }))} />
      </section>

      {viewer.canWrite && (
        <section className="panel" aria-label="Versions">
          <div className="panel-header"><h2 className="section-title">Versions</h2><span className="meta">{plural(versions.length, "version")}</span></div>
          <ul className="list">
            {versions.map((v) => {
              const b = versionBadge(v);
              return (
                <li key={v.seq} className="row row-top">
                  <span className="row-main">
                    <Link className="row-title row-link" href={v.seq === skill.published?.seq ? here : `${here}?v=${v.seq}`}>{v.label}</Link>
                    <span className="row-meta">
                      <span>{requestSender({ by: v.createdBy, from: v.by })}</span>
                      <span><RelativeTime iso={v.createdAt} /></span>
                      <span>{changesText(v.changes)}</span>
                      <span>{humanBytes(v.bytes)}</span>
                    </span>
                    {v.note && <span className="row-detail muted">{v.note}</span>}
                    {v.flags.length > 0 && <span className="row-detail cluster">{v.flags.map((f) => <Badge key={f} tone={SKILL_FLAGS[f].blocks ? "danger" : "neutral"}>{SKILL_FLAGS[f].label}</Badge>)}</span>}
                  </span>
                  <span className="row-end">
                    <Badge tone={b.tone}>{b.text}</Badge>
                    {detail.canPublish && v.state === "pending" && <RejectButton name={skill.name} seq={v.seq} label={v.label} />}
                    {detail.canPublish && v.state !== "published" && (!needsReview(v.flags) || v.seq === shown.seq) && <PublishButton name={skill.name} seq={v.seq} label={v.label} back={v.state !== "pending"} />}
                  </span>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      <section className="panel" aria-label="Devices">
        <div className="panel-header"><h2 className="section-title">Devices</h2><Link href="/devices">All devices</Link></div>
        {installs.length === 0 ? (
          <EmptyState title="No device has installed it." body="Claude can still use it through the connector. Nothing has to be installed for that." />
        ) : (
          <ul className="list">
            {installs.map((i) => (
              <li key={`${i.deviceId}.${i.scope}`} className="row">
                <span className="row-main">
                  <Link className="row-title row-link" href="/devices">{i.deviceName}</Link>
                  <span className="row-meta"><span>{i.label}</span><span>{i.scope === "user" ? "for every project" : "for one project"}</span>{i.lite && <span>small files only</span>}<span><RelativeTime iso={i.at} /></span></span>
                </span>
                <span className="row-end">{i.behind ? <Badge tone="warn">Behind</Badge> : <Badge tone="ok">Up to date</Badge>}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {detail.canPublish && (
        <section className="panel" aria-label="Settings">
          <div className="panel-header"><h2 className="section-title">Settings</h2></div>
          <SkillSettings name={skill.name} tags={skill.tags} autoInstall={skill.autoInstall} />
        </section>
      )}
      </div>
    </div>
  );
}
