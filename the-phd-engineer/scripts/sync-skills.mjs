#!/usr/bin/env node
/**
 * Bundle the mirrored skill families into this skill, and write every family's router.
 *
 * Copies every `~/.claude/skills/*-devops/` skill into `devops/<name>/` here (and the same for
 * `programming/` and `databases/`), then generates `references/devops-skills.md` — the router
 * Claude reads to pick the right one. Bundling (rather than linking) is deliberate: the-phd-engineer is installed via
 * npm on machines that may not have the family, and cloud/DevOps judgement is exactly
 * what this skill is asked for. The copy travels with the package.
 *
 * >>> WHY a script and not a one-off copy: the originals are auto-refreshed monthly
 * (`monthly-devops-skills-refresh`). A hand-copied fork would silently rot. This makes
 * the bundle a REGENERATABLE artifact — re-run after a refresh and the package catches
 * up. The index records when it was synced so drift is visible, never a surprise.
 *
 * >>> WHY each bundled copy's description is rewritten on the way in: Claude allows at most
 * 1,024 characters and no angle brackets in a skill description. The originals are written
 * for one machine and run past that, and a skill that breaks it cannot be uploaded to
 * claude.ai, the API or the dashboard's Skills library. `lib/skillDescription.mjs` fits the
 * COPY (with the hand edits in `scripts/description-edits.mjs`); the original is never
 * touched. The run ends by naming any description it could not fit.
 *
 * >>> WHY it no longer deletes a family's folder and copies it again: the package now also holds
 * skills WRITTEN in this repository (`stacks/`, `frappe/`, and any folder with an `.authored` file).
 * They exist nowhere else, and this script runs unattended (postinstall, `phd setup
 * --refresh-families`). So:
 *   - it writes only into a mirrored family's own folder (`skills.manifest.json` names the owned ones);
 *   - inside it, it removes or replaces only folders it copied in itself: the ones about to be copied
 *     again, and the ones its own record (`<family>/.mirrored.json`) names. A folder nobody recorded
 *     is left alone and reported;
 *   - a folder with an `.authored` file is never touched, and an installed skill of the same name
 *     stops the whole run (exit 2) before anything is changed;
 *   - a name the manifest transfers to an owned family is not mirrored once its replacement is written;
 *   - a skill that `phd setup` itself installed into `~/.claude/skills` (a `.phd-bundled` file) is
 *     never mirrored back.
 *
 * >>> WHY it also writes the routers of the families WRITTEN here (`stacks/`, `frappe/`): a router
 * kept by hand goes stale the day a guide is added. Those routers are made from the package's own
 * folders and `stacks/registry.json`, never from the machine, and they hold no date, so the same
 * folders always give the same bytes and `--check` can tell a stale router from a current one.
 * The sync still never writes INTO such a family's folder: its router lives in `references/`.
 *
 * Usage: node scripts/sync-skills.mjs [--family <id>] [--from-package] [--check]
 * Exit: 0 done · 1 this machine has no ~/.claude/skills, or --check found a problem · 2 refused, nothing changed.
 */
import { readdirSync, statSync, lstatSync, mkdirSync, copyFileSync, readFileSync, realpathSync, writeFileSync, rmSync, unlinkSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Fail, printable } from "../lib/log.mjs";
import { fitSkillMd } from "../lib/skillDescription.mjs";
import { AUTHORED_MARK, familyOf, isAuthoredInMirrored, isOwnedDir, loadManifest, manifestProblems, topLevelNames, transferTaken } from "../lib/skillsManifest.mjs";
import { loadRegistry, MIRRORED_FAMILIES } from "../lib/stacksRegistry.mjs";
import { DESCRIPTION_EDITS } from "./description-edits.mjs";

const SKILL_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SRC = join(homedir(), ".claude", "skills");

/* What actually belongs in the bundle.
   >>> WHY filter at all: some skills VENDOR a whole upstream repo under references/
   (frappe-app-dev-extensive carries the entire Frappe framework — 103 MB, mostly
   translation catalogues and source). That is a checkout, not knowledge: it bloats the
   package a hundredfold and Claude would never read it. We keep the prose and small
   working files, and skip source trees, build output and binaries. */
const SKIP_DIRS = new Set([".git", "node_modules", "__pycache__", ".venv", "venv", "dist", "build",
  ".next", ".cache", "locale", "locales", "translations", "node_modules.bin", ".pytest_cache"]);
const KEEP_EXT = new Set([".md", ".mdx", ".txt", ".rst", ".json", ".yaml", ".yml", ".toml", ".sh", ".mjs", ".py"]);
const MAX_FILE = 512 * 1024;   // a single knowledge file is never this big
const MAX_FILES_PER_DIR = 150; // a directory this crowded is a vendored repo, not a reference set
/* >>> RESTRICTION: a copy never brings in a file that says whose a folder is. An `.authored` entry
   copied from the source would make the next run treat a mirror as hand-written and refuse to run. */
const OWNERSHIP_FILES = new Set([".authored", ".phd-bundled", ".mirrored.json"]);

let skipped = { files: 0, bytes: 0, trees: [] };

