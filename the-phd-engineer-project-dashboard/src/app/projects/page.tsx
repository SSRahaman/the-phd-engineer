import { canAssignAccounts } from "./permissions";
import type { Metadata } from "next";
import { getStore } from "@/lib/store";
import { frameworkLabel } from "@/lib/frameworks";
import { plural } from "@/lib/fmt";
import { withoutSecrets } from "@/lib/repoUrl";
import { NewProject } from "@/components/NewProject";
import { ProjectRow } from "@/components/ProjectRow";
import { EmptyState } from "@/components/ui/EmptyState";
import { LiveRefresh } from "@/components/ui/LiveRefresh";
import { PageHeader } from "@/components/ui/PageHeader";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Projects" };

/*
  Every project, most recently changed first.

  >>> ONE read. The rows show what the project list already carries (name, ref, what it is built
  on, where its repository is, when it last changed). Open-card counts live on Home and on the
  project itself: fetching a board per row here would grow with the number of projects.
*/

/** "github.com/acme/checkout" from a repository URL — the part a person recognises. */
function repoName(url: string | null): string | null {
  if (!url) return null;
  const m = url.trim().replace(/\.git$/, "").match(/^(?:https?:\/\/|git@|ssh:\/\/git@)?([^/:]+)[/:](.+)$/);
  return m ? `${m[1]}/${m[2]}` : url;
}

export default async function ProjectsPage() {
  const admin = await canAssignAccounts();
  const projects = (await (await getStore()).listProjects()).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return (
    <div className="page">
      <LiveRefresh areas={["projects"]} />
      <PageHeader title="Projects" meta={projects.length > 0 ? plural(projects.length, "project") : undefined} actions={<NewProject admin={admin} />} />
      {projects.length === 0 ? (
        <div className="panel">
          <EmptyState title="No projects yet." body="A project gets its own board. Create one, then connect a device so Claude can work on it." action={<NewProject admin={admin} />} />
        </div>
      ) : (
        <ul className="list card">
          {projects.map((p) => (
            <ProjectRow key={p.id} project={{
              id: p.id, name: p.name, projectRef: p.ref, brandColor: p.brandColor,
              framework: frameworkLabel(p.framework), repo: repoName(withoutSecrets(p.repoUrl)), updatedAt: p.updatedAt,
            }} />
          ))}
        </ul>
      )}
    </div>
  );
}
