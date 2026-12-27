import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getStore } from "@/lib/store";
import { getSession } from "@/lib/claude/sessions";
import { lastTurns } from "@/lib/claude/sync";
import { SessionView } from "@/components/sessions/SessionView";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Session" };

/*
  One Claude Code session: its facts and the conversation.

  >>> The page renders the LATEST turns only (a long session has thousands); the view pages
  backwards on request, and forwards when the reader comes back to it.
  >>> WHY the number is not shared with the view: a constant exported from a client module is a
  reference on the server, not its value.
*/
const FIRST_TURNS = 40;

export default async function SessionPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const session = await getSession(id);
  if (!session) notFound();
  const store = await getStore();
  const [marks, project, turns] = await Promise.all([
    store.listClaudeSessionMarks(),
    session.projectId ? store.getProjectInfo(session.projectId) : null,
    lastTurns(id, FIRST_TURNS),
  ]);
  const mark = marks.find((m) => m.sessionId === id);
  return (
    <div className="page">
      <SessionView
        session={{ ...session, name: mark?.name ?? null, starred: mark?.starred ?? false }}
        project={project ? { id: project.id, name: project.name, brandColor: project.brandColor } : null}
        initialTurns={turns}
      />
    </div>
  );
}
