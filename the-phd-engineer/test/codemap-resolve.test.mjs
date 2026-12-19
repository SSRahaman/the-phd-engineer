/**
 * Resolution and the graph as the builder makes them (§2.5, §5.2): shadowed locals give no edge,
 * the kind rule, every rung of the ladder with its weight, the second-class and member factors,
 * names with more than 16 definers declined, framework strings pinned to their file, and the
 * import resolver's rules (tsconfig `extends`, barrels, platform files, Python packages, `ext`
 * never holding a path or a URL).
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { cleanup, tempDir, writeTree } from "./helpers/fixtures.mjs";
import { refresh, loadLocal } from "../lib/codemap/build.mjs";
import { openStore } from "../lib/codemap/store.mjs";
import { looseJson, packagePart, resolverFor } from "../lib/codemap/resolve.mjs";

after(cleanup);

async function graph(files) {
  const root = tempDir("phd-cm-res-");
  writeTree(root, files);
  const store = openStore({ root, dir: path.join(tempDir("phd-cm-res-store-"), "s") });
  const r = await refresh({ scope: "repo", root }, { store });
  assert.equal(r.status, "built", r.error);
  const { snapshot: s } = loadLocal({ store, root });
  const edge = (from, to) => s.edges.find((e) => e.from === s.byPath.get(from) && e.to === s.byPath.get(to)) || null;
  return { s, edge, store };
}

test("a name bound locally (parameter, declarator, destructuring, arrow parameter) gives no edge", async () => {
  const { edge, store } = await graph({
    "lib/config.ts": "export function config() {\n  return 1;\n}\n",
    "app/run.ts": [
      "export function run(config: number) {",
      "  return config + 1;",
      "}",
      "export const each = (config) => config;",
      "export function more() {",
      "  const { config } = load();",
      "  for (const config of list) use(config);",
      "  return config;",
      "}",
      "",
    ].join("\n"),
    "app/real.ts": "export function real() {\n  return config();\n}\n",
    "py/conf.py": "def settings():\n    return 1\n",
    "py/use.py": "def handle(settings):\n    return settings\n\n\ndef other():\n    settings = 2\n    return [settings for settings in range(3)]\n",
  });
  assert.equal(edge("app/run.ts", "lib/config.ts"), null, "every config in run.ts is a local");
  assert.ok(!Object.hasOwn(store.readAllRecords().get("app/run.ts").rec.r, "config"));
  assert.ok(edge("app/real.ts", "lib/config.ts"), "a real use still links");
  assert.equal(edge("py/use.py", "py/conf.py"), null, "Python parameters, assignments and comprehensions are locals");
});

test("the kind rule: a member reference links only to members, a bare one only to the rest", async () => {
  const { edge } = await graph({
    "a/save.ts": "export function save() {\n  return 1;\n}\n",
    "b/store.ts": "export class Store {\n  save() {\n    return 2;\n  }\n}\n",
    "c/use.ts": "export function go(x: any) {\n  return x.save();\n}\n",
  });
  assert.ok(edge("c/use.ts", "b/store.ts"), "x.save() → the method");
  assert.equal(edge("c/use.ts", "a/save.ts"), null, "never the top-level function");
});

test("every rung of the ladder, with its weight (×1000, one use, a plain short name)", async () => {
  const many = Object.fromEntries(Array.from({ length: 17 }, (_, i) => [`many/m${i}.ts`, "export function common() {\n  return 1;\n}\n"]));
  const { s, edge } = await graph({
    "lib/b.ts": "export function beta() {\n  return 1;\n}\n",
    "app/imp.ts": "import { beta } from \"../lib/b\";\nexport function a() {\n  return beta();\n}\n",
    "app/near.ts": "export function near() {\n  return 1;\n}\n",
    "app/use.ts": "export function u() {\n  return near();\n}\n",
    "x/only.ts": "export function only() {\n  return 1;\n}\n",
    "y/uses.ts": "export function v() {\n  return only() + two();\n}\n",
    "p/two.ts": "export function two() {\n  return 1;\n}\n",
    "q/two.ts": "export function two() {\n  return 2;\n}\n",
    "z/self.ts": "export function self() {\n  return 1;\n}\nexport function again() {\n  return self();\n}\n",
    ...many,
    "w/common.ts": "export function w() {\n  return common();\n}\n",
    "r/lib.rb": "def single\nend\n",
    "s/use.rb": "def call_it\n  single\nend\n",
  });
  const e = (a, b) => { const x = edge(a, b); assert.ok(x, `${a} → ${b}`); return x; };
  assert.deepEqual([e("app/imp.ts", "lib/b.ts").how, e("app/imp.ts", "lib/b.ts").w], ["import", 1000]);
  assert.deepEqual([e("app/use.ts", "app/near.ts").how, e("app/use.ts", "app/near.ts").w], ["dir", 500]);
  assert.deepEqual([e("y/uses.ts", "x/only.ts").how, e("y/uses.ts", "x/only.ts").w], ["unique", 500]);
  assert.deepEqual([e("y/uses.ts", "p/two.ts").how, e("y/uses.ts", "p/two.ts").w], ["name", 125]);
  assert.deepEqual([e("y/uses.ts", "q/two.ts").how, e("y/uses.ts", "q/two.ts").w], ["name", 125]);
  assert.equal(s.edges.filter((x) => x.from === s.byPath.get("z/self.ts")).length, 0, "a file's use of its own definition is local: no edge");
  assert.equal(s.edges.filter((x) => x.from === s.byPath.get("w/common.ts")).length, 0, "more than 16 definers: declined");
  assert.deepEqual([e("s/use.rb", "r/lib.rb").how, e("s/use.rb", "r/lib.rb").w], ["unique", 250], "a second-class language's name edges ×0.5");
});

test("member references weigh ×0.5; the specific-name prior ×1.7", async () => {
  const { edge } = await graph({
    "a/k.ts": "export class K {\n  run() {\n    return 1;\n  }\n}\n",
    "b/u.ts": "export function f(k: any) {\n  return k.run();\n}\n",
    "c/long.ts": "export function loadProjectIndex() {\n  return 1;\n}\n",
    "d/u.ts": "export function g() {\n  return loadProjectIndex();\n}\n",
  });
  assert.equal(edge("b/u.ts", "a/k.ts").w, 250, "unique 0.5 × member 0.5");
  assert.equal(edge("d/u.ts", "c/long.ts").w, 850, "unique 0.5 × specific 1.7");
});

test("a framework string is pinned to the file it names, past same-named definitions elsewhere", async () => {
  const { edge } = await graph({
    "app/__init__.py": "",
    "app/hooks.py": "doc_events = {\"*\": {\"on_update\": \"app.events.sync\"}}\n",
    "app/events.py": "def sync(doc, method=None):\n    pass\n",
    "other/sync.py": "def sync():\n    pass\n",
    "more/sync.py": "def sync():\n    pass\n",
  });
  const pinned = edge("app/hooks.py", "app/events.py");
  assert.ok(pinned);
  assert.equal(pinned.how, "string");
  assert.equal(pinned.w, 1000);
  assert.equal(edge("app/hooks.py", "other/sync.py"), null);
  assert.equal(edge("app/hooks.py", "more/sync.py"), null);
});

test("imports: tsconfig paths through extends, barrels followed to the defining file", async () => {
  const { s, edge } = await graph({
    "tsconfig.base.json": "{ \"compilerOptions\": { \"baseUrl\": \".\", \"paths\": { \"~/*\": [\"./src/*\"] } } }",
    "tsconfig.json": "{\n  // inherits the aliases\n  \"extends\": \"./tsconfig.base.json\",\n}\n",
    "src/feature/deep.ts": "export function deepThing() {\n  return 1;\n}\n",
    "src/feature/mid.ts": "export * from \"./deep\";\n",
    "src/feature/index.ts": "export { deepThing } from \"./mid\";\n",
    "src/app.ts": "import { deepThing } from \"~/feature\";\nexport function app() {\n  return deepThing();\n}\n",
  });
  assert.ok(edge("src/app.ts", "src/feature/deep.ts")?.how === "import");
  assert.deepEqual(s.record("src/app.ts").imp, ["src/feature/deep.ts", "src/feature/index.ts"]);
});

test("ext keeps package names only: never a relative, absolute or URL specifier, a token or odd characters", () => {
  assert.equal(packagePart("react"), "react");
  assert.equal(packagePart("@scope/pkg/sub"), "@scope/pkg");
  assert.equal(packagePart("next/server"), "next");
  assert.equal(packagePart("github.com/gin-gonic/gin", "go"), "gin");
  for (const bad of ["./a", "../b", "/home/someone/x", "C:\\x", "https://example.com/x.js", "//cdn.example.com/x", "node:fs", "a b", "x?token=1", `sk-${"a".repeat(24)}`, "file:///etc/x"]) {
    assert.equal(packagePart(bad), null, bad);
  }
});

test("the resolver: Python relative and absolute modules, src/ roots, dotted paths, unresolved specifiers dropped", () => {
  const files = new Set(["pkg/__init__.py", "pkg/a.py", "pkg/sub/__init__.py", "pkg/sub/b.py", "src/lib/__init__.py", "src/lib/c.py"]);
  const entries = new Map([
    ["pkg/a.py", { rec: { l: "python", d: [] }, x: { imports: [{ s: ".sub", kind: "from", names: [["b", "b"]] }, { s: "lib.c", kind: "module", names: [], ns: "c" }, { s: "requests", kind: "module", names: [], ns: "requests" }, { s: "./weird", kind: "module", names: [] }] } }],
  ]);
  const r = resolverFor({ files, entries, context: new Map() });
  const out = r.resolveImports("pkg/a.py", entries.get("pkg/a.py"));
  assert.deepEqual(out.imp, ["pkg/sub/__init__.py", "pkg/sub/b.py", "src/lib/c.py"]);
  assert.deepEqual(out.ext, ["requests"]);
  assert.equal(out.dropped, 1);
  assert.deepEqual(r.resolveDotted("pkg.sub.b.run"), { name: "run", member: false, to: ["pkg/sub/b.py"] });
  assert.deepEqual(r.resolveDotted("pkg.a.Klass.method"), { name: "method", member: true, to: ["pkg/a.py"] });
  assert.deepEqual(r.resolveDotted("nowhere.x.y"), { name: "nowhere.x.y", member: false, to: null });
});

test("looseJson reads JSON with comments and trailing commas, and gives null for anything else", () => {
  assert.deepEqual(looseJson("{\n // c\n \"a\": [1, 2,], /* d */ \"b\": \"//not a comment\",\n}"), { a: [1, 2], b: "//not a comment" });
  assert.equal(looseJson("{ not json"), null);
});
