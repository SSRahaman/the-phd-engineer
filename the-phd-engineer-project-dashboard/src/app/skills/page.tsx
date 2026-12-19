import type { Metadata } from "next";
import Link from "next/link";
import { Search } from "lucide-react";
import { currentPrincipal } from "@/lib/auth/current";
import { viewerOf } from "@/lib/skills/http";
import { listSkills } from "@/lib/skills/service";
import { plural } from "@/lib/fmt";
import { AddSkill } from "@/components/skills/AddSkill";
import { RestoreSkill } from "@/components/skills/SkillActions";
import { SkillTemplate } from "@/components/skills/SkillTemplate";
import { UpdatesBanner } from "@/components/skills/UpdatesBanner";
import { libraryMeta, needsReview, skillBadges, skillFacts } from "@/components/skills/skillView";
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
  const filtered = Boolean(q || tag || show);
  const deleted = show === "deleted";

  return (
    <div className="page">
      <LiveRefresh areas={["skills", "devices"]} />
      <PageHeader title="App global skills" meta={list.totals.skills > 0 ? libraryMeta(list.totals, list.limits.quotaBytes) : undefined}
        actions={viewer.canWrite && list.totals.skills > 0 && <><SkillTemplate /><AddSkill /></>}>
        {/* With no skill stored, the empty state below says all of this and more: not twice. */}
        {list.totals.skills > 0 && (
          <p className="page-intro">
            The skills every project shares, kept in this dashboard&apos;s object store. Claude reads only the part a task needs; in a
            project&apos;s prompt, type <span className="mono">{"//"}</span> to name one. A large skill reads best with an <span className="mono">index.md</span> of its
            topics: start from the template.
          </p>
        )}
      </PageHeader>

      {waiting.length > 0 && !deleted && (
        <UpdatesBanner waiting={waiting.length} review={review} canPublish={viewer.canPublish} filtered={show === "waiting"} />
      )}

      {(list.totals.skills > 0 || filtered || list.totals.deleted > 0) && (
        <div className="toolbar">
          <form action="/skills" method="get" className="input-icon" role="search">
            <Search size={14} aria-hidden />
            <input className="input w-search" type="search" name="q" defaultValue={q} aria-label="Search skills" placeholder="Search skills" />
            {tag && <input type="hidden" name="tag" value={tag} />}
            {show && <input type="hidden" name="show" value={show} />}
          </form>
          {tag && <Link className="tag" href={href({ q, show })} aria-label={`Stop filtering by ${tag}`}>{tag} ×</Link>}
          {!tag && tags.slice(0, 8).map((t) => <Link key={t} className="tag" href={href({ q, show, tag: t })}>{t}</Link>)}
          {filtered && <Link className="btn btn-sm btn-ghost" href="/skills">Clear</Link>}
          {list.totals.deleted > 0 && !deleted && <Link className="btn btn-sm btn-ghost push-end" href="/skills?show=deleted">Deleted ({list.totals.deleted})</Link>}
        </div>
      )}

      {list.skills.length === 0 ? (
        <div className="panel">
          {filtered ? (
            <EmptyState title={deleted ? "No deleted skill can be restored." : "No skill matches."}
              body={deleted ? "A deleted skill is kept for 30 days." : "Try another word, or clear the filter."}
              action={<Link className="btn" href="/skills">Show all skills</Link>} />
          ) : (
            <EmptyState title="No skill is stored yet."
              body="A skill is a folder with a SKILL.md and whatever it needs: an index of its topics, the topics, a guide for people new to it, scripts. It is kept in your object store, Claude loads only the part a task needs, and every linked device stays on the version you published. Claude can write one for you too: it proposes, and you publish."
              action={viewer.canWrite ? <span className="cluster"><AddSkill /><SkillTemplate /></span> : undefined} />
          )}
        </div>
      ) : (
        <ul className="list card">
          {list.skills.map((s) => (
            <li key={s.name} className="row row-top">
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
          ))}
        </ul>
      )}
      {list.skills.length > 0 && filtered && !deleted && (
        <p className="meta">{plural(list.skills.length, "skill")} shown of {list.totals.skills}.</p>
      )}
    </div>
  );
}
