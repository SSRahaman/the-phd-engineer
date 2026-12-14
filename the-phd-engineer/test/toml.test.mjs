import { test } from "node:test";
import assert from "node:assert/strict";
import { parseToml, tryParseToml, TomlError } from "../lib/index/toml.mjs";

test("toml: tables, dotted keys and comments", () => {
  const t = parseToml(`
# the manifest
[package]
name = "core-lib"          # trailing comment
version.workspace = true
edition = "2021"
rust-version = "1.75"

[package.metadata.docs.rs]
all-features = true
`);
  assert.deepEqual(t, {
    package: {
      name: "core-lib",
      version: { workspace: true },
      edition: "2021",
      "rust-version": "1.75",
      metadata: { docs: { rs: { "all-features": true } } },
    },
  });
});

test("toml: inline tables and multi-line arrays (comments, trailing comma)", () => {
  const t = parseToml(`
[dependencies]
serde = { version = "1.0", features = ["derive"], optional = true }
tokio = { workspace = true, features = [
  "rt",      # comment inside the array
  "macros",
] }
util = { path = "../util" }
nested = { a.b = 1, c = { d = [1, 2, [3, 4]] } }
empty = []
`);
  assert.deepEqual(t.dependencies.serde, { version: "1.0", features: ["derive"], optional: true });
  assert.deepEqual(t.dependencies.tokio, { workspace: true, features: ["rt", "macros"] });
  assert.deepEqual(t.dependencies.util, { path: "../util" });
  assert.deepEqual(t.dependencies.nested, { a: { b: 1 }, c: { d: [1, 2, [3, 4]] } });
  assert.deepEqual(t.dependencies.empty, []);
});

test("toml: quoted keys — the cfg() target tables Cargo uses", () => {
  const t = parseToml(`
[target.'cfg(unix)'.dependencies]
libc = "0.2"
[target."cfg(windows)".dependencies]
winapi = { version = "0.3" }
[deps]
"dotted.name" = 1
`);
  assert.deepEqual(Object.keys(t.target), ["cfg(unix)", "cfg(windows)"]);
  assert.equal(t.target["cfg(unix)"].dependencies.libc, "0.2");
  assert.equal(t.deps["dotted.name"], 1);
});

test("toml: arrays of tables ([[bin]]) and a sub-table of the last element", () => {
  const t = parseToml(`
[[bin]]
name = "cli"
path = "src/bin/cli.rs"

[[bin]]
name = "daemon"
[bin.metadata]
service = true

[lib]
crate-type = ["cdylib", "rlib"]
`);
  assert.equal(t.bin.length, 2);
  assert.deepEqual(t.bin[0], { name: "cli", path: "src/bin/cli.rs" });
  assert.deepEqual(t.bin[1], { name: "daemon", metadata: { service: true } });
  assert.deepEqual(t.lib["crate-type"], ["cdylib", "rlib"]);
});

test("toml: the four string forms and escapes", () => {
  const t = parseToml([
    'basic = "tab\\there \\"quoted\\" \\u00e9 \\\\"',
    "literal = 'C:\\path\\no\\escapes'",
    'multi = """',
    "first line",
    "joined \\",
    "     here",
    'ends with a quote""""',
    "rawmulti = '''",
    'keeps "quotes" and \\backslashes',
    "'''",
    'empty = ""',
  ].join("\n"));
  assert.equal(t.basic, 'tab\there "quoted" é \\');
  assert.equal(t.literal, "C:\\path\\no\\escapes");
  assert.equal(t.multi, 'first line\njoined here\nends with a quote"');
  assert.equal(t.rawmulti, 'keeps "quotes" and \\backslashes\n');
  assert.equal(t.empty, "");
});

test("toml: booleans and numbers", () => {
  const t = parseToml(`
[profile.release]
lto = true
debug = false
opt-level = 3
codegen-units = 1_000
hex = 0xFF
oct = 0o755
bin = 0b101
float = 6.02e+23
neg = -1.5
plus = +7
built = 1979-05-27T07:32:00Z
`);
  const r = t.profile.release;
  assert.equal(r.lto, true);
  assert.equal(r.debug, false);
  assert.equal(r["opt-level"], 3);
  assert.equal(r["codegen-units"], 1000);
  assert.equal(r.hex, 255);
  assert.equal(r.oct, 493);
  assert.equal(r.bin, 5);
  assert.equal(r.float, 6.02e23);
  assert.equal(r.neg, -1.5);
  assert.equal(r.plus, 7);
  assert.equal(r.built, "1979-05-27T07:32:00Z", "dates come back as strings");
});

test("toml: CRLF files and a BOM read the same", () => {
  const t = parseToml('\uFEFF[package]\r\nname = "x"\r\nkeywords = [\r\n  "a",\r\n  "b"\r\n]\r\n');
  assert.deepEqual(t, { package: { name: "x", keywords: ["a", "b"] } });
});

test("toml: a key named __proto__ is data, not a prototype", () => {
  const t = parseToml('[a]\n__proto__ = { polluted = true }\nconstructor = "c"\n');
  assert.equal({}.polluted, undefined);
  assert.equal(Object.getPrototypeOf(t.a), Object.prototype);
  assert.deepEqual(Object.keys(t.a), ["__proto__", "constructor"]);
});

test("toml: broken input throws TomlError with the line; tryParseToml returns null", () => {
  assert.throws(() => parseToml('[package]\nname = "unterminated\nversion = "1"\n'), (e) => e instanceof TomlError && e.line === 2);
  assert.throws(() => parseToml("[deps]\nlist = [1, 2\n"), TomlError);
  assert.throws(() => parseToml("just words\n"), TomlError);
  assert.throws(() => parseToml('a = 1\n[a]\nb = 2\n'), TomlError, "a value cannot become a table");
  assert.equal(tryParseToml("= nope"), null);
  assert.deepEqual(tryParseToml(""), {});
});

test("toml: a real-world workspace manifest", () => {
  const t = parseToml(`
[workspace]
resolver = "2"
members = ["crates/*", "tools/xtask"]
exclude = ["crates/legacy"]

[workspace.package]
version = "0.4.2"
edition = "2021"
rust-version = "1.75"
license = "MIT OR Apache-2.0"

[workspace.dependencies]
serde = { version = "1", features = ["derive"] }
core-lib = { path = "crates/core-lib" }
anyhow = "1.0.86"
fancy = { git = "https://github.com/acme/fancy", rev = "abc123" }

[profile.release]
lto = "fat"
[profile.bench]
debug = true
`);
  assert.deepEqual(t.workspace.members, ["crates/*", "tools/xtask"]);
  assert.equal(t.workspace.package.version, "0.4.2");
  assert.equal(t.workspace.dependencies["core-lib"].path, "crates/core-lib");
  assert.equal(t.workspace.dependencies.fancy.rev, "abc123");
  assert.deepEqual(Object.keys(t.profile), ["release", "bench"]);
});
