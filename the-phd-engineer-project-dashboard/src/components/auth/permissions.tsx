import type { ReactNode } from "react";

/*
  What a permission means, in the words a person is shown before they grant it — and the short
  name used in a list. One file, so the consent screen, the device approval and the Access page
  never describe the same permission two ways.
*/

export type Permission = "read" | "write" | "admin";

export const PERMISSION_WORDS: Record<Permission, string> = {
  read: "See projects, boards, logs and sessions",
  write: "Add and change cards, logs, memory and docs",
  admin: "Manage people, tokens and workspace settings",
};

const ORDER: readonly Permission[] = ["read", "write", "admin"];

/** The widest permission in a (closed) list, as the name a row shows: "Read", "Read and write", "Admin". */
export function permissionLabel(scopes: readonly string[]): string {
  if (scopes.includes("admin")) return "Admin";
  if (scopes.includes("write")) return "Read and write";
  if (scopes.includes("read")) return "Read";
  return "No access";
}

/**
 * What a program asked for, split by what the person deciding can actually hand over.
 * >>> RULE: nobody can grant more than they hold. The server caps the grant the same way
 * (`capScopes`); this only says so BEFORE the person answers, instead of after.
 */
export function splitPermissions(asked: readonly string[], mine: readonly string[]): { granted: Permission[]; dropped: Permission[] } {
  const wanted = ORDER.filter((p) => asked.includes(p));
  return { granted: wanted.filter((p) => mine.includes(p)), dropped: wanted.filter((p) => !mine.includes(p)) };
}

/** The permissions a program will get, one plain line each, and a sentence for any that were dropped. */
export function PermissionList({ asked, mine, role }: { asked: readonly string[]; mine: readonly string[]; role: string | null }): ReactNode {
  const { granted, dropped } = splitPermissions(asked, mine);
  return (
    <div className="stack-sm">
      {granted.length > 0 ? (
        <ul className="perm-list">
          {granted.map((p) => <li key={p}>{PERMISSION_WORDS[p]}</li>)}
        </ul>
      ) : (
        <p className="error-text">Your account cannot grant any of the permissions it asked for.</p>
      )}
      {dropped.length > 0 && granted.length > 0 && (
        <p className="hint">
          It also asked to {dropped.map((p) => PERMISSION_WORDS[p].toLowerCase()).join(", and to ")}. Your role{role ? ` (${role})` : ""} does not allow that, so it will not be granted.
        </p>
      )}
    </div>
  );
}
