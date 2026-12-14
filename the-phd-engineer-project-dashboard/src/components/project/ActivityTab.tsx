"use client";
import type { LogEntry } from "@/lib/store/types";
import { renderRich } from "@/lib/markdown";
import { useLive } from "@/lib/useLive";
import { EmptyState } from "../ui/EmptyState";
import { RelativeTime } from "../ui/RelativeTime";
import { Spinner } from "../ui/Spinner";
import { useFetched } from "../ui/useFetched";

/*
  Activity — what was asked and what was done on this project, newest first.

  >>> WHY the live feed instead of the old three-second poll: the log route announces every new
  entry on the feed, and the feed sends a `resync` after any reconnect, so the list is both
  current and cheap. A prompt logged from a terminal shows up here without a reload.
*/

const IS_CLAUDE = /^(ai|claude|assistant|bot)$/i;

export function ActivityTab({ projectId }: { projectId: string }) {
  const { data, reload } = useFetched<LogEntry[]>(`/api/projects/${projectId}/log`);
  useLive({ areas: ["log"], projectId }, reload);

  if (data === undefined) return <Spinner label="Loading activity" />;
  const log = data ?? [];
  if (log.length === 0) return <div className="panel"><EmptyState title="Nothing logged yet." body="Prompts and the work done on them appear here as they happen." /></div>;
  return (
    <ol className="list card" aria-live="polite">
      {log.map((e) => {
        const actor = e.actor.trim();
        return (
          <li key={e.id} className="row is-top">
            <div className="row-main">
              <span className="row-meta">
                <span className="log-who">{IS_CLAUDE.test(actor) ? "Claude" : actor === "you" ? "You" : actor}</span>
                <RelativeTime iso={e.createdAt} />
              </span>
              <div className="phd-rich scroll-box" tabIndex={0} dangerouslySetInnerHTML={{ __html: renderRich(e.action) }} />
            </div>
          </li>
        );
      })}
    </ol>
  );
}
