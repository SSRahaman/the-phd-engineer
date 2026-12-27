/**
 * A Frappe bench (§9.2): each app is its own scope; core apps (a FRAPPE_CORE name or a
 * github.com/frappe remote) are mapped definitions only, never ranked and never uploaded; a custom
 * app's map borrows their definitions, so `frappe.get_doc` is found locally with the label
 * "(core app frappe)"; inside `apps/<name>/` the scope is that app.
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { cleanup, git, makeRepo, sandbox } from "./helpers/fixtures.mjs";
import { scopesFor } from "../lib/codemap/scope.mjs";
import { loadLocal, refreshAll } from "../lib/codemap/build.mjs";
import { openStore } from "../lib/codemap/store.mjs";
import { FILE_FLAG, runTool } from "../lib/codemap/engine/index.mjs";

after(cleanup);

function bench() {
  const box = sandbox();
  const root = path.join(box.root, "frappe-bench");
  mkdirSync(path.join(root, "sites"), { recursive: true });
  writeFileSync(path.join(root, "sites", "apps.txt"), "frappe\n");
  const core = makeRepo(path.join(root, "apps", "frappe"), box.env, {
    "frappe/__init__.py": "def get_doc(*args, **kwargs):\n    return None\n",
    "frappe/model/__init__.py": "",
    "frappe/model/document.py": "class Document:\n    def save(self):\n        pass\n",
    "frappe/hooks.py": "app_name = \"frappe\"\n",
  });
  git(core, box.env, "remote", "add", "origin", "https://github.com/frappe/frappe.git");
  // a core app by its remote alone: the name is not on the FRAPPE_CORE list
  const org = makeRepo(path.join(root, "apps", "org_tools"), box.env, { "org_tools/__init__.py": "", "org_tools/hooks.py": "app_name = \"org_tools\"\n", "org_tools/util.py": "def org_helper():\n    pass\n" });
  git(org, box.env, "remote", "add", "upstream", "git@github.com:frappe/org_tools.git");
  makeRepo(path.join(root, "apps", "custom"), box.env, {
    "custom/__init__.py": "",
    "custom/hooks.py": "app_name = \"custom\"\ndoc_events = {\"Sales Invoice\": {\"on_submit\": \"custom.events.on_submit\"}}\n",
    "custom/events.py": "import frappe\nfrom frappe.model.document import Document\n\n\ndef on_submit(doc, method=None):\n    d = frappe.get_doc(\"Customer\", doc.customer)\n    d.save()\n",
  });
  return { root, env: box.env };
}

test("a bench: the custom app is the scope; core apps are definitions only, borrowed with their label", async () => {
  const { root, env } = bench();
  const plan = await scopesFor(root);
  assert.deepEqual(plan.scopes.map((s) => [s.scope, s.upload, s.core]), [["app.custom", true, false]]);
  assert.deepEqual(plan.core.map((s) => [s.scope, s.upload, s.core]).sort(), [["app.frappe", false, true], ["app.org_tools", false, true]]);
  const inside = await scopesFor(path.join(root, "apps", "custom", "custom"));
  assert.deepEqual(inside.scopes.map((s) => s.scope), ["app.custom"]);

  const results = await refreshAll(plan, { env, projectId: "p1" });
  assert.deepEqual(results.map((r) => r.status), ["built", "built", "built"], results.map((r) => r.error).join(" | "));
  const store = openStore({ env, projectId: "p1", root: plan.scopes[0].root });
  const { snapshot: s } = loadLocal({ store, root: plan.scopes[0].root });
  const coreFile = s.files.find((f) => f.path === "frappe/model/document.py");
  assert.ok(coreFile, "the core app's files are in the custom app's local map");
  assert.ok(coreFile.flags & FILE_FLAG.CORE);
  assert.equal(coreFile.part, "frappe");
  assert.equal(s.files.find((f) => f.path === "custom/events.py").flags & FILE_FLAG.CORE, 0);
  assert.equal(s.edges.some((e) => s.files[e.to].flags & FILE_FLAG.CORE), false, "core definitions are never ranking targets");
  const r = runTool("phd_find_symbol", s, { name: "Document" }, { project: "bench", source: "local" });
  assert.equal(r.ok, true);
  assert.match(r.text, /frappe\/model\/document\.py:1-3 class Document .*\(core app frappe\)/);
  const store2 = openStore({ env, projectId: "p1", root: plan.core.find((c) => c.scope === "app.frappe").root });
  assert.equal(Object.keys(store2.readAllRecords().get("frappe/model/document.py").rec.r).length, 0, "a core app keeps no references");
});

test("a bench with no app of its own maps nothing and says why", async () => {
  const box = sandbox();
  const root = path.join(box.root, "b");
  mkdirSync(path.join(root, "sites"), { recursive: true });
  writeFileSync(path.join(root, "sites", "apps.txt"), "erpnext\n");
  makeRepo(path.join(root, "apps", "erpnext"), box.env, { "erpnext/__init__.py": "" });
  const plan = await scopesFor(root);
  assert.deepEqual(plan.scopes, []);
  assert.match(plan.note, /no app of your own/);
});
