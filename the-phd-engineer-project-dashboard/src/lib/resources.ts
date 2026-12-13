import "server-only";
import { writeFile, mkdir, access } from "node:fs/promises";
import { join } from "node:path";
import { getObjectStore } from "@/lib/store";
import { GCP_ICONS, GCP_ICON_BY_CODE } from "@/lib/icons/gcpIcons";

/*
  RESOURCES — the product knowledge base behind every cloud icon.

  Each product (a Google Cloud service, or one the user adds) carries a markdown doc
  saying WHAT it is in plain language, WHEN to use it, and — just as importantly —
  WHEN NOT TO. Two audiences read it:
    · Claude, before it proposes a deployment or an architecture, so its advice
      matches how THIS team actually uses the product rather than generic docs;
    · a person new to cloud, who gets a layman introduction instead of a vendor page.
  It is also the substrate for the planned teaching mode.

  >>> WHY the ObjectStore and not a DB table: a doc is a document, keyed by the icon
  CODE which is already stable and identical on every install — so `gcp-docs/{code}.md`
  needs no schema, no migration, and moves with the data folder / backups like every
  other object. The small `_index.json` keeps listing to ONE read instead of probing
  225 keys, and `_custom.json` holds products the user invented (which have no entry in
  the generated Google catalog).
*/

const DOC_KEY = (code: string) => `gcp-docs/${safeCode(code)}.md`;
const INDEX_KEY = "gcp-docs/_index.json";
const CUSTOM_KEY = "gcp-docs/_custom.json";

/** Codes are `[a-z0-9:_-]` by construction; refuse anything else so a code can never
 *  escape its prefix or address another object. */
export function safeCode(code: string): string {
  return String(code).toLowerCase().replace(/[^a-z0-9:_-]/g, "").slice(0, 80);
}
export const isValidCode = (code: string) => /^[a-z][a-z0-9]*:[a-z0-9_-]+$/.test(safeCode(code));

export interface CustomProduct { code: string; name: string; vendor?: string; addedAt: string }
export interface ResourceEntry {
  code: string;
  name: string;
  /** "gcp" = from Google's shipped catalog, "custom" = added by the user */
  origin: "gcp" | "custom";
  set?: "unique" | "legacy";
  hasDoc: boolean;
  updatedAt?: string;
}

async function readJson<T>(key: string, fallback: T): Promise<T> {
  try { const buf = await getObjectStore().get(key); return buf ? JSON.parse(buf.toString("utf8")) as T : fallback; }
  catch { return fallback; }
}
const writeJson = (key: string, v: unknown) => getObjectStore().put(key, JSON.stringify(v), "application/json");

export const listCustom = () => readJson<CustomProduct[]>(CUSTOM_KEY, []);
type DocIndex = Record<string, { updatedAt: string }>;
const readIndex = () => readJson<DocIndex>(INDEX_KEY, {});

/** Every product the app knows — Google's catalog plus the user's own. */
export async function listResources(): Promise<ResourceEntry[]> {
  const [index, custom] = await Promise.all([readIndex(), listCustom()]);
  const fromGcp: ResourceEntry[] = GCP_ICONS.map((g) => ({
    code: g.code, name: g.name, origin: "gcp", set: g.set,
    hasDoc: !!index[g.code], updatedAt: index[g.code]?.updatedAt,
  }));
  const fromCustom: ResourceEntry[] = custom.map((c) => ({
    code: c.code, name: c.name, origin: "custom",
    hasDoc: !!index[c.code], updatedAt: index[c.code]?.updatedAt,
  }));
  return [...fromGcp, ...fromCustom].sort((a, b) => a.name.localeCompare(b.name));
}

export async function resolveName(code: string): Promise<string | null> {
  const c = safeCode(code);
  const gcp = GCP_ICON_BY_CODE.get(c);
  if (gcp) return gcp.name;
  return (await listCustom()).find((x) => x.code === c)?.name ?? null;
}

export async function getDoc(code: string): Promise<string | null> {
  try { const buf = await getObjectStore().get(DOC_KEY(code)); return buf ? buf.toString("utf8") : null; }
  catch { return null; }
}

/** Save (or clear) a product's doc, keep the index current, and refresh the skill. */
export async function saveDoc(code: string, markdown: string): Promise<void> {
  const c = safeCode(code);
  const index = await readIndex();
  if (markdown.trim()) {
    await getObjectStore().put(DOC_KEY(c), markdown.slice(0, 200_000), "text/markdown");
    index[c] = { updatedAt: new Date().toISOString() };
  } else {
    await getObjectStore().delete(DOC_KEY(c)).catch(() => {});
    delete index[c];
  }
  await writeJson(INDEX_KEY, index);
  await syncSkill().catch(() => {}); // best-effort: never fail a save because the skill dir moved
}

