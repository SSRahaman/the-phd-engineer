/**
 * A throwaway package tree that holds a COPY of the skills sync, and a way to run that copy.
 *
 * >>> RULE: no test runs the real `scripts/sync-skills.mjs`. The real script writes into its own
 * package and reads the real `~/.claude/skills`; a test may do neither. The copy's own package is a
 * temp folder, so even a sync whose `--root` flag or start-up guard were broken could only change
 * that temp folder. Every run also gets a made-up home folder.
 */
import { spawnSync } from "node:child_process";
import { cpSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { PACKAGE_ROOT, tempDir, writeTree } from "./fixtures.mjs";

/** A manifest for fixtures: three owned families, the `nextjs` transfer, one installed design skill. */
export const fixtureManifest = () => ({
  version: 1,
  ownedFamilies: [
    { id: "design", dir: "design", router: "references/design-skills.md", source: "vendor", by: "scripts/vendor-design-skills.mjs" },
    { id: "stacks", dir: "stacks", router: "references/stack-skills.md", source: "repo", title: "Stack expertise" },
    { id: "frappe", dir: "frappe", router: "references/frappe-skills.md", source: "repo" },
  ],
  authoredInMirrored: [],
  transferred: [{ name: "nextjs", from: "programming", to: "stacks", on: "2026-12-16", why: "Written in this repository now." }],
  installTopLevel: [{ family: "design", name: "brand" }],
  installOnRequest: [],
});

/**
 * @param {Record<string,string>} [files] files of the package, by relative path
 * @param {{ manifest?: object|null }} [o] `null`: no manifest at all; left out: the fixture manifest
 * @returns {string} the package root; it holds `scripts/sync-skills.mjs` and the `lib/` it imports
 */
export function syncPackage(files = {}, { manifest = fixtureManifest() } = {}) {
  const pkg = tempDir("phd-sync-");
  for (const f of ["scripts/sync-skills.mjs", "scripts/description-edits.mjs"]) {
    mkdirSync(path.dirname(path.join(pkg, f)), { recursive: true });
    cpSync(path.join(PACKAGE_ROOT, f), path.join(pkg, f));
  }
  cpSync(path.join(PACKAGE_ROOT, "lib"), path.join(pkg, "lib"), { recursive: true });
  mkdirSync(path.join(pkg, "references"), { recursive: true });
  if (manifest !== null) writeFileSync(path.join(pkg, "skills.manifest.json"), JSON.stringify(manifest));
  writeTree(pkg, files);
  return pkg;
}

/**
 * The package's real stack table, as a fixture file: a router of a family written here is not
 * written without a valid table, and a made-up one would have to repeat every legacy row.
 * `edit` may change the parsed copy first.
 */
export function registryText(edit = null) {
  const json = JSON.parse(readFileSync(path.join(PACKAGE_ROOT, "stacks", "registry.json"), "utf8"));
  edit?.(json);
  return JSON.stringify(json);
}

const env = (home) => ({ PATH: process.env.PATH, HOME: home, USERPROFILE: home });

/** Run the copy in `pkg`. → `{ status, out, err, home }`. `home` is made up unless one is handed in. */
export function runSync(pkg, args = [], { home = tempDir("phd-home-") } = {}) {
  const r = spawnSync(process.execPath, [path.join(pkg, "scripts", "sync-skills.mjs"), ...args], { env: env(home), cwd: pkg, encoding: "utf8", timeout: 60_000 });
  return { status: r.status, out: r.stdout, err: r.stderr, home };
}

/** Run a few lines of module code that may `import` the copy as `sync` and the manifest reader as `manifestLib`. */
export function inChild(pkg, code, { home = tempDir("phd-home-") } = {}) {
  const url = (rel) => JSON.stringify(pathToFileURL(path.join(pkg, rel)).href);
  const src = `const sync = await import(${url("scripts/sync-skills.mjs")}); const manifestLib = await import(${url("lib/skillsManifest.mjs")});\n${code}`;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", src], { env: env(home), cwd: pkg, encoding: "utf8", timeout: 60_000 });
  return { status: r.status, out: r.stdout, err: r.stderr };
}

/** Everything under `dir`, links not followed: `{ "a/b.md": "text", "a/link": "→ target", "empty/": "" }`. */
export function snapshot(dir) {
  const out = {};
  const walk = (abs, rel) => {
    for (const name of readdirSync(abs).sort()) {
      const p = path.join(abs, name), r = rel ? `${rel}/${name}` : name;
      const st = lstatSync(p);
      if (st.isSymbolicLink()) out[r] = `→ ${readlinkSync(p)}`;
      else if (st.isDirectory()) { out[`${r}/`] = ""; walk(p, r); }
      else out[r] = readFileSync(p, "utf8");
    }
  };
  walk(dir, "");
  return out;
}

/** A small valid `SKILL.md`. */
export const skillMd = (name, body = "Body.") => `---\nname: ${name}\ndescription: Does ${name} things. Use when the work is about ${name}.\n---\n\n# ${name}\n\n${body}\n`;
/** A record as the sync writes it, for a fixture. */
export const recordOf = (...names) => JSON.stringify({ version: 1, names });
