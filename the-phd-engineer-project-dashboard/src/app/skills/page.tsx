import type { Metadata } from "next";
import Link from "next/link";
import { Search } from "lucide-react";
import { currentPrincipal } from "@/lib/auth/current";
import { viewerOf } from "@/lib/skills/http";
import { listSkills } from "@/lib/skills/service";
import { plural } from "@/lib/fmt";
import { AddSkill } from "@/components/skills/AddSkill";
import { SkillMark, SkillSelection } from "@/components/skills/SkillSelection";
import { PublishButton, RejectButton, RestoreSkill } from "@/components/skills/SkillActions";
import { SkillTemplate } from "@/components/skills/SkillTemplate";
import { UpdatesBanner } from "@/components/skills/UpdatesBanner";
import { changesText, checksSummary, libraryMeta, needsReview, requestChecks, requestSender, skillBadges, skillFacts } from "@/components/skills/skillView";
import { Badge } from "@/components/ui/Badge";
import { EmptyState } from "@/components/ui/EmptyState";
import { LiveRefresh } from "@/components/ui/LiveRefresh";
import { PageHeader } from "@/components/ui/PageHeader";
import { RelativeTime } from "@/components/ui/RelativeTime";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "App global skills" };

/*
  The skills library: every skill kept in the bucket, what is published, and what waits.

  >>> NAMING (owner, 19 Dec 2026): "App global skills" is the owner's name for this library — the
  one place every project's Claude reads skills from, in the object store whether the dashboard
  runs in the cloud or on a Mac. The PAGE says that name; the navigation keeps the short "Skills",
  and nothing stored is renamed (the `skills/…` prefixes, the collections, the routes and the tool
  names stay), because stored data and Claude's tools depend on those. Design §12.

  >>> WHY the filters are plain links and a GET form, not client state: the page is a server
  component that reads the library once per request. A filter in the address can be bookmarked,
  shared and survives a live refresh — and the page works before any script has loaded.
  >>> ONE control says which list this is: "All skills | Update requests | Deleted" (`.subtabs`,
  as links). Before 20 Dec 2026 the three views were reached by a "Review" button in the banner, a
  "Deleted (n)" link at the far end of the toolbar and a "Clear" beside the search, and nothing on
  the page said which one was showing.
  >>> RULE: this page asks the SAME functions the API routes ask (`listSkills` with the viewer's
  rights), so a screen can never show what the API would refuse.
  >>> TWO reads whatever the number of skills: the skill rows and the install rows (counted per
  skill in `listSkills`). Never a read per row.
*/
type Search = { q?: string; tag?: string; show?: string };
const SHOW: Record<string, string> = { waiting: "pending", deleted: "deleted" };

function href(next: Search): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(next)) if (v) q.set(k, v);
  return q.size ? `/skills?${q}` : "/skills";
}