/* >>> WHY the bundled copy's description is fitted right after the copy: Claude allows a skill
   description of at most 1,024 characters with no angle brackets. Claude Code on one machine is
   forgiving, so the originals drift past that, but claude.ai, the API and this project's Skills
   library refuse such a skill. This bundle is deleted and copied again on every run, so the fit
   has to happen here or it is lost at the next sync (lib/skillDescription.mjs says what it does).
   >>> RULE: only the copy under this package is rewritten. Never the original in ~/.claude/skills. */
let fitted = { changed: [], needsHand: [], stale: [] };
function fitBundledDescription(file, name) {
  let md;
  try { md = readFileSync(file, "utf8"); } catch { return; }
  const r = fitSkillMd(md, DESCRIPTION_EDITS[name] ?? []);
  if (r.changed) { writeFileSync(file, r.md); fitted.changed.push(`${name} (${r.before} to ${r.after} characters)`); }
  for (const old of r.stale) fitted.stale.push(`${name}: ${JSON.stringify(old.slice(0, 70))}`);
  if (r.problems.length) fitted.needsHand.push(`${name}: ${r.problems.join(" ")}`);
}

/** Copy a directory tree, keeping only knowledge files. */
function copyTree(from, to, depth = 0) {
  let entries;
  try { entries = readdirSync(from); } catch { return; }
  if (depth > 0 && entries.length > MAX_FILES_PER_DIR) { skipped.trees.push(from); return; }
  mkdirSync(to, { recursive: true });
  for (const entry of entries) {
    if (entry === ".DS_Store" || entry.startsWith("._") || OWNERSHIP_FILES.has(entry)) continue;
    const s = join(from, entry), d = join(to, entry);
    let st; try { st = statSync(s); } catch { continue; }
    if (st.isDirectory()) {
      if (SKIP_DIRS.has(entry)) { skipped.trees.push(s); continue; }
      copyTree(s, d, depth + 1);
      continue;
    }
    const ext = entry.slice(entry.lastIndexOf(".")).toLowerCase();
    if (!KEEP_EXT.has(ext) || st.size > MAX_FILE) { skipped.files++; skipped.bytes += st.size; continue; }
    copyFileSync(s, d);
  }
}

/** Pull `name` + `description` out of a SKILL.md YAML frontmatter block.
 *  Parsed line-by-line rather than by regex: `description` is usually a FOLDED scalar
 *  (`>-`) whose value is the run of indented lines that follows, and a lazy regex
 *  silently returns empty for those (it did — the first index shipped blank rows). */
function frontmatter(md) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(md);
  if (!m) return {};
  const lines = m[1].split(/\r?\n/);
  let name = "", description = "";
  for (let i = 0; i < lines.length; i++) {
    const key = /^([A-Za-z_-]+):\s*(.*)$/.exec(lines[i]);
    if (!key) continue;
    const [, k, inlineVal] = key;
    let value = inlineVal.trim();
    if (/^(>-?|\|-?)$/.test(value) || value === "") {
      const buf = [];
      while (i + 1 < lines.length && (/^\s+\S/.test(lines[i + 1]) || lines[i + 1].trim() === "")) {
        buf.push(lines[++i].trim());
      }
      value = buf.join(" ").trim();
    }
    if (k === "name") name = value;
    else if (k === "description") description = value;
  }
  return { name, description };
}

