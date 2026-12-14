import type { ReactNode } from "react";
import { BrandMark } from "../shell/BrandMark";

/**
 * The frame of a page shown BEFORE sign-in (/login, /setup): the mark, a title, the form.
 * Nothing else — no slogan, no description of the product (docs/ui-spec.md §0).
 */
export function AuthFrame({ title, meta, children }: { title: ReactNode; meta?: ReactNode; children: ReactNode }) {
  return (
    <div className="auth">
      <div className="auth-box">
        <div className="auth-brand"><BrandMark /> PhD Engineer</div>
        <div className="panel stack">
          <div className="stack-sm">
            <h1 className="page-title">{title}</h1>
            {meta && <p className="meta">{meta}</p>}
          </div>
          {children}
        </div>
      </div>
    </div>
  );
}
