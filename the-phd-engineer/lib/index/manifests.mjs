/**
 * Manifest readers — what a project DECLARES it depends on, for every ecosystem the stack registry
 * knows (`stacks/registry.json`). Each reader is a pure function `(text) → { deps, extra? }`, where
 * a dep is `{ ecosystem, name, version, dev }`. Nothing here opens a file, runs a tool, follows an
 * include or resolves a network name: the caller reads the text (after an `lstat` size check, and
 * only through `readOwnFile`, lib/safeFiles.mjs) and hands it over.
 *
 * >>> WHY one module: stack detection (lib/stacks.mjs) and the library list (lib/index/tech.mjs)
 * must agree on what a manifest says. Two parsers of `pyproject.toml` would drift.
 *
 * >>> RESTRICTION (what a "version" may be): a dependency spec can be a location with a credential
 * in it (`git+https://token@host/repo.git`, a private index URL, a Maven repository). Only a
 * version-shaped value leaves a reader. A spec that names a LOCATION becomes a kind word: `git`,
 * `url`, `path`, `workspace`, `property` (a build variable), `sdk` (Flutter's own SDK). The raw
 * string never does. The places a manifest keeps its sources and credentials are not read at all:
 * `[tool.uv.sources]`, `[[tool.uv.index]]`, `[[tool.poetry.source]]`, Composer's `repositories` and
 * `config`, a Gemfile's `source`, Maven's `<repositories>` / `<distributionManagement>` /
 * `<servers>`, Gradle's `repositories { }` and `credentials { }`, vcpkg's `registries`, and the URL
 * of a Swift package (only its last path segment, the package identity, is kept).
 *
 * >>> RESTRICTION (names): a name that is not made of the characters its ecosystem allows is
 * dropped, not cleaned. A dropped name cannot carry markup, an escape sequence or an instruction
 * into the terminal, the index or the session brief.
 *
 * >>> RULE (time): every pattern is linear. No pattern has two adjacent parts that can both match
 * the same run of characters, each is applied to one line (lines over `LINE_CAP` are skipped) or to
 * a window of bounded length, and a text over `MAX_MANIFEST_BYTES` is not read. The tests feed each
 * reader a hostile half-megabyte file and hold it to a time limit.
 */
import { normaliseDep } from "../stacksRegistry.mjs";
import { tryParseToml } from "./toml.mjs";

/** A manifest larger than this is not a manifest a person wrote. The caller checks the size before reading. */
export const MAX_MANIFEST_BYTES = 512 * 1024;
/** Dependencies kept from one manifest (the design's cap table, stacks.md §3.7); a generated file that declares more is cut here. */
export const MAX_DEPS = 400;
const LINE_CAP = 2000;
const WINDOW = 4096;

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const isStr = (v) => typeof v === "string";
const EMPTY = Object.freeze({ deps: Object.freeze([]) });
/** A version as it may be sent: digits, letters and the few marks versions use. Anything else is not one. */
const SHAPED = /^[0-9A-Za-z][0-9A-Za-z.*+_-]{0,59}$/;
const shaped = (v) => (isStr(v) && SHAPED.test(v) ? v : "");

/** Per ecosystem: the characters a name may be made of. */
const NAME = {
  npm: /^(?:@[A-Za-z0-9~][A-Za-z0-9._~-]{0,99}\/)?[A-Za-z0-9~][A-Za-z0-9._~-]{0,113}$/,
  pypi: /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/,
  cargo: /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/,
  go: /^[A-Za-z0-9][A-Za-z0-9._~/-]{0,299}$/,
  maven: /^[A-Za-z0-9_][A-Za-z0-9._-]{0,99}:[A-Za-z0-9_][A-Za-z0-9._-]{0,99}$/,
  gradlePlugin: /^[A-Za-z][A-Za-z0-9._-]{0,99}$/,
  nuget: /^[A-Za-z0-9_][A-Za-z0-9._-]{0,99}$/,
  composer: /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}\/[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/,
  gem: /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/,
  pub: /^[A-Za-z_][A-Za-z0-9_]{0,63}$/,
  spm: /^[a-z0-9][a-z0-9._-]{0,99}$/,
  vcpkg: /^[a-z0-9][a-z0-9-]{0,99}$/,
  conan: /^[A-Za-z0-9_][A-Za-z0-9_+.-]{0,99}$/,
  cmake: /^[A-Za-z][A-Za-z0-9_+.-]{0,63}$/,
};

/** Collects deps: validates the name, keeps the first mention of each, stops at the cap. */
function collector() {
  const deps = [];
  const seen = new Set();
  return {
    add(ecosystem, name, version, dev) {
      if (deps.length >= MAX_DEPS || !isStr(name) || !NAME[ecosystem]?.test(name) || name.includes("..")) return;
      const key = ecosystem + "\n" + name;
      if (seen.has(key)) return;
      seen.add(key);
      deps.push({ ecosystem, name, version: isStr(version) ? version : "", dev: dev === true });
    },
    done(extra) { return extra && Object.keys(extra).length ? { deps, extra } : { deps }; },
  };
}

