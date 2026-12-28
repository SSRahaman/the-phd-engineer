/** `phd index` on a Rust workspace: members globs, inheritance, features, binaries, `use` edges. */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { buildProjectIndex } from "../lib/index/build.mjs";
import { memberPattern } from "../lib/index/rust.mjs";
import { expandUseTree } from "../lib/index/rustImports.mjs";
import { cleanup, tempDir, writeTree } from "./helpers/fixtures.mjs";

after(cleanup);

const WORKSPACE = {
  "Cargo.toml": `
[workspace]
resolver = "2"
members = ["crates/*", "tools/cli"]
exclude = ["crates/scratch"]

[workspace.package]
version = "0.3.1"
edition = "2021"
rust-version = "1.74"

[workspace.dependencies]
serde = { version = "1.0", features = ["derive"] }
tokio = "1.38"
acme-core = { path = "crates/core" }

[profile.release]
lto = true
[profile.bench]
debug = true
`,
  "rust-toolchain.toml": `[toolchain]\nchannel = "1.79.0"\ncomponents = ["clippy"]\n`,
  "crates/core/Cargo.toml": `
[package]
name = "acme-core"
version.workspace = true
edition.workspace = true
rust-version = { workspace = true }

[features]
default = ["std"]
std = []
json = ["dep:serde_json"]

[dependencies]
serde = { workspace = true }
serde_json = { version = "1", optional = true }

[dev-dependencies]
pretty_assertions = "1.4"
`,
  "crates/core/src/lib.rs": `pub mod model;\npub mod store;\npub use crate::model::User;\n`,
  "crates/core/src/model/mod.rs": `use crate::store::Db;\npub struct User;\n// use crate::nothing::Here;\n`,
  "crates/core/src/model/account.rs": `use super::User;\nuse crate::store::{Db, cache::Cache};\n`,
  "crates/core/src/store/mod.rs": `pub mod cache;\npub struct Db;\n`,
  "crates/core/src/store/cache.rs": `pub struct Cache;\n`,
  "crates/api/Cargo.toml": `
[package]
name = "acme-api"
version = "1.2.0"
edition.workspace = true

[[bin]]
name = "acme-server"
path = "src/main.rs"

[dependencies]
acme-core = { path = "../core", features = ["json"] }
tokio = { workspace = true, features = ["full"] }
axum = "0.7"

[target.'cfg(unix)'.dependencies]
nix = { version = "0.29", default-features = false }

[build-dependencies]
vergen = "8"
`,
  "crates/api/src/main.rs": `mod routes;\nuse acme_core::model::User;\nuse crate::routes::health;\nfn main() { let _ = acme_core::store::Db; }\n`,
  "crates/api/src/routes/mod.rs": `pub mod health;\n`,
  "crates/api/src/routes/health.rs": `use acme_core::{model::User, store::Db};\npub fn health() {}\n`,
  "crates/api/src/bin/migrate.rs": `use acme_core::store::Db;\nfn main() {}\n`,
  "crates/scratch/Cargo.toml": `[package]\nname = "scratch"\nversion = "9.9.9"\nedition = "2018"\n`,
  "crates/scratch/src/lib.rs": `pub fn x() {}\n`,
  "tools/cli/Cargo.toml": `
[package]
name = "acme-cli"
version.workspace = true
edition.workspace = true

[dependencies]
acme-core = { workspace = true }
clap = { version = "4.5", features = ["derive"] }
my-fork = { git = "https://github.com/example/my-fork", branch = "main" }
`,
  "tools/cli/src/main.rs": `use acme_core::store::Db;\nfn main() {}\n`,
  // must be ignored: build output, including a vendored manifest and source
  "target/package/leftover-0.1.0/Cargo.toml": `[package]\nname = "leftover"\nversion = "0.1.0"\n`,
  "target/package/leftover-0.1.0/src/lib.rs": `pub fn y() {}\n`,
  "target/debug/build/out.rs": `fn z() {}\n`,
};

test("member globs match the way Cargo's do", () => {
  assert.ok(memberPattern("crates/*").test("crates/core"));
  assert.ok(!memberPattern("crates/*").test("crates/core/sub"));
  assert.ok(memberPattern("apps/**").test("apps/a/b"));
  assert.ok(memberPattern("./tools/cli/").test("tools/cli"));
  assert.ok(memberPattern("pkg-?").test("pkg-a"));
  assert.ok(memberPattern("lib[ab]").test("liba") && !memberPattern("lib[ab]").test("libc"));
});

test("grouped `use` trees expand to plain paths", () => {
  assert.deepEqual(expandUseTree("crate::store::{Db, cache::Cache as C, self}").sort(), ["crate::store", "crate::store::Db", "crate::store::cache::Cache"].sort());
  assert.deepEqual(expandUseTree("std::{io::{self, Read}, fmt}").sort(), ["std::fmt", "std::io", "std::io::Read"].sort());
});

