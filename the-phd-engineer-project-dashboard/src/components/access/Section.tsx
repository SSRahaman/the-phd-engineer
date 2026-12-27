import { useId, type ReactNode } from "react";
import { LoadFailed } from "../ui/LoadFailed";
import { Spinner } from "../ui/Spinner";
import type { Failed } from "../ui/useFetched";

/**
 * One list on the Access page: a panel with a title, at most one action, and the list — or what
 * stands in for it while it loads, when it could not be read, and when it is empty.
 * `failure` is the last action that did not go through; it sits above the panel so it is read
 * before the list it concerns.
 */
export function Section({ title, what, action, loaded, failed, failure, isEmpty, empty, children }: {
  title: string;
  /** The list with its article, for the message that it could not be read: "The invitations". */
  what: string;
  action?: ReactNode;
  loaded: boolean;
  /** From `useAccessList`. */
  failed: Failed | null;
  failure?: string;
  isEmpty: boolean;
  empty: ReactNode;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <div className="stack-sm">
      {failure && <p className="error-text" role="alert">{failure}</p>}
      {failed?.stale && <LoadFailed what={what} {...failed} />}
      <section className="panel" aria-labelledby={id}>
        <div className="panel-header">
          <h2 id={id} className="section-title">{title}</h2>
          {action}
        </div>
        {!loaded ? <p className="cluster muted"><Spinner /> Loading</p>
          : failed && !failed.stale ? <LoadFailed what={what} line {...failed} />
          : isEmpty ? empty
          : children}
      </section>
    </div>
  );
}
