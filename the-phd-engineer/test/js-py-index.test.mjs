/** `phd index` on a JS + Python project: tech, libraries, tree, features and import edges. */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, symlinkSync } from "node:fs";
import path from "node:path";
import { buildProjectIndex } from "../lib/index/build.mjs";
import { isBench, scanBench, benchContext } from "../lib/index/frappe.mjs";
import { cleanup, tempDir, writeTree } from "./helpers/fixtures.mjs";

after(cleanup);

const PROJECT = {
  "package.json": JSON.stringify({
    name: "shop", version: "1.0.0",
    dependencies: { next: "^15.1.0", react: "19.0.0", "@prisma/client": "~5.2.0" },
    devDependencies: { typescript: "^5.6.0", vitest: "^2.0.0" },
  }),
  "tsconfig.json": JSON.stringify({ compilerOptions: { baseUrl: ".", paths: { "@/*": ["./src/*"] } } }),
  "requirements.txt": "# tools\nrequests==2.32.3\npandas>=2.0\n",
  "README.md": "# shop\n",
  "src/cart/index.ts": `import { price } from "../pricing/price";\nimport { db } from "@/db/client";\nexport const cart = () => price() + db;\n`,
  "src/cart/README.md": "# cart\n",
  "src/pricing/price.ts": `import { db } from "@/db/client";\nimport React from "react";\nexport const price = () => 1;\n`,
  "src/db/client.ts": `export const db = 1;\n`,
  "src/ui/Button.tsx": `const cart = require("../cart");\nexport default function Button() { return import("../pricing/price"); }\n`,
  "src/jobs/sync.py": `from . import helpers\nimport os\nfrom ..db import client\n`,
  "src/jobs/helpers.py": `x = 1\n`,
  // must be ignored
  "node_modules/left-pad/index.js": "module.exports = 1;\n",
  ".next/server/app.js": "x\n",
  "dist/out.js": "x\n",
  ".git/HEAD": "ref: refs/heads/main\n",
};

test("a JS/TS + Python project", async () => {
  const root = writeTree(tempDir("phd-js-"), PROJECT);
  const { index, rust, stats } = await buildProjectIndex(root);
  assert.equal(rust, null, "no Cargo.toml → no Rust facet");

  // ignored folders are not walked
  const top = index.dirTree.children.map((c) => c.name);
  assert.deepEqual(top.sort(), ["src"]);
  assert.equal(stats.sourceFiles, 6);
  assert.equal(index.fileCount, 11, "4 root files + 7 under src (6 source files and one README)");
  assert.ok(index.sizeBytes > 0);

  const tech = Object.fromEntries(index.techStack.map((t) => [t.name, t]));
  for (const name of ["Next.js", "React", "TypeScript"]) assert.ok(tech[name], `tech has ${name}`);
  assert.ok(index.techStack.every((t) => ["language", "framework", "tool", "database"].includes(t.kind)));

  const lib = Object.fromEntries(index.libraries.map((l) => [l.name, l]));
  assert.equal(lib.next.version, "15.1.0");
  assert.equal(lib["@prisma/client"].version, "5.2.0");
  assert.equal(lib.typescript.dev, true);
  assert.equal(lib.requests.version, "2.32.3");
  assert.equal(lib.requests.source, "requirements.txt");
  assert.ok(index.libraries.findIndex((l) => l.name === "react") < index.libraries.findIndex((l) => l.name === "vitest"), "runtime before dev");

  assert.deepEqual(index.features.map((f) => f.name).sort(), ["cart", "db", "jobs", "pricing", "ui"]);
  assert.deepEqual(index.features.find((f) => f.name === "cart").dirs, ["src/cart"]);

  assert.ok(index.docs.files.includes("src/cart/README.md"));
  assert.ok(index.docs.undocumentedDirs.includes("src/pricing"));
  assert.ok(!index.docs.undocumentedDirs.includes("src/cart"));

  const edge = (from, to) => index.depGraph.edges.find((e) => e.from === from && e.to === to);
  assert.ok(edge("cart", "pricing"), "relative import");
  assert.equal(edge("cart", "db").weight, 1, "@/ alias import");
  assert.ok(edge("pricing", "db"));
  assert.ok(edge("ui", "cart"), "require()");
  assert.ok(edge("ui", "pricing"), "dynamic import()");
  assert.ok(edge("jobs", "db"), "python relative import: from ..db import client");
  assert.ok(!index.depGraph.edges.some((e) => e.to === "react" || e.from === e.to), "packages and self-imports are not edges");
  const node = Object.fromEntries(index.depGraph.nodes.map((n) => [n.feature, n]));
  assert.equal(node.jobs.files, 2);
  assert.equal(node.cart.tag, "cart");
  assert.equal(index.depGraph.sourceFiles, 6);
});

