/**
 * Tech-stack and library detection — which languages, frameworks and databases a project uses,
 * and every dependency WITH its version (the substrate for the dashboard's per-library
 * cheatsheets). Ported from the server's old `indexer.ts`; Cargo is now read with the TOML reader
 * (lib/index/rust.mjs) instead of a regex, so `{ workspace = true }`, path and git dependencies
 * and every crate of a workspace are seen.
 *
 * >>> RESTRICTION (what a "version" may be): a dependency spec can be a URL with a credential in
 * it — `"git+https://ghp_…@github.com/acme/lib.git#v1"` is a common way to pull a private
 * package. Only a version-shaped value is sent; any spec that names a LOCATION is reported by its
 * kind (`git`, `url`, `path`, `workspace`), the way lib/index/rust.mjs reports Cargo's
 * `{ git }` / `{ path }`. Never the raw string.
 * >>> RESTRICTION (links): a manifest is read by name only when it is a regular file in the
 * project folder, or a link to a file of the same kind that git tracks (lib/safeFiles.mjs), so
 * `requirements.txt -> ~/.env` and `requirements.txt -> .env` (git-ignored, in the checkout) send nothing.
 */
import { stat } from "node:fs/promises";
import path from "node:path";
import { readOwnFile } from "../safeFiles.mjs";

const TECH = {
  "React": { url: "https://github.com/facebook/react", kind: "framework" },
  "Next.js": { url: "https://github.com/vercel/next.js", kind: "framework" },
  "Vue": { url: "https://github.com/vuejs/core", kind: "framework" },
  "Svelte": { url: "https://github.com/sveltejs/svelte", kind: "framework" },
  "Angular": { url: "https://github.com/angular/angular", kind: "framework" },
  "Express": { url: "https://github.com/expressjs/express", kind: "framework" },
  "Tailwind CSS": { url: "https://github.com/tailwindlabs/tailwindcss", kind: "framework" },
  "TypeScript": { url: "https://github.com/microsoft/TypeScript", kind: "language" },
  "Node.js": { url: "https://github.com/nodejs/node", kind: "language" },
  "Python": { url: "https://github.com/python/cpython", kind: "language" },
  "Rust": { url: "https://github.com/rust-lang/rust", kind: "language" },
  "Go": { url: "https://github.com/golang/go", kind: "language" },
  "Zig": { url: "https://github.com/ziglang/zig", kind: "language" },
  "Java": { url: "https://github.com/openjdk/jdk", kind: "language" },
  "Ruby": { url: "https://github.com/ruby/ruby", kind: "language" },
  "PHP": { url: "https://github.com/php/php-src", kind: "language" },
  "Docker": { url: "https://github.com/moby/moby", kind: "tool" },
  "PostgreSQL": { url: "https://github.com/postgres/postgres", kind: "database" },
  "SQLite": { url: "https://www.sqlite.org", kind: "database" },
  "MongoDB": { url: "https://github.com/mongodb/mongo", kind: "database" },
  // Rust ecosystem — named from a workspace's Cargo dependencies (CRATE_TECH below).
  "Tokio": { url: "https://github.com/tokio-rs/tokio", kind: "framework" },
  "Axum": { url: "https://github.com/tokio-rs/axum", kind: "framework" },
  "Actix Web": { url: "https://github.com/actix/actix-web", kind: "framework" },
  "Rocket": { url: "https://github.com/rwf2/Rocket", kind: "framework" },
  "Tauri": { url: "https://github.com/tauri-apps/tauri", kind: "framework" },
  "Bevy": { url: "https://github.com/bevyengine/bevy", kind: "framework" },
  "Leptos": { url: "https://github.com/leptos-rs/leptos", kind: "framework" },
  "Yew": { url: "https://github.com/yewstack/yew", kind: "framework" },
  "Tonic": { url: "https://github.com/hyperium/tonic", kind: "framework" },
};
const DEP_MAP = {
  react: "React", next: "Next.js", vue: "Vue", svelte: "Svelte", "@angular/core": "Angular",
  express: "Express", tailwindcss: "Tailwind CSS", typescript: "TypeScript",
  pg: "PostgreSQL", mongodb: "MongoDB", mongoose: "MongoDB",
};
/** Cargo dependency → the tech it implies. */
export const CRATE_TECH = {
  tokio: "Tokio", axum: "Axum", "actix-web": "Actix Web", rocket: "Rocket", tauri: "Tauri",
  bevy: "Bevy", leptos: "Leptos", yew: "Yew", tonic: "Tonic",
  "tokio-postgres": "PostgreSQL", postgres: "PostgreSQL", rusqlite: "SQLite", mongodb: "MongoDB",
};
const has = async (p) => { try { await stat(p); return true; } catch { return false; } };

