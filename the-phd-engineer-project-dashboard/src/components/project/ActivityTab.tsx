"use client";
import type { LogEntry } from "@/lib/store/types";
import { MarkdownViewer } from "@/components/MarkdownViewer";
import { actorName } from "../board/model";
import { useLive } from "@/lib/useLive";
import { EmptyState } from "../ui/EmptyState";
import { LoadFailed } from "../ui/LoadFailed";
import { RelativeTime } from "../ui/RelativeTime";
import { Spinner } from "../ui/Spinner";
import { useFetched } from "../ui/useFetched";

/*
  Activity — what was asked and what was done on this project, newest first.

  >>> WHY the feed's `resync` instead of the old three-second poll: it comes when the reader comes back
  to the page, so a prompt logged from a terminal is here when they look, and nothing is asked while
  nobody does. With live updates on, the log route also announces each new entry.
*/

const IS_CLAUDE = /^(ai|claude|assistant|bot)$/i;

export function ActivityTab({ projectId }: { projectId: string }) {
  const { data: log, failed, reload } = useFetched<LogEntry[]>(`/api/projects/${projectId}/log`);
  useLive({ areas: ["log"], projectId }, reload);

  return (
    <div className="stack">
      {log === undefined && <Spinner label="Loading activity" />}
      {failed && <LoadFailed what="The activity" {...failed} />}
      {log?.length === 0 && <div className="panel"><EmptyState title="Nothing logged yet." body="Prompts and the work done on them appear here." /></div>}
      {log && log.length > 0 && (
        <ol className="list card" aria-live="polite">
          {log.map((e) => {
            const actor = e.actor.trim();
            return (
              <li key={e.id} className="row is-top">
                <div className="row-main">
                  <span className="row-meta">
                    <span className="log-who">{IS_CLAUDE.test(actor) ? "Claude" : actorName(actor, e.person)}</span>
                    <RelativeTime iso={e.createdAt} />
                  </span>
                  <MarkdownViewer value={e.action} rich className="scroll-box" />
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}