test(".phd-features.json overrides the derived features", async () => {
  const root = writeTree(tempDir("phd-feat-"), { ...PROJECT, ".phd-features.json": JSON.stringify([{ name: "Checkout", tag: "checkout", dirs: ["src/cart", "src/pricing"] }, { nope: true }]) });
  const { index } = await buildProjectIndex(root);
  assert.deepEqual(index.features, [{ name: "Checkout", tag: "checkout", dirs: ["src/cart", "src/pricing"] }]);
  assert.ok(index.depGraph.edges.find((e) => e.from === "Checkout" && e.to === "src"), "files outside every declared feature fall back to their top folder");
});

test("what is wrong in .phd-features.json is said with its line, and the index goes on without it (#card1797)", async () => {
  const cart = '  { "name": "Checkout", "dirs": ["src/cart"] }', guessed = ["cart", "db", "jobs", "pricing", "ui"], until = "Until that is corrected, the features are guessed from the folders";
  const list = 'it must be a list, like [{ "name": "Checkout", "dirs": ["src/cart"] }]';
  for (const [text, names, said] of [
    [`[\n${cart}\n]`, ["Checkout"], []],
    // an editor on Windows can put a byte order mark in front: nobody sees it, and it is no mistake
    [`\uFEFF[\n${cart}\n]`, ["Checkout"], []],
    [`\uFEFF[\n${cart},\n]`, guessed, [`.phd-features.json is not used: a comma too many in line 2. ${until}`]],
    [`[\n${cart},\n]`, guessed, [`.phd-features.json is not used: a comma too many in line 2. ${until}`]],
    ['[\n  { "name": "a, b, ]",\n    "dirs": ["src/cart",]\n  }\n]', guessed, [`.phd-features.json is not used: a comma too many in line 3. ${until}`]],
    [`[\n  { "name": "Checkout", "dirs": ["src/cart"], }\n]`, guessed, [`.phd-features.json is not used: a comma too many in line 2. ${until}`]],
    [`[\n${cart}\n${cart}\n]`, guessed, [`.phd-features.json is not used: a mistake near line 3. ${until}`]],
    ["features: Checkout", guessed, [`.phd-features.json is not used: it is not JSON. ${until}`]],
    ["", guessed, [`.phd-features.json is not used: it is empty. ${until}`]],
    [`{ "features": [${cart}] }`, guessed, [`.phd-features.json is not used: ${list}. ${until}`]],
    [`[\n${cart},\n  { "name": "Billing", "folders": ["src/pricing"] },\n  { "dirs": ["src/db"] }, 7]`, ["Checkout"], ['.phd-features.json: entry 2 (Billing) has no list "dirs", entry 3 has no name and entry 4 has no name, so they are not in the index']],
    [`[${cart}, { "name": "Billing", "dirs": "src/pricing" }]`, ["Checkout"], ['.phd-features.json: entry 2 (Billing) has no list "dirs", so it is not in the index']],
    [JSON.stringify(Array.from({ length: 9 }, () => ({ dirs: [] }))), [], [".phd-features.json: entry 1 has no name, entry 2 has no name, entry 3 has no name, entry 4 has no name and 5 more, so they are not in the index"]],
  ]) {
    const { index, leftOut } = await buildProjectIndex(writeTree(tempDir("phd-feat-"), { ...PROJECT, ".phd-features.json": text }));
    assert.deepEqual([index.features.map((f) => f.name).sort(), leftOut], [names, said], text);
  }
  const odd = '{ "toString": 1, "valueOf": 1 }';
  await buildProjectIndex(writeTree(tempDir("phd-feat-"), { ...PROJECT, ".phd-features.json": `[{ "name": ${odd}, "tag": ${odd}, "dirs": [${odd}] }, { "name": ${odd} }]` }));      // throws nothing: a hook runs this too
  // a link is never followed out of the project, and that is said too
  const root = writeTree(tempDir("phd-feat-"), PROJECT);
  symlinkSync(path.join(writeTree(tempDir("phd-else-"), { "f.json": `[${cart}]` }), "f.json"), path.join(root, ".phd-features.json"));
  assert.deepEqual((await buildProjectIndex(root)).leftOut, [`.phd-features.json is not used: it is a symbolic link to a file outside the project. ${until}`]);
  assert.deepEqual((await buildProjectIndex(writeTree(tempDir("phd-feat-"), PROJECT))).leftOut, [], "no such file is no fault");
});