/** @param {string[]} extra names detected elsewhere (e.g. "Rust" for a nested Cargo workspace). */
export async function detectTech(root, extra = []) {
  const found = new Set();
  const add = (n) => { if (TECH[n]) found.add(n); };
  if (await has(path.join(root, "package.json"))) {
    add("Node.js");
    try {
      const pkg = JSON.parse(readOwnFile(path.join(root, "package.json"), root) ?? "");
      const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
      for (const d of Object.keys(deps)) if (DEP_MAP[d]) add(DEP_MAP[d]);
    } catch { /* Node.js already added */ }
  }
  const markers = [
    ["tsconfig.json", "TypeScript"], ["Cargo.toml", "Rust"], ["go.mod", "Go"],
    ["requirements.txt", "Python"], ["pyproject.toml", "Python"], ["setup.py", "Python"],
    ["pom.xml", "Java"], ["build.gradle", "Java"], ["Gemfile", "Ruby"], ["composer.json", "PHP"],
    ["Dockerfile", "Docker"], ["build.zig", "Zig"],
  ];
  for (const [file, tech] of markers) if (await has(path.join(root, file))) add(tech);
  for (const n of extra) add(n);
  return [...found].map((name) => ({ name, ...TECH[name] }));
}

const KNOWN_FRAMEWORK = new Set(["react", "next", "vue", "svelte", "@angular/core", "express", "fastify", "koa", "@nestjs/core", "tailwindcss", "astro", "solid-js", "preact", "@remix-run/react"]);
const KNOWN_TOOL = new Set(["typescript", "eslint", "prettier", "vite", "webpack", "rollup", "esbuild", "jest", "vitest", "playwright", "tsx", "@types/node"]);
export const cleanVer = (v) => String(v).replace(/^[\^~>=<\s]+/, "").split(" ")[0].trim();

/**
 * An npm dependency spec → the version to report: `^1.2.3` → `1.2.3`, a dist-tag as it is, and a
 * kind word for anything that is a location (see the RESTRICTION above).
 */
export function depVersion(spec) {
  const raw = String(spec ?? "").trim();
  const alias = /^npm:(?:@[^@/\s]+\/)?[^@/\s]+@(.+)$/i.exec(raw);         // npm:other-name@^1.2
  const s = alias ? alias[1].trim() : raw;
  const v = cleanVer(s);
  if (/^[\w.*+-]*$/.test(v)) return v;                                    // 1.2.3, 2.0.0-rc.1, 1.x, *, latest
  if (/^(?:file|link|portal):|^(?:\.{0,2}|~)\//i.test(s)) return "path";              // before the `user/repo` shorthand: ../x is a path
  if (/^(?:git[+:@]|github:|gitlab:|bitbucket:|gist:)|\.git(?:#|$)/i.test(s) || /^[\w.-]+\/[\w.-]+(?:#\S*)?$/.test(s)) return "git";
  if (/^workspace:/i.test(s)) return "workspace";
  return "url";
}
const libKind = (name) => (KNOWN_FRAMEWORK.has(name) ? "framework" : KNOWN_TOOL.has(name) ? "tool" : "library");

/**
 * @param {object[]} cargoLibs libraries already read from the Cargo workspace (lib/index/rust.mjs)
 */
export async function detectLibraries(root, cargoLibs = []) {
  const libs = [];
  const seen = new Set();
  const push = (name, version, kind, url, source, dev) => {
    const k = name + "|" + source;
    if (name && !seen.has(k)) { seen.add(k); libs.push({ name, version, kind, url, source, dev }); }
  };
  // a link may lead to a tracked file of the same kind in the checkout — never out of it, never to a local secret
  const read = async (f) => readOwnFile(path.join(root, f), root);

  const pkgRaw = await read("package.json");
  if (pkgRaw) try {
    const pkg = JSON.parse(pkgRaw);
    for (const [scope, dev] of [["dependencies", false], ["devDependencies", true]])
      for (const [name, ver] of Object.entries(pkg[scope] || {}))
        push(name, depVersion(ver), libKind(name), `https://www.npmjs.com/package/${name}`, "package.json", dev);
  } catch { /* malformed package.json */ }

  for (const l of cargoLibs) push(l.name, l.version, l.kind, l.url, "Cargo.toml", l.dev);

  const req = await read("requirements.txt");
  if (req) for (const line of req.split("\n")) { const m = /^\s*([A-Za-z0-9][A-Za-z0-9_.-]*)\s*[=><~!]+\s*([\d][\d.]*)/.exec(line); if (m) push(m[1], m[2], "library", `https://pypi.org/project/${m[1]}`, "requirements.txt", false); }

  const gomod = await read("go.mod");
  if (gomod) for (const m of gomod.matchAll(/^\s*([\w./-]+)\s+v([\d][\d.]*\S*)/gm)) { const short = m[1].split("/").pop() || m[1]; push(short, m[2], "library", `https://pkg.go.dev/${m[1]}`, "go.mod", false); }

  return libs.sort((a, b) => (a.dev === b.dev ? 0 : a.dev ? 1 : -1) || a.name.localeCompare(b.name));
}