test("a Rust workspace: facet, features, libraries, tech and dependency edges", async () => {
  const root = writeTree(tempDir("phd-rust-"), WORKSPACE);
  const { index, rust, stats } = await buildProjectIndex(root);

  // ── the facet ──
  assert.equal(rust.workspaceRoot, root);
  assert.equal(rust.toolchain, "1.79.0");
  assert.equal(rust.edition, "2021");
  assert.equal(rust.msrv, "1.74");
  assert.deepEqual(rust.profiles, ["release", "bench"]);
  const crate = Object.fromEntries(rust.crates.map((c) => [c.name, c]));
  assert.deepEqual(Object.keys(crate).sort(), ["acme-api", "acme-cli", "acme-core", "scratch"], "members glob + explicit member + the excluded crate on its own; nothing from target/");
  assert.equal(stats.crates, 4);

  // workspace inheritance
  assert.equal(crate["acme-core"].version, "0.3.1");
  assert.equal(crate["acme-core"].edition, "2021");
  assert.equal(crate["acme-cli"].version, "0.3.1");
  assert.equal(crate["acme-api"].version, "1.2.0");
  assert.equal(crate["scratch"].version, "9.9.9", "an excluded crate does not inherit from the workspace");
  assert.equal(crate["scratch"].edition, "2018");

  // paths, kinds, binaries, features
  assert.equal(crate["acme-core"].path, "crates/core");
  assert.equal(crate["acme-cli"].path, "tools/cli");
  assert.deepEqual(crate["acme-core"].kinds, ["lib"]);
  assert.deepEqual(crate["acme-api"].kinds, ["bin"]);
  assert.deepEqual(crate["acme-api"].binaries, ["acme-server", "migrate"], "[[bin]] claims src/main.rs; src/bin/*.rs is auto-discovered");
  assert.deepEqual(crate["acme-cli"].binaries, ["acme-cli"]);
  assert.deepEqual(crate["acme-core"].features, ["default", "json", "std"]);

  // internal graph: a path dependency AND a `{ workspace = true }` one that points at a path
  assert.deepEqual(crate["acme-api"].uses, ["acme-core"]);
  assert.deepEqual(crate["acme-cli"].uses, ["acme-core"]);
  assert.deepEqual(crate["acme-core"].uses, []);

  // third-party dependencies: normal + build + target-specific, versions through the workspace table, no dev-only ones
  const dep = Object.fromEntries(rust.dependencies.map((d) => [d.name, d.version]));
  assert.equal(dep.serde, "1.0");
  assert.equal(dep.tokio, "1.38");
  assert.equal(dep.axum, "0.7");
  assert.equal(dep.nix, "0.29");
  assert.equal(dep.vergen, "8");
  assert.equal(dep.clap, "4.5");
  assert.ok("my-fork" in dep && dep["my-fork"] === null);
  assert.ok(!("pretty_assertions" in dep), "dev-dependencies are not shipped dependencies");
  assert.ok(!("acme-core" in dep), "workspace crates are not third-party");

  // ── the index ──
  const lib = Object.fromEntries(index.libraries.map((l) => [l.name, l]));
  assert.equal(lib.axum.kind, "framework");
  assert.equal(lib.axum.url, "https://crates.io/crates/axum");
  assert.equal(lib.pretty_assertions.dev, true);
  assert.equal(lib["my-fork"].version, "git");
  assert.equal(lib["my-fork"].url, "https://github.com/example/my-fork");
  const tech = index.techStack.map((t) => t.name);
  for (const name of ["Rust", "Tokio", "Axum"]) assert.ok(tech.includes(name), `tech has ${name}`);

  const feature = Object.fromEntries(index.features.map((f) => [f.name, f]));
  assert.deepEqual(feature["acme-core"].dirs, ["crates/core"]);
  assert.deepEqual(feature["acme-core::model"].dirs, ["crates/core/src/model"]);
  assert.deepEqual(feature["acme-core::store"].dirs, ["crates/core/src/store"]);
  assert.deepEqual(feature["acme-api::routes"].dirs, ["crates/api/src/routes"]);
  assert.ok(!index.features.some((f) => f.name === "crates" || f.name === "tools" || f.name === "target"), "generic folder features that only wrap crates are dropped");
  assert.equal(new Set(index.features.map((f) => f.tag)).size, index.features.length, "tags are unique");

  // target/ never entered
  assert.ok(!JSON.stringify(index.dirTree).includes("leftover"));
  assert.ok(!index.dirTree.children.some((c) => c.name === "target"));
  assert.equal(index.depGraph.sourceFiles, 11, "the 11 .rs files outside target/");

  // edges: `use crate::…` inside a crate, `use other_crate::…` across crates
  const edge = (from, to) => index.depGraph.edges.find((e) => e.from === from && e.to === to);
  assert.ok(edge("acme-core::model", "acme-core::store"), "use crate::store::… from model/");
  assert.ok(edge("acme-api::routes", "acme-core::model"), "use acme_core::{model::User, …}");
  assert.ok(edge("acme-api::routes", "acme-core::store"));
  assert.ok(edge("acme-api", "acme-core::model"), "main.rs → acme_core::model");
  assert.ok(edge("acme-api", "acme-api::routes"), "mod routes; / use crate::routes::health");
  assert.ok(edge("acme-cli", "acme-core::store"));
  assert.ok(!index.depGraph.edges.some((e) => e.from === e.to), "no self edges");
  assert.ok(!index.depGraph.edges.some((e) => e.from === "acme-core::store" && e.to === "acme-core::model"), "a commented-out use is not an edge");
});