const tooBig = (text) => !isStr(text) || text.length > MAX_MANIFEST_BYTES;
const parseJson = (text) => { try { return JSON.parse(text); } catch { return null; } };
/** The lines of a text that are short enough to be a person's. */
function* linesOf(text) {
  let at = 0;
  while (at <= text.length) {
    let end = text.indexOf("\n", at);
    if (end === -1) end = text.length;
    if (end - at <= LINE_CAP) yield text.slice(at, text[end - 1] === "\r" ? end - 1 : end);
    at = end + 1;
  }
}

/* ---------- versions ---------- */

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

/** What kind of location a URL-like spec is. */
function locationKind(s) {
  const v = String(s).trim();
  if (/^git[+:@]/i.test(v) || /\.git(?:[#@]|$)/i.test(v)) return "git";
  if (/^file:/i.test(v) || /^[./~]/.test(v)) return "path";
  return "url";
}

/**
 * The floor of a range written the way Composer, RubyGems, pub, NuGet and Poetry write one:
 * `^10.0`, `~> 7.1`, `>=1.0 <2.0`, `[1.2,2.0)`, `^1.0 || ^2.0`, `v1.2.3` → the first version in it.
 * A build variable (`$(X)`, `${x}`, `$x`) → `property`. Anything else → "".
 */
export function rangeFloor(spec) {
  if (!isStr(spec)) return "";
  const s = spec.trim();
  if (s.length > 200) return "";
  if (s.includes("$")) return "property";
  const first = s.split(/[,|]/)[0].trim().split(/\s+/);
  /* `~> 7.1` and `>= 1.0` put a space after the operator */
  const token = /^[\^~<>=!]+$/.test(first[0] ?? "") && first.length > 1 ? first[1] : first[0] ?? "";
  if (/^(?:<|<=|!=)[^=]/.test(token) || /^(?:<|<=|!=)$/.test(first[0] ?? "")) return "";       // an upper bound is not a floor
  return shaped(token.replace(/^[\^~>=<![(]+/, "").replace(/[\])]+$/, "").replace(/^v(?=\d)/, ""));
}

/* ---------- JavaScript ---------- */

export function readPackageJson(text) {
  if (tooBig(text)) return EMPTY;
  const pkg = parseJson(text);
  if (!isObj(pkg)) return EMPTY;
  const out = collector();
  for (const [scope, dev] of [["dependencies", false], ["devDependencies", true], ["peerDependencies", false]]) {
    if (!isObj(pkg[scope])) continue;
    for (const [name, spec] of Object.entries(pkg[scope])) out.add("npm", name, isStr(spec) && spec.length <= 300 ? depVersion(spec) : "", dev);
  }
  return out.done();
}

/* ---------- Python ---------- */

/**
 * One PEP 508 requirement → `{ name, version }`, or null when the line is not one.
 * `name[extra]==1.2 ; marker` → the pinned or minimum version; `name @ https://…` → a kind word.
 */
export function pep508(line) {
  if (!isStr(line) || line.length > LINE_CAP) return null;
  const m = /^([A-Za-z0-9][A-Za-z0-9._-]{0,99})(?:\s*\[[^\]]{0,200}\])?(.*)$/.exec(line.trim());
  if (!m) return null;
  const rest = m[2].trim();
  if (rest.startsWith("@")) return { name: m[1], version: locationKind(rest.slice(1)) };
  const spec = rest.split(";")[0].trim();
  if (spec !== "" && !/^[(=~<>!]/.test(spec)) return null;                // words after a name: not a requirement
  for (const part of spec.replace(/^\(/, "").replace(/\)$/, "").split(",")) {
    const v = /^(?:===|==|~=|>=|>)\s*([0-9A-Za-z][0-9A-Za-z.*+!_-]{0,59})$/.exec(part.trim());
    if (v) return { name: m[1], version: shaped(v[1].replace(/^\d+!/, "")) };
  }
  return { name: m[1], version: "" };
}

/** `requirements*.txt`: one requirement a line. Options, includes, editable installs and bare URLs are not read. */
export function readRequirements(text) {
  if (tooBig(text)) return EMPTY;
  const out = collector();
  for (const raw of linesOf(text)) {
    let line = raw.trim();
    if (!line || line.startsWith("#") || line.startsWith("-")) continue;   // `-r`, `-e`, `--index-url`, `--hash`
    const hash = line.indexOf(" #");
    if (hash !== -1) line = line.slice(0, hash).trim();
    if (line.endsWith("\\")) line = line.slice(0, -1).trim();
    const at = line.indexOf("@");
    if (line.includes("://") && (at === -1 || line.indexOf("://") < at)) continue;   // a bare URL names no package
    const dep = pep508(line);
    if (dep) out.add("pypi", dep.name, dep.version, false);
  }
  return out.done();
}

function poetryVersion(v) {
  if (isStr(v)) return rangeFloor(v);
  if (Array.isArray(v)) return poetryVersion(v[0]);
  if (!isObj(v)) return "";
  if (isStr(v.git)) return "git";
  if (isStr(v.path)) return "path";
  if (isStr(v.url)) return "url";
  return isStr(v.version) ? rangeFloor(v.version) : "";
}

/**
 * `pyproject.toml`: `[project]` dependencies and extras, `[dependency-groups]`, and Poetry's tables.
 * Extras and groups are not installed by default, so they are reported as `dev`.
 */
export function readPyproject(text) {
  if (tooBig(text)) return EMPTY;
  const doc = tryParseToml(text);
  if (!isObj(doc)) return EMPTY;
  const out = collector();
  const list = (arr, dev) => { if (Array.isArray(arr)) for (const s of arr) { const d = isStr(s) ? pep508(s) : null; if (d) out.add("pypi", d.name, d.version, dev); } };
  const tables = (t, dev) => { if (isObj(t)) for (const arr of Object.values(t)) list(arr, dev); };
  const project = isObj(doc.project) ? doc.project : {};
  list(project.dependencies, false);
  tables(project["optional-dependencies"], true);
  tables(doc["dependency-groups"], true);
  const poetry = isObj(doc.tool) && isObj(doc.tool.poetry) ? doc.tool.poetry : {};
  const poetryTable = (t, dev) => {
    if (!isObj(t)) return;
    for (const [name, v] of Object.entries(t)) if (name.toLowerCase() !== "python") out.add("pypi", name, poetryVersion(v), dev);
  };
  poetryTable(poetry.dependencies, false);
  poetryTable(poetry["dev-dependencies"], true);
  if (isObj(poetry.group)) for (const g of Object.values(poetry.group)) if (isObj(g)) poetryTable(g.dependencies, true);
  return out.done();
}

/* ---------- PHP ---------- */

/** `composer.json`: `require` and `require-dev`. Platform packages (`php`, `ext-json`) have no vendor and are not packages. */
export function readComposer(text) {
  if (tooBig(text)) return EMPTY;
  const doc = parseJson(text);
  if (!isObj(doc)) return EMPTY;
  const out = collector();
  for (const [scope, dev] of [["require", false], ["require-dev", true]]) {
    if (!isObj(doc[scope])) continue;
    for (const [name, spec] of Object.entries(doc[scope])) out.add("composer", name, rangeFloor(spec), dev);
  }
  return out.done();
}

/* ---------- Ruby ---------- */

/** `Gemfile`: `gem "name"[, "version"]` lines; a `group :development, :test do` block marks its gems `dev`. */
export function readGemfile(text) {
  if (tooBig(text)) return EMPTY;
  const out = collector();
  const blocks = [];                                                       // one entry per open `do … end`: is it a dev group
  let devDepth = 0;                                                        // how many of them are (a count: the stack is never searched)
  for (const raw of linesOf(text)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    if (/^end\b/.test(line)) { if (blocks.pop() === true) devDepth--; continue; }
    if (/\bdo(?:\s*\|[^|]{0,60}\|)?$/.test(line)) {
      const group = /^group\b(.*)$/.exec(line);
      const isDev = group ? /:(?:development|test)\b|["'](?:development|test)["']/.test(group[1]) : false;
      blocks.push(isDev);
      if (isDev) devDepth++;
      continue;
    }
    const m = /^gem\s*(?:\(\s*)?["']([^"']{1,100})["'](.*)$/.exec(line);
    if (!m) continue;
    const rest = m[2];
    let version = "";
    if (/[\s,(:](?:git|github|gitlab|bitbucket|gist)\s*:|:(?:git|github)\s*=>/.test(rest)) version = "git";
    else if (/[\s,(]path\s*:|:path\s*=>/.test(rest)) version = "path";
    else { const v = /^\s*,\s*["']([^"']{0,60})["']/.exec(rest); if (v) version = rangeFloor(v[1]); }
    const dev = devDepth > 0 || /groups?\s*:\s*(?:\[\s*)?:(?:development|test)\b|:groups?\s*=>\s*(?:\[\s*)?:(?:development|test)\b/.test(rest);
    out.add("gem", m[1], version, dev);
  }
  return out.done();
}

/* ---------- Dart / Flutter ---------- */

const pubValue = (v) => rangeFloor(v.trim().replace(/^["']/, "").replace(/["']$/, ""));

/**
 * `pubspec.yaml`: the keys under `dependencies:` and `dev_dependencies:`. Only the two-space layout
 * every pubspec uses is read; this is not a YAML parser, and a file laid out another way yields
 * nothing instead of a wrong answer.
 */
export function readPubspec(text) {
  if (tooBig(text)) return EMPTY;
  const out = collector();
  let section = null;                                                      // "dependencies" | "dev_dependencies" | other
  let open = null;                                                         // a dep whose value is a nested block
  const flush = () => { if (open) out.add("pub", open.name, open.version || open.kind, section === "dev_dependencies"); open = null; };
  for (const raw of linesOf(text)) {
    if (raw.includes("\t")) continue;
    const cut = raw.indexOf(" #");
    const line = (cut === -1 ? raw : raw.slice(0, cut)).trimEnd();
    if (!line.trim() || line.trim().startsWith("#")) continue;
    const indent = line.length - line.trimStart().length;
    const m = /^([A-Za-z_][A-Za-z0-9_]{0,63}):(.*)$/.exec(line.trimStart());
    if (indent === 0) { flush(); section = m ? m[1] : null; continue; }
    if (section !== "dependencies" && section !== "dev_dependencies") continue;
    if (!m) continue;
    const value = m[2].trim();
    if (indent === 2) {
      flush();
      if (value === "") { open = { name: m[1], version: "", kind: "" }; continue; }
      if (value.startsWith("{")) {
        const kind = /\b(sdk|git|path|hosted|url)\s*:/.exec(value);
        const ver = /\bversion\s*:\s*["']?([^,"'}\s]{1,60})/.exec(value);
        out.add("pub", m[1], ver ? rangeFloor(ver[1]) : kind ? (kind[1] === "hosted" ? "url" : kind[1]) : "", section === "dev_dependencies");
        continue;
      }
      out.add("pub", m[1], pubValue(value), section === "dev_dependencies");
    } else if (open && indent >= 4) {
      if (m[1] === "version") open.version = pubValue(value);
      else if (!open.kind && ["sdk", "git", "path", "hosted", "url"].includes(m[1])) open.kind = m[1] === "hosted" ? "url" : m[1];
    }
  }
  flush();
  return out.done();
}

/* ---------- XML helpers (.NET, Maven) ---------- */

/** The text with every `<!-- … -->` removed, so a dependency someone commented out is not reported. Linear. */
function withoutXmlComments(text) {
  let out = "";
  let at = 0;
  for (;;) {
    const start = text.indexOf("<!--", at);
    if (start === -1) return out + text.slice(at);
    out += text.slice(at, start);
    const end = text.indexOf("-->", start + 4);
    if (end === -1) return out;
    at = end + 3;
  }
}
/** The value of one attribute inside one tag. No entity is decoded: a value with `&` in it fails the name check and is dropped. */
function attr(tag, name) {
  const at = tag.search(new RegExp(`\\s${name}\\s*=`));
  if (at === -1) return null;
  const m = /^=\s*(?:"([^"]{0,300})"|'([^']{0,300})')/.exec(tag.slice(tag.indexOf("=", at)));
  return m ? (m[1] ?? m[2]).trim() : null;
}
/**
 * A search for `needle` that is asked from positions that only move forward: `find(from)` is where
 * it next appears, if that is within `WINDOW` characters, else -1.
 * >>> WHY not `text.indexOf(needle, from)` each time: in a file of ten thousand unclosed tags every
 * search would run to the end of the file, and the reader would be quadratic. This one remembers the
 * last answer, so the whole file is scanned once however many times it is asked.
 */
function finder(text, needle) {
  let last = -2;                                                           // -2: not searched yet; -1: none from here on
  return (from) => {
    if (last === -1) return -1;
    if (last < from) last = text.indexOf(needle, from);
    return last !== -1 && last - from <= WINDOW ? last : -1;
  };
}
/** The text of the first `<name>…</name>` inside a block, or null. */
function tagText(block, name) {
  const open = `<${name}>`;
  const i = block.indexOf(open);
  if (i === -1) return null;
  const j = block.indexOf(`</${name}>`, i + open.length);
  return j === -1 || j - i > 400 ? null : block.slice(i + open.length, j).trim();
}

/* ---------- .NET ---------- */

/**
 * `*.csproj`, `*.fsproj`, `Directory.Packages.props`: `<PackageReference>` and `<PackageVersion>`.
 * `extra.sdk` is the project's SDK (`Microsoft.NET.Sdk.Web` says it is a web app); `extra.useMaui`
 * says it is a MAUI app. `nuget.config`, where feeds and their credentials live, is never opened.
 */
export function readDotnetProject(text) {
  if (tooBig(text)) return EMPTY;
  const xml = withoutXmlComments(text);
  const out = collector();
  for (const element of ["<PackageReference", "<PackageVersion"]) {
    const tagEnd = finder(xml, ">"), closing = finder(xml, "</PackageReference>");
    for (let i = xml.indexOf(element); i !== -1; i = xml.indexOf(element, i + element.length)) {
      const end = tagEnd(i);
      if (end === -1 || !/\s/.test(xml[i + element.length] ?? "")) continue;
      const tag = xml.slice(i, end + 1);
      const name = attr(tag, "Include") ?? attr(tag, "Update");
      if (!name) continue;
      let version = attr(tag, "Version") ?? attr(tag, "VersionOverride");
      if (version === null && !tag.endsWith("/>")) {
        const close = closing(end);
        if (close !== -1) version = tagText(xml.slice(end, close), "Version");
      }
      out.add("nuget", name, version === null ? "" : rangeFloor(version), /\sPrivateAssets\s*=\s*["']all["']/i.test(tag));
    }
  }
  const extra = {};
  const p = xml.indexOf("<Project");
  if (p !== -1) {
    const end = finder(xml, ">")(p);
    const sdk = end !== -1 ? attr(xml.slice(p, end + 1), "Sdk") : null;
    if (sdk && /^[A-Za-z][A-Za-z0-9.]{0,99}(?:\/[0-9A-Za-z.+-]{1,40})?$/.test(sdk)) extra.sdk = sdk.split("/")[0];
  }
  const maui = xml.indexOf("<UseMaui>");
  if (maui !== -1 && /^<UseMaui>\s*true\s*<\/UseMaui>/i.test(xml.slice(maui, maui + 60))) extra.useMaui = true;
  return out.done(extra);
}

/* ---------- Maven ---------- */

/** The text with every `<name>…</name>` region removed (regions do not nest in a POM). Linear. */
function withoutRegion(text, name) {
  const open = `<${name}>`, close = `</${name}>`;
  let out = "";
  let at = 0;
  for (;;) {
    const start = text.indexOf(open, at);
    if (start === -1) return out + text.slice(at);
    out += text.slice(at, start);
    const end = text.indexOf(close, start);
    if (end === -1) return out;
    at = end + close.length;
  }
}

/**
 * `pom.xml`: the `<parent>` and every `<dependency>`: `groupId:artifactId` and a literal version
 * (`${spring.version}` → `property`; no version → "", it is managed elsewhere). Test-scope
 * dependencies are `dev`. `settings.xml`, where server credentials live, is never opened.
 */
export function readPom(text) {
  if (tooBig(text)) return EMPTY;
  let xml = withoutXmlComments(text);
  for (const region of ["repositories", "pluginRepositories", "distributionManagement", "servers"]) xml = withoutRegion(xml, region);
  const out = collector();
  const take = (block) => {
    const ex = block.indexOf("<exclusions>");
    const own = ex === -1 ? block : block.slice(0, ex);
    const group = tagText(own, "groupId"), artifact = tagText(own, "artifactId");
    if (!group || !artifact) return;
    const v = tagText(own, "version");
    out.add("maven", `${group}:${artifact}`, v === null ? "" : rangeFloor(v), tagText(own, "scope") === "test");
  };
  for (const [open, close] of [["<parent>", "</parent>"], ["<dependency>", "</dependency>"]]) {
    const closing = finder(xml, close);
    for (let i = xml.indexOf(open); i !== -1; i = xml.indexOf(open, i + open.length)) {
      const end = closing(i);
      if (end !== -1) take(xml.slice(i + open.length, end));
    }
  }
  return out.done();
}

/* ---------- Gradle ---------- */

/** One line without its block comments. `state.open` carries an unclosed comment to the next line. One pass. */
function withoutBlockComments(line, state) {
  let out = "";
  let at = 0;
  if (state.open) {
    const e = line.indexOf("*/");
    if (e === -1) return "";
    at = e + 2;
    state.open = false;
  }
  for (;;) {
    const s = line.indexOf("/*", at);
    if (s === -1) return out + line.slice(at);
    out += line.slice(at, s) + " ";
    const e = line.indexOf("*/", s + 2);
    if (e === -1) { state.open = true; return out; }
    at = e + 2;
  }
}
/** The name of the block a line ending in `{` opens: `repositories {`, `maven {`, `create("release") {`. Reads backwards; no pattern. */
function blockName(line) {
  let head = line.slice(0, -1).trimEnd();
  if (head.endsWith(")")) {
    const open = head.lastIndexOf("(");
    if (open === -1 || head.length - open > 200) return "";
    head = head.slice(0, open).trimEnd();
  }
  let start = head.length;
  while (start > 0 && head.length - start < 61 && /[A-Za-z0-9_]/.test(head[start - 1])) start--;
  return head.slice(start);
}
/** An accessor into a version catalog: `-`, `_` and `.` all separate its parts. */
const catalogAlias = (a) => a.split(/[-_.]/).filter(Boolean).join(".");
const CONFIGURATION = /(?:implementation|api|only|classpath|kapt|ksp|processor|compile|runtime|desugaring)$/i;

/**
 * `build.gradle(.kts)` and `settings.gradle(.kts)`: plugin ids and `"group:artifact:version"`
 * coordinates. Lines inside `repositories { }` and `credentials { }` are skipped whole.
 * `extra.pluginAliases` / `extra.libraryAliases` are the `libs.…` accessors the script uses; the
 * caller resolves them against `gradle/libs.versions.toml` (`readVersionCatalog`).
 * Not a Groovy or Kotlin parser: a dependency built from variables or a helper function is not seen.
 */
export function readGradle(text) {
  if (tooBig(text)) return EMPTY;
  const out = collector();
  const pluginAliases = new Set(), libraryAliases = new Set();
  const blocks = [];                                                       // the open `{ … }` blocks, by name
  let hiddenDepth = 0, pluginsDepth = 0;                                   // counts: the stack is never searched
  const comment = { open: false };
  for (const raw of linesOf(text)) {
    let line = withoutBlockComments(raw, comment);
    const lc = /(?:^|\s)\/\//.exec(line);                                  // `//` after a space, never the one in "https://"
    if (lc) line = line.slice(0, lc.index);
    line = line.trim();
    if (!line) continue;

    if (hiddenDepth === 0) {
      const inPlugins = pluginsDepth > 0;
      const id = /\bid\s*(?:\(\s*)?["']([^"']{1,100})["']\s*\)?(.*)$/.exec(line);
      if (id) {
        const v = /^\s*version\s*(?:\(\s*)?["']([^"']{1,60})["']/.exec(id[2]);
        out.add("gradlePlugin", id[1], v ? rangeFloor(v[1]) : "", false);
      }
      const kotlin = inPlugins ? /\bkotlin\s*\(\s*["']([a-z][a-z0-9.-]{0,40})["']\s*\)(.*)$/.exec(line) : null;
      if (kotlin) {
        const v = /^\s*version\s*(?:\(\s*)?["']([^"']{1,60})["']/.exec(kotlin[2]);
        out.add("gradlePlugin", `org.jetbrains.kotlin.${kotlin[1]}`, v ? rangeFloor(v[1]) : "", false);
      }
      const alias = /\balias\s*\(\s*libs\.plugins\.([A-Za-z0-9_.]{1,80})\s*\)/.exec(line);
      if (alias) pluginAliases.add(catalogAlias(alias[1]));
      const config = /^([A-Za-z][A-Za-z0-9]{0,60})\b(.*)$/.exec(line);
      if (config && CONFIGURATION.test(config[1])) {
        const dev = /^(?:test|androidTest)/.test(config[1]);
        const c = /["']([A-Za-z0-9_][A-Za-z0-9._-]{0,99}):([A-Za-z0-9_][A-Za-z0-9._-]{0,99})(?::([^"':@\s]{1,60}))?(?:@[a-z]{1,10})?["']/.exec(config[2]);
        if (c) out.add("maven", `${c[1]}:${c[2]}`, c[3] === undefined ? "" : rangeFloor(c[3]), dev);
        const lib = /\(\s*(?:platform\s*\(\s*)?libs\.([A-Za-z0-9_.]{1,80})\s*\)/.exec(config[2]);
        if (lib && !/^(?:plugins|versions|bundles)\./.test(lib[1])) libraryAliases.add(catalogAlias(lib[1]));
      }
    }
    /* keep track of which block the next line is in */
    const opens = line.endsWith("{") ? blockName(line) : "";
    const lastOpen = line.length - 1;
    for (let i = 0; i < line.length; i++) {
      if (line[i] === "{") {
        const name = i === lastOpen ? opens : "";
        blocks.push(name);
        if (name === "repositories" || name === "credentials") hiddenDepth++;
        else if (name === "plugins") pluginsDepth++;
      } else if (line[i] === "}") {
        const name = blocks.pop();
        if (name === "repositories" || name === "credentials") hiddenDepth--;
        else if (name === "plugins") pluginsDepth--;
      }
    }
  }
  const extra = {};
  if (pluginAliases.size) extra.pluginAliases = [...pluginAliases].slice(0, 200);
  if (libraryAliases.size) extra.libraryAliases = [...libraryAliases].slice(0, 1000);
  return out.done(extra);
}

/**
 * `gradle/libs.versions.toml`: what the catalog DEFINES, by accessor. It reports no dependency by
 * itself: a catalog lists what a build may use, and only the scripts say what it does use.
 * → `{ deps: [], extra: { plugins: { accessor: { id, version } }, libraries: { accessor: { name, version } } } }`
 */
export function readVersionCatalog(text) {
  if (tooBig(text)) return EMPTY;
  const doc = tryParseToml(text);
  if (!isObj(doc)) return EMPTY;
  const versions = isObj(doc.versions) ? doc.versions : {};
  const version = (v) => {
    if (isStr(v)) return rangeFloor(v);
    if (!isObj(v)) return "";
    if (isStr(v.ref)) { const r = versions[v.ref]; return isStr(r) ? rangeFloor(r) : isObj(r) ? version({ ...r, ref: undefined }) : ""; }
    for (const k of ["strictly", "require", "prefer"]) if (isStr(v[k])) return rangeFloor(v[k]);
    return "";
  };
  const plugins = Object.create(null), libraries = Object.create(null);
  let n = 0;
  if (isObj(doc.plugins)) for (const [alias, v] of Object.entries(doc.plugins)) {
    if (++n > MAX_DEPS) break;
    let id = null, ver = "";
    if (isStr(v)) { const [a, b] = v.split(":"); id = a; ver = b === undefined ? "" : rangeFloor(b); }
    else if (isObj(v) && isStr(v.id)) { id = v.id; ver = version(v.version); }
    if (id && NAME.gradlePlugin.test(id)) plugins[catalogAlias(alias)] = { id, version: ver };
  }
  if (isObj(doc.libraries)) for (const [alias, v] of Object.entries(doc.libraries)) {
    if (++n > MAX_DEPS) break;
    let name = null, ver = "";
    if (isStr(v)) { const [g, a, b] = v.split(":"); name = `${g}:${a}`; ver = b === undefined ? "" : rangeFloor(b); }
    else if (isObj(v)) {
      if (isStr(v.module)) name = v.module;
      else if (isStr(v.group) && isStr(v.name)) name = `${v.group}:${v.name}`;
      ver = version(v.version);
    }
    if (name && NAME.maven.test(name)) libraries[catalogAlias(alias)] = { name, version: ver };
  }
  return { deps: [], extra: { plugins, libraries } };
}

/**
 * The deps a Gradle script takes from the catalog: its `alias(libs.plugins.x)` and `libs.x.y`
 * accessors, looked up in what `readVersionCatalog` returned.
 */
export function resolveCatalog(gradle, catalog) {
  const out = collector();
  const plugins = catalog?.extra?.plugins ?? {}, libraries = catalog?.extra?.libraries ?? {};
  const own = (t, k) => (Object.prototype.hasOwnProperty.call(t, k) ? t[k] : null);
  for (const a of gradle?.extra?.pluginAliases ?? []) { const p = own(plugins, a); if (p) out.add("gradlePlugin", p.id, p.version, false); }
  for (const a of gradle?.extra?.libraryAliases ?? []) { const l = own(libraries, a); if (l) out.add("maven", l.name, l.version, false); }
  return out.done().deps;
}

/* ---------- Swift ---------- */

/**
 * `Package.swift`: each `.package(url: …)` → the package identity (the URL's last path segment,
 * without `.git`, lowercase) and its version. THE URL IS NEVER KEPT: it can carry a token.
 */
export function readPackageSwift(text) {
  if (tooBig(text)) return EMPTY;
  const out = collector();
  const lines = [];
  for (const raw of linesOf(text)) { const c = /(?:^|\s)\/\//.exec(raw); lines.push(c ? raw.slice(0, c.index) : raw); }
  const src = lines.join("\n");
  const mark = ".package(";
  for (let i = src.indexOf(mark); i !== -1; i = src.indexOf(mark, i + mark.length)) {
    const next = src.indexOf(mark, i + mark.length);
    const win = src.slice(i, Math.min(i + 800, next === -1 ? src.length : next));
    const url = /\burl\s*:\s*"([^"]{1,400})"/.exec(win);
    const local = url ? null : /\bpath\s*:\s*"([^"]{1,400})"/.exec(win);
    if (!url && !local) continue;
    const name = url ? normaliseDep("spm", url[1]) : (local[1].split("/").filter(Boolean).pop() ?? "").toLowerCase();
    let version = "";
    if (local) version = "path";
    else {
      const v = /\b(?:from|exact)\s*:\s*"([^"]{1,60})"/.exec(win) ?? /"([0-9][^"]{0,40})"\s*\.\.[.<]/.exec(win);
      version = v ? rangeFloor(v[1]) : /\b(?:branch|revision)\s*:/.test(win) ? "git" : "";
    }
    out.add("spm", name, version, false);
  }
  return out.done();
}

/* ---------- Go ---------- */

/** `go.mod`: every required module by its FULL path. `replace`, `exclude` and `retract` are not dependencies. */
export function readGoMod(text) {
  if (tooBig(text)) return EMPTY;
  const out = collector();
  const extra = {};
  let block = null;
  for (const raw of linesOf(text)) {
    const c = raw.indexOf("//");
    const line = (c === -1 ? raw : raw.slice(0, c)).trim();
    if (!line) continue;
    if (block) { if (line === ")") { block = null; continue; } }
    else {
      const open = /^(require|replace|exclude|retract|tool|godebug|ignore)\s*\($/.exec(line);
      if (open) { block = open[1]; continue; }
      const mod = /^module\s+"?([A-Za-z0-9][A-Za-z0-9._~/-]{0,299})"?$/.exec(line);
      if (mod) { extra.module = mod[1]; continue; }
      const go = /^go\s+([0-9][0-9.]{0,20})$/.exec(line);
      if (go) { extra.go = go[1]; continue; }
    }
    const req = block === "require" ? /^(\S{1,300})\s+v([0-9]\S{0,80})$/.exec(line) : block ? null : /^require\s+(\S{1,300})\s+v([0-9]\S{0,80})$/.exec(line);
    if (req) out.add("go", req[1], shaped(req[2]), false);
  }
  return out.done(extra);
}

/* ---------- Rust ---------- */

function cargoVersion(v) {
  if (isStr(v)) return rangeFloor(v);
  if (!isObj(v)) return "";
  if (v.workspace === true) return "workspace";
  if (isStr(v.git)) return "git";
  if (isStr(v.path)) return "path";
  return isStr(v.version) ? rangeFloor(v.version) : "";
}

/**
 * `Cargo.toml`, for stack detection only: the names in every dependency table, the real package
 * behind a rename (`package = "…"`), and a kind word for a git, path or workspace dependency.
 * The Rust index proper (workspaces, members, features, targets) is lib/index/rust.mjs.
 */
export function readCargoToml(text) {
  if (tooBig(text)) return EMPTY;
  const doc = tryParseToml(text);
  if (!isObj(doc)) return EMPTY;
  const out = collector();
  const table = (t, dev) => {
    if (!isObj(t)) return;
    for (const [key, v] of Object.entries(t)) out.add("cargo", isObj(v) && isStr(v.package) ? v.package : key, cargoVersion(v), dev);
  };
  const three = (t) => {
    if (!isObj(t)) return;
    table(t.dependencies, false);
    table(t["dev-dependencies"] ?? t.dev_dependencies, true);
    table(t["build-dependencies"] ?? t.build_dependencies, true);
  };
  three(doc);
  if (isObj(doc.workspace)) table(doc.workspace.dependencies, false);
  if (isObj(doc.target)) for (const t of Object.values(doc.target)) three(t);
  const extra = {};
  if (isObj(doc.workspace)) extra.workspace = true;
  if (isObj(doc.package) && isStr(doc.package.name) && NAME.cargo.test(doc.package.name)) extra.package = doc.package.name;
  return out.done(extra);
}

/* ---------- C and C++ ---------- */

/** `vcpkg.json`: `dependencies`, each a name or `{ name, "version>=" }`. `registries` and overlays are not read. */
export function readVcpkg(text) {
  if (tooBig(text)) return EMPTY;
  const doc = parseJson(text);
  if (!isObj(doc) || !Array.isArray(doc.dependencies)) return EMPTY;
  const out = collector();
  for (const d of doc.dependencies) {
    if (isStr(d)) out.add("vcpkg", d, "", false);
    else if (isObj(d) && isStr(d.name)) out.add("vcpkg", d.name, isStr(d["version>="]) ? shaped(d["version>="].split("#")[0]) : "", d.host === true);
  }
  return out.done();
}

/** `conanfile.txt`: the `[requires]` section, `name/version`. Build tools (`[tool_requires]`) are `dev`. */
export function readConanfile(text) {
  if (tooBig(text)) return EMPTY;
  const out = collector();
  let section = null;
  for (const raw of linesOf(text)) {
    const c = raw.indexOf("#");
    const line = (c === -1 ? raw : raw.slice(0, c)).trim();
    if (!line) continue;
    const head = /^\[([a-z_]{1,40})\]$/.exec(line);
    if (head) { section = head[1]; continue; }
    if (section !== "requires" && section !== "tool_requires" && section !== "build_requires" && section !== "test_requires") continue;
    const m = /^([^/@\s]{1,100})\/([^/@#\s]{1,60})/.exec(line);
    if (m) out.add("conan", m[1], shaped(m[2]), section !== "requires");
  }
  return out.done();
}

/** `CMakeLists.txt`: the names in `find_package(<Name> …)`. Nothing else in the file is read. */
export function readCMake(text) {
  if (tooBig(text)) return EMPTY;
  const out = collector();
  for (const raw of linesOf(text)) {
    const c = raw.indexOf("#");
    const line = c === -1 ? raw : raw.slice(0, c);
    const at = line.toLowerCase().indexOf("find_package");
    if (at === -1) continue;
    const m = /^find_package\s*\(\s*([A-Za-z][A-Za-z0-9_+.-]{0,63})(?:\s+([0-9][0-9.]{0,20}))?/i.exec(line.slice(at));
    if (m) out.add("cmake", m[1], m[2] ?? "", false);
  }
  return out.done();
}

/* ---------- which reader for which file ---------- */

const BY_NAME = {
  "package.json": ["package.json", readPackageJson],
  "pyproject.toml": ["pyproject.toml", readPyproject],
  "composer.json": ["composer.json", readComposer],
  "Gemfile": ["Gemfile", readGemfile],
  "pubspec.yaml": ["pubspec.yaml", readPubspec],
  "Directory.Packages.props": ["dotnet", readDotnetProject],
  "pom.xml": ["pom.xml", readPom],
  "build.gradle": ["gradle", readGradle],
  "build.gradle.kts": ["gradle", readGradle],
  "settings.gradle": ["gradle", readGradle],
  "settings.gradle.kts": ["gradle", readGradle],
  "Package.swift": ["Package.swift", readPackageSwift],
  "go.mod": ["go.mod", readGoMod],
  "Cargo.toml": ["Cargo.toml", readCargoToml],
  "vcpkg.json": ["vcpkg.json", readVcpkg],
  "conanfile.txt": ["conanfile.txt", readConanfile],
  "CMakeLists.txt": ["CMakeLists.txt", readCMake],
};

/**
 * Which reader handles a file, by its path relative to the project (forward slashes).
 * → `{ kind, read }`, or null for a file no reader knows.
 */
export function readerFor(rel) {
  if (!isStr(rel)) return null;
  const parts = rel.split("/");
  const base = parts[parts.length - 1];
  if (parts.length >= 2 && parts[parts.length - 2] === "gradle" && base === "libs.versions.toml") return { kind: "catalog", read: readVersionCatalog };
  if (Object.prototype.hasOwnProperty.call(BY_NAME, base)) return { kind: BY_NAME[base][0], read: BY_NAME[base][1] };
  if (/^requirements[A-Za-z0-9._-]{0,60}\.txt$/.test(base)) return { kind: "requirements", read: readRequirements };
  if (parts.length >= 2 && parts[parts.length - 2] === "requirements" && /^[A-Za-z0-9._-]{1,60}\.txt$/.test(base)) return { kind: "requirements", read: readRequirements };
  if (/\.(?:csproj|fsproj)$/.test(base)) return { kind: "dotnet", read: readDotnetProject };
  return null;
}

/** Read one manifest's text. → `{ kind, deps, extra? }`, or null when no reader knows the file. Never throws. */
export function readManifest(rel, text) {
  const r = readerFor(rel);
  if (!r) return null;
  try { return { kind: r.kind, ...r.read(text) }; } catch { return { kind: r.kind, deps: [] }; }
}
