#!/usr/bin/env node
/**
 * vendor-design-skills — copy the UI/UX Pro Max skill set into `design/`.
 *
 *   node scripts/vendor-design-skills.mjs <path to a checkout of nextlevelbuilder/ui-ux-pro-max-skill>
 *
 * Reads `<checkout>/.claude/skills/<name>/` for each of the seven skills below and replaces
 * `design/<name>/` here with a filtered copy. Then it writes `design/VENDORED.json` (the upstream
 * commit, its version and a sha256 for every file) and copies the upstream LICENSE to
 * `design/LICENSE.ui-ux-pro-max`. `design/VENDORED.md` is written by a person and says how to
 * refresh; this script never touches it.
 *
 * >>> WHY a script and not a one-off copy: the upstream project ships often. A refresh must be one
 * command whose result can be diffed and reviewed, not a hand copy that drifts.
 *
 * >>> RESTRICTION (the checkout is untrusted input): this script only READS files from it. It does
 * not run git, Python or npm there — a cloned repository's own config can make even `git status`
 * execute a program (core.fsmonitor). The commit is read from `.git/HEAD` and the refs by hand.
 * Symbolic links are never followed, and only the file types a skill needs are copied.
 *
 * >>> RULE: only the seven folders named in SKILLS are removed and rewritten. Anything else in
 * `design/` (VENDORED.md, a README) is left as it is.
 */
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const DEST = path.join(here, "..", "design");
const UPSTREAM_URL = "https://github.com/nextlevelbuilder/ui-ux-pro-max-skill";

/** The skills the upstream installs into `.claude/skills/`. Order is the order shown in docs. */
export const SKILLS = ["ui-ux-pro-max", "design-system", "ui-styling", "design", "brand", "banner-design", "slides"];

/* What a skill needs at run time: its instructions, its data, its helper scripts, its fonts and
   their licences. Everything else (images, archives, binaries) stays upstream. */
const KEEP_EXT = new Set([".md", ".csv", ".json", ".txt", ".py", ".cjs", ".mjs", ".js", ".ttf", ".otf", ".woff2", ".html", ".css", ".svg"]);
/* Folders that are the upstream's own development tooling, not part of a skill. */
const SKIP_DIR = new Set(["tests", "__pycache__", "node_modules", ".pytest_cache", ".git"]);
const SKIP_FILE = /^(\.coverage|\.env.*|\.DS_Store)$/i;
const MAX_FILE = 8 * 1024 * 1024;

function readCommit(checkout) {
  const git = path.join(checkout, ".git");
  try {
    const head = readFileSync(path.join(git, "HEAD"), "utf8").trim();
    if (/^[0-9a-f]{40}$/.test(head)) return head;
    const ref = /^ref: (refs\/[\w./-]+)$/.exec(head)?.[1];
    if (!ref || ref.includes("..")) return "unknown";
    const loose = path.join(git, ref);
    if (existsSync(loose)) return readFileSync(loose, "utf8").trim().slice(0, 40);
    const packed = readFileSync(path.join(git, "packed-refs"), "utf8");
    return packed.split("\n").find((l) => l.endsWith(` ${ref}`))?.slice(0, 40) ?? "unknown";
  } catch {
    return "unknown";
  }
}

function readVersion(checkout) {
  try {
    const v = JSON.parse(readFileSync(path.join(checkout, "skill.json"), "utf8")).version;
    return typeof v === "string" && /^[\w.+-]{1,40}$/.test(v) ? v : "unknown";
  } catch {
    return "unknown";
  }
}

/** Copy `from` → `to`, filtered. Returns the copied files as `{ path, bytes, sha256 }` (path relative to design/). */
function copyFiltered(from, to, rel, out, skipped) {
  mkdirSync(to, { recursive: true });
  for (const e of readdirSync(from, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const s = path.join(from, e.name), d = path.join(to, e.name), r = `${rel}/${e.name}`;
    const st = lstatSync(s);
    if (st.isSymbolicLink()) { skipped.push(`${r} (link)`); continue; }
    if (st.isDirectory()) {
      if (SKIP_DIR.has(e.name)) { skipped.push(`${r}/ (dev tooling)`); continue; }
      copyFiltered(s, d, r, out, skipped);
      continue;
    }
    if (!st.isFile()) continue;
    if (SKIP_FILE.test(e.name) || !KEEP_EXT.has(path.extname(e.name).toLowerCase())) { skipped.push(r); continue; }
    if (st.size > MAX_FILE) { skipped.push(`${r} (over ${MAX_FILE} bytes)`); continue; }
    const buf = readFileSync(s);
    writeFileSync(d, buf);
    out.push({ path: r, bytes: buf.length, sha256: createHash("sha256").update(buf).digest("hex") });
  }
}

export function vendor(checkout, { dest = DEST, now = new Date() } = {}) {
  const src = path.join(checkout, ".claude", "skills");
  const missing = SKILLS.filter((n) => !existsSync(path.join(src, n, "SKILL.md")));
  if (missing.length) throw new Error(`not an ui-ux-pro-max-skill checkout: missing ${missing.map((n) => `.claude/skills/${n}/SKILL.md`).join(", ")}`);
  mkdirSync(dest, { recursive: true });
  const files = [], skipped = [];
  for (const name of SKILLS) {
    rmSync(path.join(dest, name), { recursive: true, force: true });
    copyFiltered(path.join(src, name), path.join(dest, name), name, files, skipped);
  }
  copyFileSync(path.join(checkout, "LICENSE"), path.join(dest, "LICENSE.ui-ux-pro-max"));
  const manifest = {
    upstream: UPSTREAM_URL,
    commit: readCommit(checkout),
    version: readVersion(checkout),
    vendoredAt: now.toISOString().slice(0, 10),
    skills: SKILLS,
    files: files.length,
    bytes: files.reduce((n, f) => n + f.bytes, 0),
    skipped,
    sha256: Object.fromEntries(files.map((f) => [f.path, f.sha256])),
  };
  writeFileSync(path.join(dest, "VENDORED.json"), JSON.stringify(manifest, null, 2) + "\n");
  return manifest;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const checkout = process.argv[2];
  if (!checkout) {
    console.error("usage: node scripts/vendor-design-skills.mjs <checkout of nextlevelbuilder/ui-ux-pro-max-skill>");
    process.exit(2);
  }
  try {
    const m = vendor(path.resolve(checkout));
    console.log(`design/: ${m.skills.length} skills, ${m.files} files, ${(m.bytes / 1048576).toFixed(1)} MB from ${m.upstream} @ ${m.commit.slice(0, 12)} (v${m.version}); ${m.skipped.length} paths left out — see design/VENDORED.json`);
  } catch (e) {
    console.error(`vendor-design-skills: ${e.message}`);
    process.exit(1);
  }
}