/** Add a product the catalog doesn't have (a new Google service, or another vendor). */
export async function addCustom(name: string, vendor?: string): Promise<CustomProduct> {
  const clean = name.trim().slice(0, 80);
  if (!clean) throw new Error("a product name is required");
  const slug = clean.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
  const prefix = (vendor || "gcp").toLowerCase().replace(/[^a-z0-9]/g, "") || "gcp";
  const code = safeCode(`${prefix}:${slug}`);
  if (!isValidCode(code)) throw new Error("could not derive a valid code from that name");
  if (GCP_ICON_BY_CODE.has(code)) throw new Error(`"${clean}" already exists in the built-in catalog`);
  const custom = await listCustom();
  if (custom.some((c) => c.code === code)) throw new Error(`"${clean}" has already been added`);
  const rec: CustomProduct = { code, name: clean, vendor: prefix, addedAt: new Date().toISOString() };
  await writeJson(CUSTOM_KEY, [...custom, rec]);
  await syncSkill().catch(() => {});
  return rec;
}

export async function removeCustom(code: string): Promise<void> {
  const c = safeCode(code);
  const custom = await listCustom();
  await writeJson(CUSTOM_KEY, custom.filter((x) => x.code !== c));
  await saveDoc(c, ""); // drops the doc + index entry, then re-syncs the skill
}

/** The starter a new doc opens with — the questions worth answering, in order. */
export function docTemplate(name: string): string {
  return `# ${name}

## What it is (in plain language)
_One or two sentences a non-engineer would understand._

## When to use it
-

## When NOT to use it
-

## What we use it for here
_How this team actually uses it — the part generic docs can't tell Claude._

## Cost & limits to watch

## Gotchas
`;
}

/* ── skill sync ────────────────────────────────────────────────────────────────
   Claude reads the skill from disk, so the knowledge has to LAND there. After any
   change we rewrite one reference file listing every product, its code, and its
   use-when / avoid-when notes. Best-effort by design: a missing skill folder (someone
   installed the dashboard alone) must never break saving a doc. */
export function skillDir(): string {
  return process.env.PHD_SKILL_DIR || join(process.cwd(), "..", "the-phd-engineer");
}

/** Pull the "When to use / When NOT to use" bullets out of a doc for the digest. */
function extractSection(md: string, heading: RegExp): string[] {
  const lines = md.split("\n");
  const start = lines.findIndex((l) => heading.test(l.trim()));
  if (start < 0) return [];
  const out: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (/^#{1,6}\s/.test(line)) break;
    const m = /^\s*[-*]\s+(.*\S)\s*$/.exec(line);
    if (m && !/^_.*_$/.test(m[1])) out.push(m[1]);
  }
  return out.slice(0, 6);
}

export async function syncSkill(): Promise<{ written: boolean; path: string; documented: number }> {
  const dir = join(skillDir(), "references");
  const path = join(dir, "cloud-resources.md");
  const entries = (await listResources()).filter((e) => e.hasDoc || e.origin === "custom");
  const docs = await Promise.all(entries.map(async (e) => ({ e, md: (await getDoc(e.code)) ?? "" })));

  const body = docs.map(({ e, md }) => {
    const use = extractSection(md, /^#+\s*when to use/i);
    const avoid = extractSection(md, /^#+\s*when not to use/i);
    const intro = (md.split("\n").find((l) => l.trim() && !/^#/.test(l) && !/^_/.test(l)) ?? "").trim();
    return [
      `### ${e.name}  \`${e.code}\`${e.origin === "custom" ? "  _(added by the user)_" : ""}`,
      intro && `${intro}`,
      use.length && `**Use when:**\n${use.map((u) => `- ${u}`).join("\n")}`,
      avoid.length && `**Avoid when:**\n${avoid.map((u) => `- ${u}`).join("\n")}`,
      !md.trim() && "_No notes yet._",
    ].filter(Boolean).join("\n\n");
  }).join("\n\n");

  const md = `# Cloud resources — this team's product knowledge

> Generated by the dashboard (Settings → Resources). Do not edit by hand: it is
> rewritten whenever someone updates a product's notes.

These are the cloud products this team uses, with **when to use** and **when NOT to
use** each one, written by the people who run them. Read this BEFORE proposing a
deployment or an architecture — it reflects how the products are actually used here,
which generic vendor docs can't tell you. Each product's code (\`gcp:cloud_run\`) is
the same one the icon catalogue uses, so a product named here can be shown with its
icon in a note or doc: \`![Cloud Run](/api/gcp-icons/gcp:cloud_run)\`.

Full icon catalogue: [gcp-icons.md](gcp-icons.md) · live: \`phd_resources\` / \`GET /api/resources\`.

${entries.length} products documented or added by the user.

${body || "_Nothing documented yet — add notes in Settings → Resources._"}
`;

  await mkdir(dir, { recursive: true });
  await writeFile(path, md, "utf8");
  return { written: true, path, documented: entries.filter((e) => e.hasDoc).length };
}

/** Is the skill folder actually there? (surfaced in the UI so the sync isn't a mystery) */
export async function skillPresent(): Promise<boolean> {
  try { await access(skillDir()); return true; } catch { return false; }
}
