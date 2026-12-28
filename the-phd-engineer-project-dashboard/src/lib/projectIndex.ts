import { frameworkIds } from "./frameworks";
import type { AppAccount, DepGraph, DirNode, FeatureRef, Library, ProjectDocsIndex, ProjectIndex, TechEntry } from "./store/types";
import { withoutSecrets } from "./repoUrl";
import { storable } from "./search/text";

/*
  A project index, as a device sends it.

  >>> WHY the server only VALIDATES: indexing walks a codebase — files the server cannot see. The
  `phd` agent computes the index on the machine that has the code (`phd index`, and after a
  commit) and PUTs it here. This file is the gate: it rebuilds the index field by field so that
  what is stored is exactly the documented shape, whatever the client sent.

  >>> RESTRICTION: every list and string is capped. The index is the largest thing a `write`
  token can store; without caps one request could park megabytes of junk in every project read.
  The directory tree is the big one — it is cut at MAX_NODES and MAX_DEPTH, keeping the sizes of
  the folders that were cut (their totals still add up in the parent).
*/

const MAX_NODES = 12_000;
const MAX_DEPTH = 12;

const str = (v: unknown, n: number): string => (typeof v === "string" ? storable(v, n) : "");
const nat = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0);
const list = (v: unknown, cap: number): unknown[] => (Array.isArray(v) ? v.slice(0, cap) : []);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const strings = (v: unknown, cap: number, n = 400): string[] => list(v, cap).map((x) => str(x, n)).filter(Boolean);

/*
  >>> RESTRICTION (security review, round two): a dependency's SPEC can be a URL with a credential in
  it (`git+https://ghp_…@github.com/acme/lib.git#v1` is a common way to pull a private package), and
  agents from before the agent's own fix sent the spec as the "version". So a version is kept only
  when it is version-shaped; anything else is reported by the kind of place it named — `git`, `url`
  or `path`, the words the agent sends itself now. Every link loses its user part, ?query and
  #fragment, and only http(s) links are kept. Both run on what is stored AND on what is served
  (`servedProject`), so an index stored before this is clean too.
*/
const VERSION_SHAPED = /^[\w.*+^~<>=!|, -]*$/;   // 1.2.3 · ^1.2 · >=1 <2 · 1.x · * · latest · workspace

