/**
 * Which files the code map reads, and as what language (§4.1).
 *
 * >>> RULE: a file whose extension is not listed here is not mapped (§4.1 "Unknown extensions");
 * it still appears in the project index (`lib/index`). Markdown is listed only for the doc table
 * (§2.6) and never gets a FileRecord. Zig has no rule here on purpose (§20.2, open item 2).
 * >>> WHY a few files by NAME: Frappe's `patches.txt` and a DocType's `<dt>.json` carry links the
 * map needs (§4.2), but `.txt` and `.json` in general are data, not code.
 */
import path from "node:path";

/** Extension (lowercase, with the dot) → language id (`FileRecord.l`). */
export const EXT_LANG = Object.freeze({
  ".ts": "typescript", ".mts": "typescript", ".cts": "typescript",
  ".tsx": "tsx",
  ".js": "javascript", ".jsx": "javascript", ".mjs": "javascript", ".cjs": "javascript",
  ".py": "python", ".pyi": "python",
  ".go": "go",
  ".rs": "rust",
  ".java": "java",
  ".kt": "kotlin", ".kts": "kotlin",
  ".cs": "c_sharp",
  ".c": "c",
  ".cpp": "cpp", ".cc": "cpp", ".cxx": "cpp", ".hpp": "cpp", ".hh": "cpp", ".hxx": "cpp", ".h": "cpp",
  ".php": "php",
  ".rb": "ruby",
  ".swift": "swift",
  ".dart": "dart",
  ".vue": "vue",
  ".svelte": "svelte",
  ".astro": "astro",
  ".css": "css", ".scss": "scss", ".sass": "sass", ".less": "less",
  ".html": "html", ".htm": "html", ".jinja": "html", ".j2": "html", ".ejs": "html", ".hbs": "html",
});

/** Languages whose files go into the styles table only (§2.7); never ranking nodes. */
export const STYLE_LANGS = new Set(["css", "scss", "sass", "less", "html"]);

/** Languages whose script blocks are read as TS/JS (§3.1 Vue / Svelte / Astro). */
export const SFC_LANGS = new Set(["vue", "svelte", "astro"]);

/** Comment and string syntax families the regex extractor masks with. */
export const FAMILY = Object.freeze({
  typescript: "c", tsx: "c", javascript: "c", go: "c", rust: "c", java: "c", kotlin: "c", c_sharp: "c",
  c: "c", cpp: "c", swift: "c", dart: "c", php: "php", python: "py", ruby: "rb",
  vue: "c", svelte: "c", astro: "c",
});

const DOCTYPE_JSON = /(^|\/)doctype\/([^/]+)\/\2\.json$/;

/** Is `rel` a Frappe DocType definition (`<module>/doctype/<dt>/<dt>.json`)? */
export const isDoctypeJson = (rel) => DOCTYPE_JSON.test(rel);

/**
 * The language of a scope-relative path, or null when the map does not read it.
 * `doc` for Markdown (the doc table only); `json` for a DocType; `text` for Frappe's `patches.txt`.
 */
export function langOf(rel) {
  const base = rel.slice(rel.lastIndexOf("/") + 1);
  const ext = path.extname(base).toLowerCase();
  if (ext === ".md") return "doc";
  if (ext === ".json") return isDoctypeJson(rel) ? "json" : null;
  if (base === "patches.txt") return "text";
  return Object.hasOwn(EXT_LANG, ext) ? EXT_LANG[ext] : null;
}

/**
 * Files read for context only, never mapped themselves: they tell the resolver where imports go
 * (§2.5) and the framework rules which framework is in use (§4.2).
 */
export const CONTEXT_NAMES = new Set([
  "package.json", "tsconfig.json", "jsconfig.json", "go.mod", "Cargo.toml", "composer.json",
  "pubspec.yaml", "Package.swift",
]);
export const isContextFile = (rel) => CONTEXT_NAMES.has(rel.slice(rel.lastIndexOf("/") + 1)) || /(^|\/)tsconfig\.[\w.-]+\.json$/.test(rel);

/** §8.3 keep order when over the file cap: 0 source, 1 test, 2 vendored or generated. */
export function keepClass(rel) {
  if (/(^|\/)(vendor|third_party|generated)\//.test(rel) || /\.(gen|pb|min)\.[^/]+$/.test(rel)) return 2;
  if (/(^|\/)(test|tests|__tests__)\//.test(rel) || /(_test|\.test|\.spec)\.[^/]+$/.test(rel)) return 1;
  return 0;
}

/**
 * Every stack id of `stacks/registry.json` must be covered by a row of §4.1 or named here as not
 * mapped; `test/codemap-extract.test.mjs` fails when a new id is in neither list (§4.1 cross-check).
 */
export const REGISTRY_COVERED = Object.freeze([
  "frappe", "laravel", "rails", "django", "fastapi", "flutter", "rust", "electron", "react-native", "nextjs", "nuxt",
  "angular", "svelte", "astro", "vue", "swift", "kotlin", "java", "csharp", "go", "cpp", "react", "nodejs", "php",
  "ruby", "python", "javascript", "vanilla", "typescript", "tailwind", "tauri", "qt", "unity",
  // the SDK stacks are code in a mapped language; nothing language-specific to add
  "claude-api", "ai-gateway",
]);
export const REGISTRY_NOT_MAPPED = Object.freeze({
  zig: "no grammar and no regex rules (§20.2 open item 2)",
  other: "not a language",
  postgres: "a database, not code", mariadb: "a database, not code", mongodb: "a database, not code",
  supabase: "a database service, not code", vector: "a database, not code",
  gcp: "infrastructure, not code", kubernetes: "infrastructure, not code", terraform: "infrastructure, not code",
});