export default async function SkillsPage({ searchParams }: { searchParams: Promise<Search> }) {
  const sp = await searchParams;
  const q = typeof sp.q === "string" ? sp.q.trim() : "";
  const tag = typeof sp.tag === "string" ? sp.tag.trim() : "";
  const show = typeof sp.show === "string" && sp.show in SHOW ? sp.show : "";
  const p = await currentPrincipal();
  const viewer = p ? viewerOf(p) : { canWrite: false, canPublish: false };
  // The banner counts every waiting skill, whatever the list below is filtered to.
  const [list, waiting] = await Promise.all([
    listSkills({ q, tag, state: SHOW[show] }, viewer),
    viewer.canWrite ? listSkills({ state: "pending" }, viewer).then((r) => r.skills) : Promise.resolve([]),
  ]);
  const review = waiting.filter((s) => s.pending && needsReview(s.pending.flags)).length;
  const tags = [...new Set(list.skills.flatMap((s) => s.tags))].sort();
  const searching = Boolean(q || tag);
  const filtered = searching || Boolean(show);
  const deleted = show === "deleted";
  // "Update requests" (?show=waiting): each row is a request to decide, not a skill to browse.
  const requests = show === "waiting";
  // The views of this page. "Update requests" is shown to whoever may see a waiting version, even
  // when none waits (so the place to look is always there); "Deleted" only when something is.
  const views: { id: string; label: string; count: number | null }[] = [{ id: "", label: "All skills", count: list.totals.skills }];
  if (viewer.canWrite) views.push({ id: "waiting", label: "Update requests", count: waiting.length });
  if (list.totals.deleted > 0 || deleted) views.push({ id: "deleted", label: "Deleted", count: list.totals.deleted });

  return (
    <div className="page">
      <LiveRefresh areas={["skills", "devices"]} />
      <PageHeader title="App global skills" meta={list.totals.skills > 0 ? libraryMeta(list.totals, list.limits.quotaBytes) : undefined}
        actions={viewer.canWrite && list.totals.skills > 0 && <><SkillTemplate /><AddSkill owner={viewer.canPublish} /></>}>
        {/* With no skill stored, the empty state below says all of this and more: not twice. */}
        {list.totals.skills > 0 && (
          <p className="page-intro">
            Auto-sync downloads missing skills and published changes to <code>~/.claude/skills</code> on signed-in devices.
            Nothing is uploaded by itself: to send your changes to one skill, run <code>phd skills sync &lt;name&gt;</code>.
            For that command, update phd first on this computer: open <Link href="/connect">Connect</Link>.
            Select skills below or open a skill to change its settings.
          </p>
        )}
      </PageHeader>

      {/* The page's sections, a panel's gap apart (ui-spec: `--s-4` between panels). */}
      <div className="stack">
      {waiting.length > 0 && !deleted && (
        <UpdatesBanner waiting={waiting.length} review={review} canPublish={viewer.canPublish} filtered={requests} />
      )}

      {(list.totals.skills > 0 || filtered || list.totals.deleted > 0) && (
        <div className="toolbar">
          {views.length > 1 && (
            <nav className="subtabs" aria-label="Which skills to show">
              {views.map((v) => (
                <Link key={v.id} className={`subtab${show === v.id ? " is-active" : ""}`} href={href({ show: v.id })} aria-current={show === v.id ? "page" : undefined}>
                  {v.label}{v.count !== null && <span className="count">{v.count}</span>}
                </Link>
              ))}
            </nav>
          )}
          <form action="/skills" method="get" className="input-icon" role="search">
            <Search size={14} aria-hidden />
            <input className="input w-search" type="search" name="q" defaultValue={q} aria-label={requests ? "Search update requests" : "Search skills"} placeholder={requests ? "Search update requests" : "Search skills"} />
            {tag && <input type="hidden" name="tag" value={tag} />}
            {show && <input type="hidden" name="show" value={show} />}
          </form>
          {tag && <Link className="tag" href={href({ q, show })} aria-label={`Stop filtering by ${tag}`}>{tag} ×</Link>}
          {!tag && tags.slice(0, 8).map((t) => <Link key={t} className="tag" href={href({ q, show, tag: t })}>{t}</Link>)}
          {/* Clears the search and stays in the view: the view is the control beside it. */}
          {searching && <Link className="btn btn-sm btn-ghost" href={href({ show })}>Clear search</Link>}
        </div>
      )}

      {list.skills.length === 0 ? (
        <div className="panel">
          {filtered ? (
            <EmptyState
              title={searching ? (requests ? "No update request matches." : "No skill matches.") : deleted ? "No deleted skill can be restored." : "No update request is waiting."}
              body={searching ? "Try another word, or clear the search."
                : deleted ? "A deleted skill is kept for 30 days."
                : viewer.canPublish ? "When Claude or someone on your team sends a new skill or a change to one, it waits here for you. Nothing uses it until you publish it."
                : "A skill or a change you send waits here until the owner publishes it."}
              action={searching ? <Link className="btn" href={href({ show })}>Clear search</Link> : undefined} />
          ) : (
            <EmptyState title="No skill is stored yet."
              body={viewer.canPublish
                ? "A skill is a folder with a SKILL.md and whatever it needs: an index of its topics, the topics, a guide for people new to it, scripts. It is kept in your object store, Claude loads only the part a task needs, and you choose which skills sync to your devices. Claude and your team can send one too: it arrives as an update request, and you publish it."
                : "A skill is a folder with a SKILL.md and whatever it needs: an index of its topics, the topics, a guide for people new to it, scripts. Claude loads only the part a task needs. A skill you send arrives as an update request: nothing uses it until the owner publishes it."}
              action={viewer.canWrite ? <span className="cluster"><AddSkill owner={viewer.canPublish} /><SkillTemplate /></span> : undefined} />
          )}
        </div>
      ) : (
        <SkillSelection key={JSON.stringify([q, tag, show])}
          names={viewer.canPublish && !deleted && !requests ? list.skills.filter(s => s.published).map(s => s.name) : []}>
        <ul className="list card">
          {list.skills.map((s) => {
            /*
              A request row answers what the owner asks before opening it: who sent it, what they
              say changed, how much changed, and how it stands against the standard checks. The
              link goes to the WAITING version (the page then shows it against the published one).
              >>> RULE: "Publish" is offered here only when no check blocks; a version that
              pre-approves tools, defines hooks, runs a command or may hold a secret is published
              from its own page, after it was looked at.
            */
            if (requests && s.pending) {
              const checks = requestChecks(s);
              const verdict = checksSummary(checks);
              return (
                <li key={s.name} className="row row-top">
                  <span className="row-main">
                    <Link className="row-title row-link" href={`/skills/${s.name}?v=${s.pending.seq}`}>{s.title || s.name}</Link>
                    <span className="row-meta">
                      <span className="mono">{s.name}</span>
                      <span>{s.published ? `${s.published.label} → ${s.pending.label}` : `new skill, ${s.pending.label}`}</span>
                      <span>from {requestSender(s.pending)}</span>
                      <span><RelativeTime iso={s.pending.at} /></span>
                      {s.pending.changes && s.published && <span>{changesText(s.pending.changes)}</span>}
                    </span>
                    <span className="row-detail">{s.pending.note ? s.pending.note : <span className="muted">No note says what changed.</span>}</span>
                    <span className="row-detail cluster">
                      <Badge tone={verdict.tone}>{verdict.text}</Badge>
                      {checks.filter((c) => !c.ok).map((c) => <Badge key={c.id} tone={c.blocks ? "danger" : "neutral"}>{c.label}</Badge>)}
                    </span>
                  </span>
                  <span className="row-end">
                    <Link className="btn btn-sm" href={`/skills/${s.name}?v=${s.pending.seq}`}>Review</Link>
                    {viewer.canPublish && <RejectButton name={s.name} seq={s.pending.seq} label={s.pending.label} />}
                    {viewer.canPublish && !needsReview(s.pending.flags) && <PublishButton name={s.name} seq={s.pending.seq} label={s.pending.label} />}
                  </span>
                </li>
              );
            }
            return (
              <li key={s.name} className="row row-top">
                {s.published && <SkillMark name={s.name} />}
                <span className="row-main">
                  {deleted
                    ? <span className="row-title">{s.title || s.name}</span>
                    : <Link className="row-title row-link" href={`/skills/${s.name}`}>{s.title || s.name}</Link>}
                  <span className="row-meta">
                    <span className="mono">{s.name}</span>
                    {skillFacts(s).map((f) => <span key={f}>{f}</span>)}
                    <span>{deleted ? "deleted" : "changed"} <RelativeTime iso={deleted && s.deletedAt ? s.deletedAt : s.updatedAt} /></span>
                  </span>
                  {s.description && <span className="row-detail clamp-2 muted">{s.description}</span>}
                </span>
                <span className="row-end">
                  {deleted
                    ? <RestoreSkill name={s.name} />
                    : skillBadges(s).map((b) => <Badge key={b.text} tone={b.tone}>{b.text}</Badge>)}
                </span>
              </li>
            );
          })}
        </ul>
        </SkillSelection>
      )}
      {list.skills.length > 0 && searching && (
        <p className="meta">{plural(list.skills.length, requests ? "update request" : "skill")} {list.skills.length === 1 ? "matches" : "match"} the search.</p>
      )}
      </div>
    </div>
  );
}
