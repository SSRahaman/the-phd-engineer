import type { ReactNode } from "react";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";

/**
 * THE page header — every page starts with one, inside `<div className="page">`.
 * Optional back link, the title (a plain noun), one muted `meta` line, actions on the right.
 * `children` is what sits under it: a tab bar.
 *
 * ≤ 640px the title takes its own line and the actions wrap below it, the primary one full width.
 */
export function PageHeader({ title, meta, back, actions, children }: {
  title: ReactNode;
  meta?: ReactNode;
  back?: { href: string; label: string };
  actions?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <header className="page-header">
      {back && (
        <Link href={back.href} className="page-back">
          <ArrowLeft size={14} aria-hidden /> <span className="truncate">{back.label}</span>
        </Link>
      )}
      <div className="page-header-main">
        <div className="page-header-text">
          <h1 className="page-title">{title}</h1>
          {meta && <div className="page-header-meta">{meta}</div>}
        </div>
        {actions && <div className="page-header-actions">{actions}</div>}
      </div>
      {children}
    </header>
  );
}
