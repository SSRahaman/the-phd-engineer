/**
 * The addresses of what a person can attach to a conversation with Claude (MCP "resources").
 *
 *   phd://guide                     the guide to this dashboard
 *   phd://projects/{id}/brief       a project's standing brief
 *   phd://skills/{name}             a published skill: what it is for, its files, its SKILL.md
 *   phd://skills/{name}/{path}      one file of a published skill
 *
 * Pure: no I/O. Built and parsed in one place so the list a client is shown and the read that
 * follows cannot disagree about what an address means.
 *
 * >>> WHY our own scheme and not https: an https address says "fetch me from the web", and a
 * client may try. These can only be read through this server, as the signed-in caller.
 *
 * >>> RESTRICTION: an address is taken apart strictly. A query, a fragment, an empty part, `.`
 * or `..`, a control character, or a `/` hidden as %2F is not one of ours: the answer is "no such
 * resource", and nothing is looked up. The routes check names and paths again; this is the first
 * of two locks, not the only one.
 */
export const RESOURCE_SCHEME = "phd://";

/** A name as one part of an address. >>> WHY `toWellFormed`: half an emoji throws here, and the tool broke off. With the sign for a broken letter nothing is found, and the answer says so. */
export const inAddress = (s: string) => encodeURIComponent(s.toWellFormed());

export const guideUri = (): string => `${RESOURCE_SCHEME}guide`;
export const briefUri = (projectId: string): string => `${RESOURCE_SCHEME}projects/${inAddress(projectId)}/brief`;
export const skillUri = (name: string): string => `${RESOURCE_SCHEME}skills/${inAddress(name)}`;
export const skillFileUri = (name: string, path: string): string => `${skillUri(name)}/${path.split("/").map(inAddress).join("/")}`;

/** What a client fills in itself (RFC 6570). `{+path}` may hold slashes. */
export const BRIEF_URI_TEMPLATE = `${RESOURCE_SCHEME}projects/{id}/brief`;
export const SKILL_URI_TEMPLATE = `${RESOURCE_SCHEME}skills/{name}`;
export const SKILL_FILE_URI_TEMPLATE = `${RESOURCE_SCHEME}skills/{name}/{+path}`;

export type ResourceRef =
  | { kind: "guide" }
  | { kind: "brief"; projectId: string }
  | { kind: "skill"; name: string }
  | { kind: "skillFile"; name: string; path: string };

const MAX_CHARS = 2000;

export function parseResourceUri(uri: string): ResourceRef | null {
  if (typeof uri !== "string" || uri.length > MAX_CHARS || !uri.startsWith(RESOURCE_SCHEME)) return null;
  const rest = uri.slice(RESOURCE_SCHEME.length);
  if (!rest || /[?#\s\\]/.test(rest)) return null;
  let parts: string[];
  try { parts = rest.split("/").map((p) => decodeURIComponent(p)); } catch { return null; }
  if (parts.some((p) => !p || p === "." || p === ".." || p.includes("/") || p.includes("\\") || /[\x00-\x1f\x7f]/.test(p))) return null;
  const [root, a, ...more] = parts;
  if (root === "guide") return a === undefined ? { kind: "guide" } : null;
  if (root === "projects") return a !== undefined && more.length === 1 && more[0] === "brief" ? { kind: "brief", projectId: a } : null;
  if (root === "skills") {
    if (a === undefined) return null;
    return more.length ? { kind: "skillFile", name: a, path: more.join("/") } : { kind: "skill", name: a };
  }
  return null;
}