test("what a large project has too much of is counted, and said in one line (#card1797)", async () => {
  const files = {};
  for (let i = 0; i < 503; i++) files[`notes/n${i}.md`] = "x";
  for (let i = 0; i < 202; i++) files[`src/part${i}/a.js`] = "x\n";
  const root = writeTree(tempDir("phd-large-"), files), { index, leftOut } = await buildProjectIndex(root);
  assert.deepEqual([index.docs.files.length, index.docs.undocumentedDirs.length], [500, 200]);
  assert.deepEqual(leftOut, ["The index names 500 of 503 documents, 200 of 202 folders without a README, 24 of 202 features and 60 of 202 folders in src"]);
  writeTree(root, { "src/part0/README.md": "x", "src/part1/README.md": "x" });
  assert.deepEqual((await buildProjectIndex(root)).leftOut, ["The index names 500 of 505 documents, 24 of 202 features and 60 of 202 folders in src"]);
});

test("every other limit of the walk is in that line too, and a project below all of them hears nothing (#card1797)", async () => {
  const left = async (files, limits) => (await buildProjectIndex(writeTree(tempDir("phd-limits-"), files), limits)).leftOut;
  const three = Object.fromEntries(["a", "b", "c"].flatMap((dir) => [1, 2, 3].map((i) => [`${dir}/f${i}.js`, "x\n"])));
  const levels = (n) => Array.from({ length: n }, (_, i) => `l${i + 1}`).join("/");
  assert.deepEqual(await left({ ...three, [`${levels(12)}/a.js`]: "x\n" }), []);
  assert.deepEqual(await left({ [`${levels(12)}/a.js`]: "x\n", [`${levels(12)}/m/a.js`]: "x\n", [`${levels(12)}/n/o/a.js`]: "x\n" }), ["The index names nothing of 2 folders deeper than 12 levels"]);
  assert.deepEqual(await left({ ...three, "a/made.js": "x".repeat(1_500_001) }), ["The index names the imports of 9 of 10 source files"]);
  assert.deepEqual(await left({ "made.js": "x".repeat(1_500_001) }), ["The index names the imports of 0 of 1 source file"]);
  assert.deepEqual(await left(three, { maxParseFiles: 4 }), ["The index names the imports of 4 of 9 source files"]);
  assert.deepEqual(await left(three, { maxFiles: 2 }), ["The index names nothing of 2 folders that come after 2 files"]);
  const many = (dir, n) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`${dir}d${i}/a.txt`, "x"]));
  assert.deepEqual(await left({ ...many("src/", 1), ...many("src/ui/", 61), ...many("docs/", 63), ...many("", 70) }),
    ["The index names 180 of 196 folders in the top folder, docs and src/ui"]);
});

test("so are the limits of what the manifests say: libraries, the manifests themselves and crates (#card1797)", async () => {
  const left = async (files) => (await buildProjectIndex(writeTree(tempDir("phd-manifests-"), files))).leftOut;
  const pkg = (k, n) => JSON.stringify({ name: `p${k}`, dependencies: Object.fromEntries(Array.from({ length: n }, (_, i) => [`lib-${k}-${i}`, "1.0.0"])) });
  assert.deepEqual(await left({ "a/package.json": pkg("a", 300), "b/package.json": pkg("b", 300) }), []);
  assert.deepEqual(await left({ "a/package.json": pkg("a", 300), "b/package.json": pkg("b", 301) }), ["The index names 600 of 601 libraries"]);
  const many = Object.fromEntries(Array.from({ length: 402 }, (_, i) => [`packages/g${i % 7}/m${i}/package.json`, "{}"]));
  assert.deepEqual(await left(many), ["The index names 400 of 402 files that say what a part of the project is built with"]);
  const crate = (i) => `[package]\nname = "c${i}"\nversion = "0.1.0"\n`;
  const crates = (n) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`crates/g${i % 9}/c${i}/Cargo.toml`, crate(i)]));
  assert.deepEqual(await left(crates(302)), ["The index names 80 of 300 features and 300 of 302 crates"]);
  assert.deepEqual(await left(crates(402)), ["The index names 80 of 300 features, 400 of 402 files that say what a part of the project is built with, 400 of 402 Cargo.toml files and 300 of 400 crates"]);
});