/** First sentence-ish summary, capped so the index stays scannable. */
const gist = (d, max = 240) => {
  const t = d.replace(/`/g, "").trim();
  return t.length <= max ? t : t.slice(0, t.lastIndexOf(" ", max)) + "…";
};

/**
 * A one-line topic summary for a single reference file: its H1 (or a title derived
 * from the filename) plus the first line of real prose.
 *
 * >>> WHY the index goes down to the FILE: the whole point of this package is that
 * Claude spends few tokens to know a lot. A router that stops at the skill still
 * forces a full read to find one answer; naming every reference file and what it
 * covers lets it open ONLY the topic it needs (`devops/<skill>/references/<file>.md`)
 * and skip the other ~2 MB.
 */
function topicOf(file) {
  let md = "";
  try { md = readFileSync(file, "utf8"); } catch { return null; }
  const body = md.replace(/^---[\s\S]*?---\n/, "");
  const h1 = /^#\s+(.+)$/m.exec(body)?.[1]?.trim();
  const prose = body
    .split("\n")
    .find((l) => l.trim() && !/^[#>\-*|`_[\]!]/.test(l.trim()) && l.trim().length > 25);
  const title = h1 || file.split("/").pop().replace(/\.md$/, "").replace(/[-_]/g, " ");
  return { title, blurb: gist((prose || "").replace(/[*`]/g, "").trim(), 150) };
}

/* The families this package carries. A family = how to spot its skills on disk, where
   they land here, the router file, and how to group them so the index reads like a map
   rather than an alphabetical dump. Adding a family is one entry — nothing else. */
export const FAMILIES = [
  {
    id: "devops",
    title: "DevOps & cloud expertise",
    dir: "devops",
    index: "devops-skills.md",
    match: (n) => n.endsWith("-devops"),
    lead: `Reach for one whenever the work touches infrastructure rather than guessing from
memory: deploying, containerising, wiring CI/CD, writing Terraform, setting IAM,
defining SLOs, or debugging a cluster. Read the matching skill BEFORE proposing an
approach — cloud defaults change often, and an outdated pattern is the most expensive
kind of wrong answer here.

Pair them with the team's own product notes in [\`cloud-resources.md\`](cloud-resources.md):
the skill says what's idiomatic, those notes say **when this team uses a product and
when they avoid it**. When the two disagree, the team's notes win — they reflect real
constraints.`,
    groups: [
      ["Google Cloud platform", (n) => n.startsWith("gcp-")],
      ["Kubernetes & cloud-native", (n) => /^(kubernetes-core|cloudnative-cncf|scalability-cloud-native)/.test(n)],
      ["Security & supply chain", (n) => /^devsecops/.test(n)],
      ["Reliability (SRE)", (n) => /^sre-/.test(n)],
      ["Automation & tooling", (n) => /^devops-(bash|cli)/.test(n)],
      ["Culture & fundamentals", (n) => /^devops-foundations/.test(n)],
      ["Real-time media bots", (n) => /(meeting-bot|media-bot)/.test(n)],
      ["Other clouds", (n) => /^utho-/.test(n)],
    ],
  },
  {
    id: "programming",
    title: "Programming & data-stack expertise",
    dir: "programming",
    index: "programming-skills.md",
    // Whitelisted deliberately: a suffix rule would sweep in design/teaching skills —
    // and this package itself — which are not stack references.
    match: (n) => /-(rust|zig)-lang$/.test(n) || new Set([
      "typescript", "nodejs", "nodejs-expert", "react", "nextjs", "ai-model-gateway",
    ]).has(n),
    lead: `Read the skill for the language or store you're actually touching before writing
non-trivial code in it. These carry the idioms, the failure modes, and the API shapes
that change between versions — the things that look fine in review and bite in
production (ownership and lifetimes, async cancellation, allocator discipline, index
design, migration safety, model/gateway contracts).

They complement the reference shelf rather than replace it: *Clean Code* and *Pragmatic*
say what good structure is in general, these say what good looks like **in this
language**. When they conflict on a language specific, the language skill wins.`,
    groups: [
      ["Rust", (n) => n.endsWith("-rust-lang")],
      ["Zig", (n) => n.endsWith("-zig-lang")],
      ["TypeScript · Node · React · Next.js", (n) => ["typescript", "nodejs", "nodejs-expert", "react", "nextjs"].includes(n)],
      ["AI integration", (n) => n === "ai-model-gateway"],
    ],
  },
  {
    id: "databases",
    title: "Database & data-store expertise",
    dir: "databases",
    index: "database-skills.md",
    match: (n) => new Set(["mariadb-best-practices", "postgresql", "mongodb", "supabase", "chromadb"]).has(n),
    lead: `Read the store's skill before designing a schema, writing a migration, or
"fixing" a slow query. Databases are where a guess is most expensive: an index or a
column type is easy to add and painful to change once there's data behind it, and each
engine has its own reserved words, locking behaviour, and migration hazards.

The dashboard's own storage layer is a live example — its \`SqlStore\` supports
MariaDB/MySQL and PostgreSQL through one dialect seam, so a change there should follow
the matching skill rather than whatever the other engine happened to allow.`,
    groups: [
      ["Relational (SQL)", (n) => ["mariadb-best-practices", "postgresql", "supabase"].includes(n)],
      ["Document & NoSQL", (n) => n === "mongodb"],
      ["Vector / embeddings", (n) => n === "chromadb"],
    ],
  },
  /* No `frappe` entry any more. Until 2026-12 a disabled one stood here, to be switched on by
     `enabled: true`. `frappe/` is now an OWNED family (skills.manifest.json): its guides are written
     in this repository, and a mirrored entry for the same folder would have replaced them. */
];

// ---------------------------------------------------------------- what the sync may touch

/** The file in a mirrored family's folder that names the folders the sync itself copied in. */
export const RECORD = ".mirrored.json";
const SKILL_NAME = /^[a-z0-9][a-z0-9-]{1,63}$/;
const BUNDLED_MARK = ".phd-bundled";

/** What is at this path, WITHOUT following a link: "dir" | "file" | "link" | "other" | null. */
function kindOf(p) {
  try {
    const st = lstatSync(p);
    return st.isSymbolicLink() ? "link" : st.isDirectory() ? "dir" : st.isFile() ? "file" : "other";
  } catch { return null; }
}

/** The names the previous sync wrote into this folder; null when there is no record it can trust. */
export function readRecord(dest) {
  try {
    const st = lstatSync(join(dest, RECORD));
    if (!st.isFile() || st.size > 256 * 1024) return null;
    const json = JSON.parse(readFileSync(join(dest, RECORD), "utf8"));
    if (json?.version !== 1 || !Array.isArray(json.names)) return null;
    return new Set(json.names.filter((n) => typeof n === "string" && SKILL_NAME.test(n)));
  } catch { return null; }
}
function writeRecord(dest, names) {
  writeFileSync(join(dest, RECORD), `${JSON.stringify({
    $comment: "Written by scripts/sync-skills.mjs: the folders here that the sync copied in from ~/.claude/skills. It removes or replaces only these. A folder that holds an .authored file is never touched.",
    version: 1,
    names: [...names].sort(),
  }, null, 2)}\n`);
}

/** The folders and links directly inside `dir` (never a dot name): `[{ name, kind }]`, by name. */
function childrenOf(dir) {
  let entries;
  try { entries = readdirSync(dir); } catch { return []; }
  return entries.filter((n) => !n.startsWith(".")).sort()
    .map((name) => ({ name, kind: kindOf(join(dir, name)) }))
    .filter((c) => c.kind === "dir" || c.kind === "link");
}

/**
 * Every skill name this package wrote itself → where it is. A name here is never mirrored over.
 * >>> RULE: generous on purpose. Any folder inside an owned family counts, marker or not, and any
 * `.authored` entry counts, file or not: when it is unclear whose a folder is, the sync must not be
 * the one that decides by deleting it.
 */
function authoredNames(root, manifest) {
  const where = new Map();
  for (const f of manifest.ownedFamilies) for (const c of childrenOf(join(root, f.dir))) where.set(c.name, `${f.dir}/${c.name}`);
  for (const fam of MIRRORED_FAMILIES) {
    for (const c of childrenOf(join(root, fam))) if (c.kind === "dir" && kindOf(join(root, fam, c.name, AUTHORED_MARK)) !== null) where.set(c.name, `${fam}/${c.name}`);
  }
  for (const e of manifest.authoredInMirrored) where.set(e.name, `${e.family}/${e.name}`);
  return where;
}

/**
 * Decide, WITHOUT changing anything, what a run would do.
 *
 * >>> WHY a plan before any change: the old script deleted a family's whole folder and copied it
 * again. That was right while every folder here was a mirror. It is wrong now that the package also
 * holds skills written in this repository, which exist nowhere else. So every reason to refuse is
 * found first, across all families, and a run that has one changes nothing at all.
 *
 * @returns {{ stop: string[], plans: object[] }} `stop`: reasons to refuse the whole run.
 */
export function planSync({ root, source, manifest, families = FAMILIES, fromPackage = false }) {
  const stop = [];
  const plans = [];
  const authored = authoredNames(root, manifest);
  const ours = new Set(topLevelNames(manifest));
  let installed = [];
  if (!fromPackage) {
    try { installed = readdirSync(source).filter((n) => { try { return statSync(join(source, n)).isDirectory(); } catch { return false; } }); } catch { /* no source: main() has said so */ }
  }
  for (const fam of families) {
    const dest = join(root, fam.dir);
    // >>> RESTRICTION: the sync writes into a mirrored family's own folder and nowhere else.
    if (!MIRRORED_FAMILIES.includes(fam.id) || fam.dir !== fam.id || isOwnedDir(manifest, fam.dir)) {
      stop.push(`${fam.dir}/ is not a mirrored family's folder (skills.manifest.json says which folders this package owns). The sync never replaces one: remove "${fam.id}" from FAMILIES.`);
      continue;
    }
    const k = kindOf(dest);
    if (k !== null && k !== "dir") {
      stop.push(`${fam.dir} is a ${k === "link" ? "link" : "file"}, not a folder. The sync writes only into a real folder of this package.`);
      continue;
    }
    const plan = { fam, dest, matched: 0, mirror: [], skipped: [], kept: [], remove: [], left: [], record: readRecord(dest) };
    for (const name of installed.filter(fam.match).sort()) {
      plan.matched++;
      const taken = manifest.transferred.find((t) => t.from === fam.id && t.name === name);
      if (!SKILL_NAME.test(name)) plan.skipped.push(`skipped (not a skill name): ${printable(name)}`);
      else if (taken && transferTaken(root, manifest, fam.id, name)) plan.skipped.push(`skipped (transferred to ${familyOf(manifest, taken.to).dir}/): ${name}`);
      else if (ours.has(name) || kindOf(join(source, name, BUNDLED_MARK)) !== null) plan.skipped.push(`skipped (this package's own copy, installed by phd setup): ${name}`);
      else if (authored.has(name)) stop.push(`name collision: ${name} is authored in this package (${authored.get(name)}) and also installed in ${source}. Rename one.`);
      else plan.mirror.push(name);
    }
    const next = new Set(plan.mirror);
    for (const c of childrenOf(dest)) {
      const inRecord = plan.record?.has(c.name) === true;
      const isAuthored = (c.kind === "dir" && kindOf(join(dest, c.name, AUTHORED_MARK)) !== null) || isAuthoredInMirrored(manifest, fam.id, c.name);
      if (isAuthored) {
        plan.kept.push(c.name);
        // the same question asked a second time, of the folder itself: a copy must never land on a kept folder
        if (next.has(c.name)) stop.push(`name collision: ${c.name} is authored in this package (${fam.dir}/${c.name}) and also installed in ${source}. Rename one.`);
      }
      else if (next.has(c.name)) plan.remove.push({ name: c.name, why: "replaced" });
      else if (inRecord && transferTaken(root, manifest, fam.id, c.name)) plan.remove.push({ name: c.name, why: "transferred" });
      // "no longer installed" is only known when this machine has the family at all
      else if (inRecord && plan.matched > 0) plan.remove.push({ name: c.name, why: "gone" });
      else if (!inRecord) plan.left.push(c.name);
    }
    plans.push(plan);
  }
  return { stop, plans };
}

/** Remove one child of a family folder. A link is unlinked, never followed. */
function removeChild(p) {
  const k = kindOf(p);
  if (k === "dir") rmSync(p, { recursive: true, force: true });
  else if (k !== null) unlinkSync(p);
}

/** One router row per skill folder that is in the package now. */
function bundledRows(fam, dest) {
  const rows = [];
  for (const c of childrenOf(dest)) {
    const skillMd = join(dest, c.name, "SKILL.md");
    if (c.kind !== "dir" || kindOf(skillMd) !== "file") continue;
    const fm = frontmatter(readFileSync(skillMd, "utf8"));
    const refDir = join(dest, c.name, "references");
    const refs = kindOf(refDir) === "dir"
      ? readdirSync(refDir).filter((f) => f.endsWith(".md")).sort()
        .map((f) => ({ file: f, ...(topicOf(join(refDir, f)) || { title: f, blurb: "" }) }))
      : [];
    rows.push({ name: c.name, description: gist(fm.description || "_(no description in its frontmatter)_"), refs });
  }
  return rows;
}

// One entry per skill: what it's for, then its TOPICS — each a direct path so the
// reader opens a single file instead of the whole skill.
function renderSkillRow(dir, r) {
  const head = `#### \`${r.name}\`\n\n${r.description}`;
  if (!r.refs.length) return `${head}\n\n_Read:_ \`${dir}/${r.name}/SKILL.md\``;
  const topics = r.refs
    .map((t) => `  - \`${dir}/${r.name}/references/${t.file}\` — **${t.title}**${t.blurb ? `: ${t.blurb}` : ""}`)
    .join("\n");
  return `${head}\n\n_Topics — open only what you need:_\n${topics}`;
}

/** The routers of the families written here that exist now, as links for another router's text. */
function ownedRouterLinks(root, manifest) {
  return manifest.ownedFamilies
    .filter((f) => f.source === "repo" && kindOf(join(root, f.router)) === "file")
    .map((f) => { const file = f.router.split("/").pop(); return `[\`${file}\`](${file})`; });
}

function writeRouter(root, fam, rows, fromPackage, manifest) {
  const renderSkill = (r) => renderSkillRow(fam.dir, r);
  // >>> WHY only when the file is there: a link to a router that is not written yet is a dead link.
  const more = fam.id === "programming" ? ownedRouterLinks(root, manifest) : [];
  const lead = more.length ? `${fam.lead}\n\nMore stack guides, written in this package, are in ${more.join(" and ")}.` : fam.lead;

  const used = new Set();
  const sections = fam.groups.map(([title, match]) => {
    const items = rows.filter((r) => !used.has(r.name) && match(r.name));
    items.forEach((r) => used.add(r.name));
    return items.length ? `### ${title}\n\n${items.map(renderSkill).join("\n\n")}` : "";
  }).filter(Boolean);
  const rest = rows.filter((r) => !used.has(r.name));
  if (rest.length) sections.push(`### More\n\n${rest.map(renderSkill).join("\n\n")}`);

  const indexPath = join(root, "references", fam.index);
  mkdirSync(dirname(indexPath), { recursive: true });
  writeFileSync(indexPath, `# ${fam.title} — the bundled skill family

${rows.length} skills ship inside this package under [\`${fam.dir}/\`](../${fam.dir}/).

## Read this file, then ONE topic — not the family

This is a **router**, and it indexes every skill down to its individual topic files.
Use it that way:

1. Scan the groups below for the skill that matches the problem.
2. Under it, pick the **one topic file** whose line describes what you need.
3. Open that path only — e.g. \`${fam.dir}/<skill>/references/<topic>.md\`.
4. Open the skill's own \`SKILL.md\` only if you need its overall conventions, and read
   a second topic only when the first genuinely didn't cover it.

**Never read the whole family, and don't read a skill end-to-end to find one answer.**
That is the entire reason this index exists: it is a few hundred lines so the ~2 MB
behind it stays unread until one file of it is actually needed.

## How to use them

The PhD Engineer skill decides *how well* you build — these decide *what's idiomatic*
for the stack.

${lead}

If a skill of the same name is also installed on the machine (\`~/.claude/skills/<name>\`),
prefer that copy: it is refreshed monthly and may be newer than this bundle.

## The family

${sections.join("\n\n")}

---

_Generated by \`scripts/sync-skills.mjs\` on ${new Date().toISOString().slice(0, 10)},
${fromPackage ? "from the folders bundled in this package (`--from-package`). Run it without the flag on a machine that has the skills to refresh them." : "from `~/.claude/skills`. Re-run it (or reinstall the package) to refresh."}_
`);
  return indexPath;
}

// ---------------------------------------------------------------- routers of the families written here

/** Where a skill of the stack table lives in this package (`stacks/go`); null for one built into Claude Code. */
function homeOf(manifest, registry, name) {
  const family = registry.skills[name]?.family;
  if (!family || family === "builtin") return null;
  const owned = manifest.ownedFamilies.find((f) => f.id === family);
  return `${owned ? owned.dir : family}/${name}`;
}

/** "Which skill for which stack": one row per stack of the table, in the table's own order. */
function stackTable(root, manifest, registry) {
  const cell = (text) => String(text).replaceAll("|", "/");
  const lines = [
    "## Which skill for which stack",
    "",
    "The rows come from `stacks/registry.json`. Read a stack's skills in the order given. A skill marked",
    "_not written yet_ has no folder in this package: use the nearest ones instead, and say so.",
    "",
    "| Stack | Skills, in reading order | Nearest, when its own are not written |",
    "|---|---|---|",
  ];
  for (const st of registry.stacks) {
    const skills = st.skills.map((n) => {
      const home = homeOf(manifest, registry, n);
      if (home === null) return `\`${n}\` (built into Claude Code)`;
      return kindOf(join(root, home, "SKILL.md")) === "file" ? `\`${home}\`` : `\`${n}\` _(not written yet)_`;
    });
    const nearest = (st.nearest ?? []).map((n) => `\`${n}\``).join(", ");
    lines.push(`| ${cell(st.label)} (\`${st.id}\`) | ${skills.join(", ") || "—"} | ${nearest || "—"} |`);
  }
  return lines.join("\n");
}
/** What a family's router says above its list of skills. Only `stacks` has something to say. */
const OWNED_HEADERS = { stacks: stackTable };

/**
 * The router of a family whose skills are written in this repository.
 * → its whole text, or null while the family has no skill.
 *
 * >>> RULE: no date and nothing from the machine goes into this text. It depends only on the
 * package's own files, so `--check` can compare it byte for byte with the committed router.
 * >>> WHY it does not say "prefer the copy in ~/.claude/skills", as a mirrored router does: for
 * these skills this package IS the source. A same-name copy on the machine is somebody else's.
 */
export function ownedRouterText(root, manifest, fam) {
  const rows = bundledRows(fam, join(root, fam.dir));
  if (!rows.length) return null;
  // >>> RESTRICTION: no stack table, no router. loadRegistry throws a Fail on a missing or invalid
  // table, and the caller stops before anything is written: a router without its table would send
  // a reader to the wrong guide, and it would look finished.
  const registry = loadRegistry(root);

  // groups come from the stack table, in the order it first names them; a skill it does not list goes last
  const groupOf = (name) => (registry.skills[name]?.family === fam.id ? registry.skills[name].group : null);
  const order = [];
  for (const name of Object.keys(registry.skills)) { const g = groupOf(name); if (g !== null && !order.includes(g)) order.push(g); }
  const sections = order
    .map((g) => ({ g, items: rows.filter((r) => groupOf(r.name) === g) }))
    .filter((x) => x.items.length)
    .map((x) => `### ${x.g}\n\n${x.items.map((r) => renderSkillRow(fam.dir, r)).join("\n\n")}`);
  const rest = rows.filter((r) => groupOf(r.name) === null);
  if (rest.length) sections.push(`### More\n\n${rest.map((r) => renderSkillRow(fam.dir, r)).join("\n\n")}`);

  const header = OWNED_HEADERS[fam.id] ? `${OWNED_HEADERS[fam.id](root, manifest, registry)}\n\n` : "";
  return `# ${fam.title ?? `${fam.id} skills`} — skills written in this package

${rows.length} skill${rows.length === 1 ? "" : "s"} live${rows.length === 1 ? "s" : ""} in [\`${fam.dir}/\`](../${fam.dir}/).

This package is the source of truth for these skills. If a same-name copy exists in
\`~/.claude/skills\`, compare the \`checked:\` dates in both \`references/versions.md\` files and say
which you used.

## Read this file, then ONE topic

This is a **router**. Find the skill, pick the **one topic file** whose line describes what you
need, and open only that path. Open a skill's own \`SKILL.md\` for its overall conventions.

${header}## The skills

${sections.join("\n\n")}

---

_Generated by \`scripts/sync-skills.mjs\` from this package's \`${fam.dir}/\` folder. Do not edit it by hand._
`;
}

/** One printable line of an error's text, for a message of this script. */
const firstLine = (text) => printable(String(text).split("\n")[0]).slice(0, 300);

/** The repo-written families a run covers: all of them, or the one asked for. */
const repoFamilies = (manifest, only) => manifest.ownedFamilies.filter((f) => f.source === "repo" && (only === null || f.id === only));

/** Write the routers of the families written here. A family with no skill yet gets none. */
function writeOwnedRouters(root, manifest, only) {
  for (const fam of repoFamilies(manifest, only)) {
    const text = ownedRouterText(root, manifest, fam);
    if (text === null) { console.log(`${fam.id}: no skill written yet, so no router`); continue; }
    const file = join(root, fam.router);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
    console.log(`${fam.id}: wrote router → ${file}`);
  }
}

/**
 * `--check`: does the package agree with itself? Writes nothing. → the problems found.
 * It covers what depends only on this package: the manifest against the folders and their markers,
 * and the routers of the families written here. A mirrored router is not checked here, because a
 * refresh of it depends on the machine's `~/.claude/skills` (test/sync-skills.test.mjs compares the
 * committed ones with what `--from-package` writes).
 */
export function checkOwned(root, manifest) {
  const problems = [...manifestProblems(root, manifest)];
  for (const fam of manifest.ownedFamilies) {
    const file = join(root, fam.router);
    const have = kindOf(file) === "file" ? readFileSync(file, "utf8") : null;
    // manifestProblems has already named a router that is missing while its family holds a skill
    const named = problems.some((x) => x.startsWith(`${fam.router} is missing`));
    if (fam.source !== "repo") {
      // a vendored family's router is written with the vendored copy; the sync only looks that it is there
      if (have === null && !named) problems.push(`${fam.router} is missing: it is written together with ${fam.dir}/ by ${fam.by}`);
      continue;
    }
    let want;
    try { want = ownedRouterText(root, manifest, fam); }
    catch (e) { if (!(e instanceof Fail)) throw e; problems.push(`${fam.router} cannot be checked: ${firstLine(e.message)}`); continue; }
    if (want === null) { if (have !== null) problems.push(`${fam.router} exists, and ${fam.dir}/ has no skill: delete the router`); }
    else if (have !== null && have !== want) problems.push(`${fam.router} is out of date: run \`node scripts/sync-skills.mjs --family ${fam.id}\``);
    // have === null here: the family holds a skill, so manifestProblems named the missing router above
  }
  return problems;
}

/**
 * Run the sync. → the exit code: 0 done, 1 this machine has no skills folder (or `--check` found a
 * problem), 2 refused (nothing changed).
 * @param {{ root?: string, source?: string, family?: string|null, fromPackage?: boolean, check?: boolean }} [opts]
 */
export function syncSkills({ root = SKILL_ROOT, source = SRC, family = null, fromPackage = false, check = false } = {}) {
  skipped = { files: 0, bytes: 0, trees: [] };
  fitted = { changed: [], needsHand: [], stale: [] };
  const refuse = (lines) => { for (const l of lines) console.error(l); console.error("Nothing was changed."); return 2; };

  let manifest;
  try { manifest = loadManifest(root); } catch (e) {
    if (!(e instanceof Fail)) throw e;
    return refuse([e.message, ...(e.fix ? [`fix: ${e.fix}`] : [])]);
  }
  if (check) {
    const problems = checkOwned(root, manifest);
    for (const line of problems) console.error(line);
    if (problems.length) { console.error(`${problems.length} problem${problems.length === 1 ? "" : "s"}. Nothing was changed.`); return 1; }
    console.log("The skills manifest, the folders and the routers of the families written here agree.");
    return 0;
  }
  const families = FAMILIES.filter((f) => family === null || f.id === family);
  const owned = repoFamilies(manifest, family);
  if (family !== null && !families.length && !owned.length) {
    const vendored = manifest.ownedFamilies.find((f) => f.id === family && f.source !== "repo");
    if (vendored) return refuse([`${vendored.id} is copied in by ${vendored.by}, which also writes its router. The sync does not touch it.`]);
    return refuse([`no family is called "${printable(String(family))}" (mirrored: ${FAMILIES.map((f) => f.id).join(", ")}; written here: ${repoFamilies(manifest, null).map((f) => f.id).join(", ")}).`]);
  }
  // only a mirrored family needs the machine's skills folder
  if (!fromPackage && families.length && kindOf(source) === null) { console.error(`no skills folder at ${source}`); return 1; }

  const { stop, plans } = planSync({ root, source, manifest, families, fromPackage });
  // a router is written with writeFileSync, which would follow a link: every router this run may write is looked at first
  for (const rel of [...plans.map((x) => `references/${x.fam.index}`), ...owned.map((f) => f.router)]) {
    const k = kindOf(join(root, rel));
    if (k !== null && k !== "file") stop.push(`${rel} is a ${k === "link" ? "link" : "folder"}, not a file. The sync writes a router only to a real file.`);
  }
  for (const fam of owned) {
    try { ownedRouterText(root, manifest, fam); }
    catch (e) { if (!(e instanceof Fail)) throw e; stop.push(`${fam.router} cannot be written: ${firstLine(e.message)}`); }
  }
  if (kindOf(join(root, "references")) === "link") stop.push("references is a link, not a folder. The sync writes routers only into a real folder of this package.");
  if (stop.length) return refuse(stop);

  let grandTotal = 0;
  const changed = [];   // the mirrored families whose router is written, once every folder is in its final state
  for (const plan of plans) {
    const { fam, dest } = plan;
    for (const line of plan.skipped) console.log(`${fam.id}: ${line}`);
    for (const name of plan.kept) console.log(`${fam.id}: kept (authored): ${fam.dir}/${name}`);
    // --from-package regenerates from what is bundled: a family with no folder has nothing to regenerate
    if (fromPackage && kindOf(dest) === null) { console.log(`${fam.id}: nothing bundled, skipped`); continue; }
    if (plan.left.length) console.warn(`${fam.id}: left alone (not written by the sync, and no ${AUTHORED_MARK} file): ${plan.left.map((n) => `${fam.dir}/${n}`).join(", ")}. Add an ${AUTHORED_MARK} file to a skill written here, or delete a stale copy by hand.`);
    if (!fromPackage && plan.mirror.length === 0 && plan.remove.length === 0) {
      console.warn(`(no ${fam.id} skills to copy from ${source} — leaving the existing bundle alone)`);
      continue;
    }

    for (const r of plan.remove) {
      removeChild(join(dest, r.name));
      if (r.why === "gone") console.log(`${fam.id}: removed (no longer in ${source}): ${fam.dir}/${r.name}`);
      if (r.why === "transferred") console.log(`${fam.id}: removed (transferred, its replacement is written): ${fam.dir}/${r.name}`);
    }
    mkdirSync(dest, { recursive: true });
    for (const name of plan.mirror) {
      copyTree(join(source, name), join(dest, name));
      fitBundledDescription(join(dest, name, "SKILL.md"), name);
    }
    // the record names what the sync wrote and is still here; a folder nobody recorded is never the sync's to delete
    if (plan.record !== null || plan.mirror.length) {
      const names = new Set([...(plan.record ?? []), ...plan.mirror]);
      // an authored folder is never the sync's, whether its marker file or the manifest says so
      for (const n of [...names]) if (kindOf(join(dest, n)) !== "dir" || kindOf(join(dest, n, AUTHORED_MARK)) !== null || isAuthoredInMirrored(manifest, fam.id, n)) names.delete(n);
      writeRecord(dest, names);
    }

    changed.push(plan);
  }
  /* >>> WHY this order: a router of a family written here says which mirrored skills are in the
     package, and the programming router links to the routers written here. So every folder is put
     in its final state first, then the routers written here, then the mirrored ones. One run is
     then enough: a second run changes nothing. */
  writeOwnedRouters(root, manifest, family);
  for (const { fam, dest } of changed) {
    const rows = bundledRows(fam, dest);
    const indexPath = writeRouter(root, fam, rows, fromPackage, manifest);
    console.log(`${fam.id}: bundled ${rows.length} skills → ${dest}`);
    console.log(`${fam.id}: wrote router → ${indexPath}`);
    grandTotal += rows.length;
  }
  if (plans.length) console.log(`\n${grandTotal} skills bundled in total.`);
  if (fitted.changed.length) {
    console.log(`\nfitted ${fitted.changed.length} descriptions to Claude's 1,024-character limit (bundled copies only; your originals are untouched).`);
  }
  if (fitted.stale.length) {
    console.warn(`\n${fitted.stale.length} hand edits in scripts/description-edits.mjs no longer match (the original was rewritten). Read the new description, then fix or delete the entry:`);
    for (const line of fitted.stale) console.warn(`  ${line}`);
  }
  if (fitted.needsHand.length) {
    console.warn(`\n${fitted.needsHand.length} descriptions still break Claude's limits, and \`npm test\` will fail until they are fixed. Shorten the original, or add an entry to scripts/description-edits.mjs:`);
    for (const line of fitted.needsHand) console.warn(`  ${line}`);
  }
  if (skipped.files || skipped.trees.length) {
    const mb = (skipped.bytes / 1024 / 1024).toFixed(1);
    console.log(`skipped ${skipped.files} non-knowledge files (${mb} MB) and ${skipped.trees.length} vendored/build trees.`);
  }
  return 0;
}

const USAGE = `Usage: node scripts/sync-skills.mjs [--family <id>] [--from-package] [--check]
  --family <id>    only this family: a mirrored one (${FAMILIES.map((f) => f.id).join(", ")}), or one written here (its router only)
  --from-package   copy nothing: regenerate the routers from the folders already in the package
  --check          write nothing: exit 1 if the manifest, the markers or a router of a family written here is out of step
  --root <dir>     (tests) the package tree to write into, in place of this one
  --source <dir>   (tests) the skills folder to read, in place of ~/.claude/skills`;

/**
 * The command line. → the exit code.
 * >>> RULE: an argument this script does not know stops it (exit 2). A mistyped flag must never
 * fall through to the default, which is a run that replaces folders.
 */
export function main(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const value = () => { const v = argv[++i]; if (typeof v !== "string" || v === "" || v.startsWith("--")) throw new Error(`${a} needs a value`); return v; };
    try {
      if (a === "--help" || a === "-h") { console.log(USAGE); return 0; }
      else if (a === "--from-package") opts.fromPackage = true;
      else if (a === "--check") opts.check = true;
      else if (a === "--family") opts.family = value();
      else if (a === "--root") opts.root = resolve(value());
      else if (a === "--source") opts.source = resolve(value());
      else throw new Error(`unknown argument ${JSON.stringify(printable(a))}`);
    } catch (e) {
      console.error(`${e.message}\n${USAGE}\nNothing was changed.`);
      return 2;
    }
  }
  return syncSkills(opts);
}

/* >>> WHY a guard: this file used to do its work the moment it was loaded. A test that imported it
   to read FAMILIES would have run a real sync against the real ~/.claude/skills. Now it runs only
   when it is the program node was started with. */
const startedAs = (() => { try { return pathToFileURL(realpathSync(process.argv[1] ?? "")).href; } catch { return ""; } })();
if (startedAs === pathToFileURL(realpathSync(fileURLToPath(import.meta.url))).href) process.exitCode = main(process.argv.slice(2));