test("a single crate at the repo root: plain module names, and the crate does not swallow the repo", async () => {
  const root = writeTree(tempDir("phd-rust1-"), {
    "Cargo.toml": `[package]\nname = "solo"\nversion = "0.1.0"\nedition = "2021"\nrust-version = "1.70"\n\n[lib]\nname = "solo_lib"\ncrate-type = ["cdylib", "rlib"]\n\n[dependencies]\nanyhow = "1"\n`,
    "rust-toolchain": "nightly-2024-05-01\n",
    "src/lib.rs": `pub mod engine;\npub mod util;\n`,
    "src/main.rs": `use solo_lib::engine::run;\nfn main() { run() }\n`,
    "src/util.rs": `pub fn helper() {}\n`,
    "src/engine/mod.rs": `use crate::util::helper;\npub fn run() { helper() }\n`,
    "tests/smoke.rs": `use solo_lib::engine::run;\n#[test] fn t() { run() }\n`,
    "docs/guide.md": "# guide\n",
    "web/app.js": "export const a = 1;\n",
  });
  const { index, rust } = await buildProjectIndex(root);
  assert.equal(rust.toolchain, "nightly-2024-05-01");
  assert.equal(rust.msrv, "1.70");
  const [c] = rust.crates;
  assert.equal(c.path, ".");
  assert.deepEqual(c.kinds, ["bin", "cdylib", "rlib"]);
  assert.deepEqual(c.binaries, ["solo"]);
  const feature = Object.fromEntries(index.features.map((f) => [f.name, f]));
  assert.deepEqual(feature.solo.dirs, ["src", "tests"]);
  assert.deepEqual(feature.engine.dirs, ["src/engine"]);
  const edge = (from, to) => index.depGraph.edges.find((e) => e.from === from && e.to === to);
  assert.ok(edge("engine", "solo"), "engine uses crate::util (a file module → the crate itself)");
  assert.ok(edge("solo", "engine"), "main.rs / tests use solo_lib::engine through the [lib] name");
  assert.ok(index.docs.files.includes("docs/guide.md"));
  assert.ok(index.docs.undocumentedDirs.includes("src"), "a folder with code and no README is reported");
});

test("a broken manifest is skipped, not fatal", async () => {
  const root = writeTree(tempDir("phd-rust-bad-"), {
    "Cargo.toml": `[workspace]\nmembers = ["a", "b"]\n`,
    "a/Cargo.toml": `[package]\nname = "a"\nversion = "1.0.0"\n`,
    "a/src/lib.rs": "",
    "b/Cargo.toml": `[package\nname = "b`,
    "b/src/lib.rs": "",
  });
  const { rust } = await buildProjectIndex(root);
  assert.deepEqual(rust.crates.map((c) => c.name), ["a"]);
});

test("the import cache is reused, and dropped when the crate layout changes", async () => {
  const root = writeTree(tempDir("phd-rust-cache-"), WORKSPACE);
  const first = await buildProjectIndex(root);
  const second = await buildProjectIndex(root, { cache: first.cache });
  assert.deepEqual(second.index.depGraph.edges, first.index.depGraph.edges);
  const stale = await buildProjectIndex(root, { cache: { fingerprint: "something else", files: { "crates/core/src/model/mod.rs": { mtimeMs: 0, size: 0, deps: ["nonsense"] } } } });
  assert.deepEqual(stale.index.depGraph.edges, first.index.depGraph.edges);
  assert.ok(path.isAbsolute(first.rust.workspaceRoot));
});

test("a workspace with more crates and modules than the index has room for says how many features are in it (#card1797)", async () => {
  const files = { "Cargo.toml": '[workspace]\nmembers = ["crates/*"]\n' };
  for (let i = 0; i < 85; i++) Object.assign(files, { [`crates/c${i}/Cargo.toml`]: `[package]\nname = "c${i}"\nversion = "0.1.0"\n`, [`crates/c${i}/README.md`]: "x", [`crates/c${i}/src/net/a.rs`]: "" });
  const { index, leftOut } = await buildProjectIndex(writeTree(tempDir("phd-crates-"), files));
  assert.equal(index.features.length, 160, "80 crates with their module");
  assert.deepEqual(leftOut, ["The index names 160 of 170 features and 60 of 85 folders in crates"]);
});
