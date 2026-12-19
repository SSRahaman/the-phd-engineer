#!/usr/bin/env node
/**
 * Copy the code-map engine into the dashboard (§19.3): `lib/codemap/engine/*` → the dashboard's
 * `src/lib/codemap/engine/*`, each file with one generated first line in front.
 *
 *   node scripts/sync-codemap-engine.mjs           write the copy
 *   node scripts/sync-codemap-engine.mjs --check   write nothing; exit 1 when the copy differs
 *
 * Exit codes: 0 done (or in step), 1 `--check` found a difference, 2 refused and nothing changed.
 *
 * >>> RULE: the engine is authored only here. The dashboard's copy is generated; its test
 * (`codemapEngineCopy.test.ts`) compares every file after its first line with this folder.
 * >>> RESTRICTION: it plans first and refuses before writing anything: no dashboard package next
 * to this one, a link anywhere on the way to the target folder or at a target file, a target file
 * that is not one this script wrote (no generated first line), an unknown argument. It removes
 * only files it generated whose original is gone. It never follows a link.
 * Importing this file runs nothing (the test imports `plan` and `apply`).
 */
import { lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const PACKAGE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const SOURCE = path.join(PACKAGE, "lib", "codemap", "engine");
export const DASHBOARD = path.resolve(PACKAGE, "..", "the-phd-engineer-project-dashboard");
export const TARGET = path.join(DASHBOARD, "src", "lib", "codemap", "engine");

/** The generated first line of a copied file (exact, §19.3; Markdown gets the same words as a comment). */
export function firstLine(file) {
  const words = `GENERATED from the-phd-engineer/lib/codemap/engine/${file} by scripts/sync-codemap-engine.mjs — edit the original, then re-run.`;
  return file.endsWith(".md") ? `<!-- ${words} -->` : `// ${words}`;
}
const COPIED = (name) => /\.(?:mjs|d\.ts|md)$/.test(name);
const isGenerated = (text) => /^(?:\/\/ |<!-- )GENERATED from the-phd-engineer\/lib\/codemap\/engine\//.test(text);

const kind = (p) => {
  try {
    const st = lstatSync(p);
    return st.isSymbolicLink() ? "link" : st.isDirectory() ? "dir" : st.isFile() ? "file" : "other";
  } catch (e) {
    if (e.code === "ENOENT" || e.code === "ENOTDIR") return "none";
    throw e;
  }
};

/**
 * What a run would do: `{ refuse, writes: [{ file, text }], removes: [file], same: [file] }`.
 * `refuse` is a sentence, or null. Reads only; changes nothing.
 * @param {{ source?: string, target?: string, dashboard?: string }} [dirs] for tests: made-up folders
 */
export function plan({ source = SOURCE, target = TARGET, dashboard = DASHBOARD } = {}) {
  const out = { refuse: null, writes: [], removes: [], same: [] };
  const stop = (why) => ({ ...out, refuse: why });
  if (kind(path.join(dashboard, "package.json")) !== "file") return stop(`no dashboard package at ${dashboard}`);
  if (kind(source) !== "dir") return stop(`no engine folder at ${source}`);
  // every folder from the dashboard down to the target must be a real folder (or not exist yet)
  const rel = path.relative(dashboard, target);
  if (rel.startsWith("..") || path.isAbsolute(rel)) return stop("the target is not inside the dashboard package");
  let at = dashboard;
  if (kind(at) !== "dir") return stop(`${at} is not a folder`);
  for (const seg of rel.split(path.sep).filter(Boolean)) {
    at = path.join(at, seg);
    const k = kind(at);
    if (k === "none") break;
    if (k !== "dir") return stop(`${at} is a ${k === "link" ? "link" : "file"}, not a folder; nothing was written`);
  }
  const files = readdirSync(source).filter((n) => COPIED(n) && kind(path.join(source, n)) === "file").sort();
  for (const file of files) {
    const text = `${firstLine(file)}\n${readFileSync(path.join(source, file), "utf8")}`;
    const dest = path.join(target, file);
    const k = kind(dest);
    if (k === "none") { out.writes.push({ file, text }); continue; }
    if (k !== "file") return stop(`${dest} is a ${k}; nothing was written`);
    const now = readFileSync(dest, "utf8");
    if (!isGenerated(now)) return stop(`${dest} was not written by this script (no generated first line); nothing was written`);
    if (now === text) out.same.push(file); else out.writes.push({ file, text });
  }
  if (kind(target) === "dir") {
    for (const name of readdirSync(target).sort()) {
      if (files.includes(name)) continue;
      const p = path.join(target, name);
      if (kind(p) === "file" && isGenerated(readFileSync(p, "utf8"))) out.removes.push(name);
    }
  }
  return out;
}

/** Carry out a plan: each file written to a temp name and renamed into place. */
export function apply(p, { target = TARGET } = {}) {
  if (p.refuse) throw new Error(p.refuse);
  mkdirSync(target, { recursive: true });
  for (const { file, text } of p.writes) {
    const tmp = path.join(target, `.${file}.${process.pid}.tmp`);
    writeFileSync(tmp, text);
    renameSync(tmp, path.join(target, file));
  }
  for (const file of p.removes) unlinkSync(path.join(target, file));
}

export function main(argv) {
  const check = argv.includes("--check");
  const unknown = argv.filter((a) => a !== "--check");
  if (unknown.length) {
    process.stderr.write(`unknown argument: ${unknown[0]}\nusage: node scripts/sync-codemap-engine.mjs [--check]\n`);
    return 2;
  }
  const p = plan();
  if (p.refuse) { process.stderr.write(`refused: ${p.refuse}\n`); return 2; }
  if (check) {
    const stale = [...p.writes.map((w) => w.file), ...p.removes];
    if (!stale.length) { process.stdout.write(`the dashboard's engine copy is in step (${p.same.length} files)\n`); return 0; }
    process.stdout.write(`the dashboard's engine copy differs: ${stale.join(", ")}\nrun: node scripts/sync-codemap-engine.mjs\n`);
    return 1;
  }
  apply(p);
  process.stdout.write(`wrote ${p.writes.length}, removed ${p.removes.length}, unchanged ${p.same.length}\n`);
  return 0;
}

const invoked = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invoked) process.exitCode = main(process.argv.slice(2));
