import "server-only";
import { BodyError } from "@/lib/api";
import { changeJsonObject, readJsonObject } from "@/lib/jsonObject";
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

export const listCustom = () => readJsonObject<CustomProduct[]>(CUSTOM_KEY, []);
type DocIndex = Record<string, { updatedAt: string }>;
const readIndex = () => readJsonObject<DocIndex>(INDEX_KEY, {});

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

/** Null: nobody wrote notes on it. Notes that cannot be read are an error, or the page would offer an empty form in their place. */
export async function getDoc(code: string): Promise<string | null> {
  return (await getObjectStore().get(DOC_KEY(code)))?.toString("utf8") ?? null;
}

/** Save (or clear) a product's doc and keep the index current. */
export async function saveDoc(code: string, markdown: string): Promise<void> {
  const c = safeCode(code), kept = markdown.trim() !== "";
  if (kept) await getObjectStore().put(DOC_KEY(c), markdown.slice(0, 200_000), "text/markdown");
  else await getObjectStore().delete(DOC_KEY(c)).catch(() => {});
  await changeJsonObject<DocIndex>(INDEX_KEY, {}, (index) => {
    const others = { ...index };
    delete others[c];
    return kept ? { ...others, [c]: { updatedAt: new Date().toISOString() } } : others;
  });
}

/** Add a product the catalog doesn't have (a new Google service, or another vendor). A name that cannot be taken is a `BodyError` with the reason. */
export async function addCustom(name: string, vendor?: string): Promise<CustomProduct> {
  const clean = name.trim().slice(0, 80);
  if (!clean) throw new BodyError(400, "a product name is required");
  const slug = clean.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
  const prefix = (vendor || "gcp").toLowerCase().replace(/[^a-z0-9]/g, "") || "gcp";
  const code = safeCode(`${prefix}:${slug}`);
  if (!isValidCode(code)) throw new BodyError(400, "could not derive a valid code from that name");
  if (GCP_ICON_BY_CODE.has(code)) throw new BodyError(400, `"${clean}" already exists in the built-in catalog`);
  const rec: CustomProduct = { code, name: clean, vendor: prefix, addedAt: new Date().toISOString() };
  let again = false;
  await changeJsonObject<CustomProduct[]>(CUSTOM_KEY, [], (custom) => {
    const there = custom.find((c) => c.code === code);
    // Asked a second time, it can be this very one: it was stored, and only the answer got lost.
    if (there && !(again && there.addedAt === rec.addedAt)) throw new BodyError(400, `"${clean}" has already been added`);
    again = true;
    return there ? custom : [...custom, rec];
  });
  return rec;
}

export async function removeCustom(code: string): Promise<void> {
  const c = safeCode(code);
  await changeJsonObject<CustomProduct[]>(CUSTOM_KEY, [], (custom) => custom.filter((x) => x.code !== c));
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

/* ── the digest ────────────────────────────────────────────────────────────────
   Every documented product with its use-when / avoid-when notes, as ONE markdown page:
   `GET /api/resources?format=md`.

   >>> WHY it is served, not written to disk: this used to be written into the skill folder
   beside the app, which only exists when the dashboard and Claude run on the same machine.
   Hosted, there is no such folder — and one copy per device would go stale the moment a
   note changed. Claude reads the notes live instead (`phd_resources`, `phd_resource_doc`). */

/** Pull the "When to use / When NOT to use" bullets out of a doc for the digest. */
function extractSection(md: string, heading: RegExp): string[] {
  const lines = md.split("\n");
  const start = lines.findIndex((l) => heading.test(l.trim()));
  if (start < 0) return [];
  const out: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (/^#{1,6}\s/.test(line)) break;
    const m = /^\s*[-*]\s+(?!\s)(.*\S)\s*$/.exec(line);
    if (m && !/^_.*_$/.test(m[1])) out.push(m[1]);
  }
  return out.slice(0, 6);
}

export async function resourcesDigest(): Promise<string> {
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

  return `# Cloud resources — this team's product knowledge

> Generated by the dashboard from the notes under Settings → Resources.

These are the cloud products this team uses, with **when to use** and **when NOT to
use** each one, written by the people who run them. Read this BEFORE proposing a
deployment or an architecture — it reflects how the products are actually used here,
which generic vendor docs can't tell you. Each product's code (\`gcp:cloud_run\`) is
the same one the icon catalogue uses, so a product named here can be shown with its
icon in a note or doc: \`![Cloud Run](/api/gcp-icons/gcp:cloud_run)\`.

One product in full: \`phd_resource_doc\` / \`GET /api/resources/<code>?format=md\`.

${entries.length} products documented or added by the user.

${body || "_Nothing documented yet — add notes in Settings → Resources._"}
`;
}
