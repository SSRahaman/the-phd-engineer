import type { ReactNode } from "react";

/** Nothing here yet: one sentence (`title`), at most one more (`body`), at most one action. */
export function EmptyState({ icon, title, body, action }: {
  icon?: ReactNode;
  title: ReactNode;
  body?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="empty">
      {icon}
      <p className="empty-title">{title}</p>
      {body && <p>{body}</p>}
      {action}
    </div>
  );
}