/** A version as stored and shown: as sent when it is version-shaped, else the kind of location it named. */
export function versionOnly(v: string): string;
export function versionOnly(v: string | null): string | null;
export function versionOnly(v: string | null): string | null {
  if (v === null) return null;
  const s = v.trim();
  if (VERSION_SHAPED.test(s)) return s;
  const alias = /^npm:(?:@[^@/\s]+\/)?[^@/\s]+@(.+)$/i.exec(s);        // npm:other-name@^1.2
  if (alias && VERSION_SHAPED.test(alias[1].trim())) return alias[1].trim();
  if (/^(?:file|link|portal):|^(?:\.{0,2}|~)?\/|^[a-z]:[\\/]/i.test(s)) return "path";
  if (/^workspace:/i.test(s)) return "workspace";
  if (/^(?:git[+:@]|github:|gitlab:|bitbucket:|gist:|ssh:)|\.git(?:[#/]|$)/i.test(s) || /^[\w.-]+\/[\w.-]+(?:#\S*)?$/.test(s)) return "git";
  return "url";
}

/** An http(s) link with no user part, ?query or #fragment — or null. */
export function cleanUrl(v: string | null): string | null {
  let u: URL;
  try { u = new URL((v ?? "").trim()); } catch { return null; }
  if (u.protocol !== "https:" && u.protocol !== "http:") return null;
  return `${u.origin}${u.pathname}`;
}

const TECH_KINDS = new Set(["language", "framework", "tool", "database"]);
const LIB_KINDS = new Set(["framework", "library", "tool", "language", "plugin"]);

const folder = (n: Record<string, unknown>): DirNode => ({ name: str(n.name, 255), path: str(n.path, 1000), size: nat(n.size), files: nat(n.files), children: [] });

/**
 * The folders of a project, level by level, and in each level as many of one folder as of its neighbours.
 * >>> WHY not one folder to its end and then the next: of a tree with more than MAX_NODES folders the last ones at the top were
 * missing, a whole app of a bench, and the chart looked complete (#card1797).
 */
function tree(v: unknown): DirNode {
  const n = obj(v), node = folder(n);
  let left = MAX_NODES - 1, level = [{ at: node, kids: list(n.children, 2000) }];
  for (let depth = 0; depth < MAX_DEPTH && level.length; depth++) {
    const below: typeof level = [];
    for (let i = 0; level.length && left > 0; i++) {
      level = level.filter((f) => i < f.kids.length);
      for (const { at, kids } of level.slice(0, left)) {
        const kid = obj(kids[i]), child = folder(kid);
        at.children.push(child);
        below.push({ at: child, kids: list(kid.children, 2000) });
        left--;
      }
    }
    level = below;
  }
  if (Array.isArray(n.languages)) {
    const seen = new Set<string>();
    node.languages = [];
    let bytesLeft = node.size, filesLeft = node.files;
    for (const entry of n.languages.slice(0, 128)) {
      const row = obj(entry);
      const name = str(row.name, 64).trim();
      const bytes = nat(row.bytes), files = nat(row.files);
      if (!name || seen.has(name) || !bytes || !files || !Number.isSafeInteger(bytes) || bytes > bytesLeft || files > filesLeft) continue;
      seen.add(name);
      node.languages.push({ name, bytes, files });
      bytesLeft -= bytes;
      filesLeft -= files;
    }
    if (n.languagesPartial === true || node.languages.length !== n.languages.length) node.languagesPartial = true;
  }
  return node;
}

function tech(v: unknown): TechEntry[] {
  return list(v, 80).map((x) => {
    const t = obj(x);
    const kind = TECH_KINDS.has(t.kind as string) ? (t.kind as TechEntry["kind"]) : "tool";
    return { name: str(t.name, 80), url: cleanUrl(str(t.url, 300)), kind };
  }).filter((t) => t.name);
}

function libraries(v: unknown): Library[] {
  return list(v, 600).map((x) => {
    const l = obj(x);
    const kind = LIB_KINDS.has(l.kind as string) ? (l.kind as Library["kind"]) : "library";
    return { name: str(l.name, 160), version: versionOnly(str(l.version, 80)), kind, url: cleanUrl(str(l.url, 300)), source: str(l.source, 80), dev: l.dev === true };
  }).filter((l) => l.name);
}

function features(v: unknown): FeatureRef[] {
  return list(v, 300).map((x) => {
    const f = obj(x);
    return { name: str(f.name, 120), tag: str(f.tag, 80), dirs: strings(f.dirs, 60, 500) };
  }).filter((f) => f.name && f.tag);
}

function docs(v: unknown): ProjectDocsIndex {
  const d = obj(v);
  return { files: strings(d.files, 3000, 500), undocumentedDirs: strings(d.undocumentedDirs, 1500, 500) };
}

function graph(v: unknown): DepGraph {
  const g = obj(v);
  return {
    nodes: list(g.nodes, 300).map((x) => {
      const n = obj(x);
      return { feature: str(n.feature, 120), tag: str(n.tag, 80), files: nat(n.files), size: nat(n.size) };
    }).filter((n) => n.tag),
    edges: list(g.edges, 4000).map((x) => {
      const e = obj(x);
      return { from: str(e.from, 80), to: str(e.to, 80), weight: nat(e.weight) };
    }).filter((e) => e.from && e.to),
    sourceFiles: nat(g.sourceFiles),
    parsedAt: str(g.parsedAt, 40) || new Date().toISOString(),
  };
}

/** Rebuild a client-sent index into the stored shape. Returns a message when it is not an index at all. */
export function cleanIndex(raw: unknown): ProjectIndex | string {
  const i = obj(raw);
  if (!i.dirTree || typeof i.dirTree !== "object") return "index.dirTree is required — run `phd index` from the project folder";
  return {
    sizeBytes: nat(i.sizeBytes),
    fileCount: nat(i.fileCount),
    techStack: tech(i.techStack),
    dirTree: tree(i.dirTree),
    features: features(i.features),
    libraries: libraries(i.libraries),
    docs: docs(i.docs),
    depGraph: graph(i.depGraph),
  };
}

/**
 * A project as a reader gets it.
 * >>> The index fields go through the cleaners above again: an index stored before them may still
 * hold a dependency spec with a credential in it.
 * >>> RESTRICTION (security review, round two): the id of the project's git credential is part of
 * the vault, which is an admin's. Anyone else learns only whether one is assigned
 * (`hasForgeCredential`). The same holds for the accounts of single apps (`appAccounts`).
 * >>> The repository addresses lose any user part, password, ?query and #fragment (`withoutSecrets`):
 * one stored before the routes cleaned them on the way in may still hold a pasted token.
 */
export function servedProject<P extends { framework?: string | null; forgeCredentialId: string | null; appAccounts: Record<string, AppAccount>; techStack: TechEntry[]; libraries: Library[]; repoUrl: string | null; githubUrl: string | null; gitlabUrl: string | null }>(p: P, admin: boolean) {
  const { forgeCredentialId, appAccounts, ...rest } = p;
  return {
    ...rest,
    repoUrl: withoutSecrets(p.repoUrl),
    githubUrl: withoutSecrets(p.githubUrl),
    gitlabUrl: withoutSecrets(p.gitlabUrl),
    techStack: tech(p.techStack),
    libraries: libraries(p.libraries),
    frameworks: frameworkIds(p.framework),
    hasForgeCredential: !!forgeCredentialId,
    ...(admin ? { forgeCredentialId, appAccounts } : {}),
  };
}