test("a folder that phd may not read is said too (#card1797)", { skip: process.getuid?.() === 0 && "root may read everything" }, async () => {
  const root = writeTree(tempDir("phd-shut-"), { "src/a.js": "x\n", "data/db/x": "x" });
  chmodSync(path.join(root, "data/db"), 0o000);
  try { assert.deepEqual((await buildProjectIndex(root)).leftOut, ["The index names nothing of 1 folder that phd may not read"]); } finally { chmodSync(path.join(root, "data/db"), 0o755); }
});

test("a Frappe bench: apps, core flag from the remote, sanitised remotes, modules, sites", async () => {
  const bench = writeTree(tempDir("phd-bench-"), {
    "Procfile": "web: bench serve\n",
    "sites/apps.txt": "frappe\nshop\n",
    "sites/shop.localhost/site_config.json": "{}",
    "sites/assets/x.js": "",
    "apps/frappe/frappe/__init__.py": `__version__ = "15.40.0"\n`,
    "apps/frappe/frappe/hooks.py": "",
    "apps/frappe/.git/HEAD": "ref: refs/heads/version-15\n",
    "apps/frappe/.git/config": `[remote "upstream"]\n\turl = https://github.com/frappe/frappe.git\n`,
    "apps/shop/shop/__init__.py": `__version__ = '0.2.0'\n`,
    "apps/shop/shop/hooks.py": "",
    "apps/shop/shop/api/orders.py": "",
    "apps/shop/shop/shop/doctype/order/order.py": "",
    "apps/shop/shop/public/js/x.js": "",
    "apps/shop/shop/__pycache__/x.pyc": "",
    "apps/shop/.git/HEAD": "0123456789abcdef0123456789abcdef01234567\n",
    "apps/shop/.git/config": `[core]\n\tbare = false\n[remote "origin"]\n\turl = https://ghp_SECRETSECRETSECRET1234@github.com/acme/shop.git\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n[branch "main"]\n\tremote = origin\n`,
    "apps/renamed_fork/renamed_fork/__init__.py": "",
    "apps/renamed_fork/.git/config": `[remote "origin"]\n\turl = git@github.com:frappe/some_official_app.git\n`,
    "apps/.hidden/x": "",
  });
  assert.equal(await isBench(bench), true);
  const facet = await scanBench(bench);
  assert.equal(facet.bench, bench);
  assert.deepEqual(facet.apps.map((a) => a.name), ["frappe", "renamed_fork", "shop"], "frappe first, then by name; hidden folders skipped");
  const app = Object.fromEntries(facet.apps.map((a) => [a.name, a]));
  assert.equal(app.frappe.version, "15.40.0");
  assert.equal(app.frappe.branch, "version-15");
  assert.equal(app.frappe.core, true);
  assert.equal(app.shop.version, "0.2.0");
  assert.equal(app.shop.branch, "01234567", "detached HEAD → short hash");
  assert.equal(app.shop.core, false);
  assert.equal(app.shop.remoteUrl, "https://github.com/acme/shop.git", "the token embedded in the remote is stripped");
  assert.ok(!JSON.stringify(facet).includes("ghp_"), "no credential anywhere in the payload");
  assert.equal(app.renamed_fork.core, true, "core is decided by the remote, not only the name");
  assert.deepEqual(app.shop.modules, ["api", "shop"], "top-level source folders; public/ and __pycache__ are not modules");
  assert.deepEqual(facet.sites, ["shop.localhost"]);

  assert.deepEqual(await benchContext(bench), { bench, app: null });
  assert.deepEqual(await benchContext(`${bench}/apps/shop/shop/api`), { bench, app: "shop" });
  assert.equal(await scanBench(`${bench}/apps/shop`), null);
});
