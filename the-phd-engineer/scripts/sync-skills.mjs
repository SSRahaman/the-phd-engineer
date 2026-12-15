#!/usr/bin/env node
/**
 * Bundle the DevOps skill family into this skill.
 *
 * Copies every `~/.claude/skills/*-devops/` skill into `devops/<name>/` here, then
 * generates `references/devops-skills.md` — the router Claude reads to pick the right
 * one. Bundling (rather than linking) is deliberate: the-phd-engineer is installed via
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
 * Usage: node scripts/sync-skills.mjs
 */
import { readdirSync, statSync, mkdirSync, copyFileSync, readFileSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { fitSkillMd } from "../lib/skillDescription.mjs";
import { DESCRIPTION_EDITS } from "./description-edits.mjs";

const SKILL_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SRC = join(homedir(), ".claude", "skills");
const DEST = join(SKILL_ROOT, "devops");
const INDEX = join(SKILL_ROOT, "references", "devops-skills.md");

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

let skipped = { files: 0, bytes: 0, trees: [] };

/* >>> WHY the bundled copy's description is fitted right after the copy: Claude allows a skill
   description of at most 1,024 characters with no angle brackets. Claude Code on one machine is
   forgiving, so the originals drift past that, but claude.ai, the API and this project's Skills
   library refuse such a skill. This bundle is deleted and copied again on every run, so the fit
   has to happen here or it is lost at the next sync (lib/skillDescription.mjs says what it does).
   >>> RULE: only the copy under this package is rewritten. Never the original in ~/.claude/skills. */
const fitted = { changed: [], needsHand: [], stale: [] };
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
    if (entry === ".DS_Store" || entry.startsWith("._")) continue;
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
const FAMILIES = [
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
  /* Frappe is EXCLUDED for now (user decision, 2026-07-24): even with the
     knowledge-only filter the family is ~12 MB — more than twice everything else
     combined — because several skills carry large vendored reference sets. The
     definition stays so it can be switched back on by setting `enabled: true`; the
     skills remain available on any machine that has them installed locally. */
  {
    id: "frappe",
    enabled: false,
    title: "Frappe / ERPNext expertise",
    dir: "frappe",
    index: "frappe-skills.md",
    match: (n) => n.startsWith("frappe-"),
    lead: `Frappe has strong conventions and a lot of framework surface: DocTypes, hooks,
permissions, workflows, background jobs, reports, client scripts. Guessing produces
code that works once and breaks on upgrade. Read the matching skill BEFORE writing
Frappe code, and prefer the framework's own primitive over a hand-rolled one.

The repo's own skill (if it has one) still outranks these — a project's house rules beat
generic framework advice.`,
    groups: [
      ["Building the app", (n) => /^frappe-(app-dev|app-development|doctype|workflow|state-machine|web-form)/.test(n)],
      ["APIs & integration", (n) => /^frappe-(api|external-api|webhook|client-script|integration)/.test(n)],
      ["Data & migration", (n) => /^frappe-(data-migration|fixture|report)/.test(n)],
      ["Testing & quality", (n) => /^frappe-(unit-test|integration-test|performance)/.test(n)],
      ["Docs & conventions", (n) => /^frappe-(documentation|alert)/.test(n)],
    ],
  },
];

if (!existsSync(SRC)) { console.error(`no skills folder at ${SRC}`); process.exit(1); }
const all = readdirSync(SRC).filter((n) => { try { return statSync(join(SRC, n)).isDirectory(); } catch { return false; } });

let grandTotal = 0;
for (const fam of FAMILIES) {
  if (fam.enabled === false) { console.log(`${fam.id}: skipped (disabled in FAMILIES)`); continue; }
  const names = all.filter(fam.match).sort();
  const dest = join(SKILL_ROOT, fam.dir);
  const indexPath = join(SKILL_ROOT, "references", fam.index);
  if (!names.length) { console.warn(`(no ${fam.id} skills found — leaving the existing bundle alone)`); continue; }

  rmSync(dest, { recursive: true, force: true }); // clean bundle — removed skills disappear
  const rows = [];
  for (const name of names) {
    copyTree(join(SRC, name), join(dest, name));
    fitBundledDescription(join(dest, name, "SKILL.md"), name);
    const skillMd = join(SRC, name, "SKILL.md");
    const fm = existsSync(skillMd) ? frontmatter(readFileSync(skillMd, "utf8")) : {};
    const refDir = join(SRC, name, "references");
    const refs = existsSync(refDir)
      ? readdirSync(refDir).filter((f) => f.endsWith(".md")).sort()
        .map((f) => ({ file: f, ...(topicOf(join(refDir, f)) || { title: f, blurb: "" }) }))
      : [];
    rows.push({ name, description: gist(fm.description || "_(no description in its frontmatter)_"), refs });
  }

  // One entry per skill: what it's for, then its TOPICS — each a direct path so the
  // reader opens a single file instead of the whole skill.
  const renderSkill = (r) => {
    const head = `#### \`${r.name}\`\n\n${r.description}`;
    if (!r.refs.length) return `${head}\n\n_Read:_ \`${fam.dir}/${r.name}/SKILL.md\``;
    const topics = r.refs
      .map((t) => `  - \`${fam.dir}/${r.name}/references/${t.file}\` — **${t.title}**${t.blurb ? `: ${t.blurb}` : ""}`)
      .join("\n");
    return `${head}\n\n_Topics — open only what you need:_\n${topics}`;
  };

  const used = new Set();
  const sections = fam.groups.map(([title, match]) => {
    const items = rows.filter((r) => !used.has(r.name) && match(r.name));
    items.forEach((r) => used.add(r.name));
    return items.length ? `### ${title}\n\n${items.map(renderSkill).join("\n\n")}` : "";
  }).filter(Boolean);
  const rest = rows.filter((r) => !used.has(r.name));
  if (rest.length) sections.push(`### More\n\n${rest.map(renderSkill).join("\n\n")}`);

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

${fam.lead}

If a skill of the same name is also installed on the machine (\`~/.claude/skills/<name>\`),
prefer that copy: it is refreshed monthly and may be newer than this bundle.

## The family

${sections.join("\n\n")}

---

_Generated by \`scripts/sync-skills.mjs\` on ${new Date().toISOString().slice(0, 10)},
from \`~/.claude/skills\`. Re-run it (or reinstall the package) to refresh._
`);

  console.log(`${fam.id}: bundled ${rows.length} skills → ${dest}`);
  console.log(`${fam.id}: wrote router → ${indexPath}`);
  grandTotal += rows.length;
}
console.log(`\n${grandTotal} skills bundled in total.`);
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
