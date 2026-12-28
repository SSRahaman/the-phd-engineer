/** What `phd` tells of the functions and DocTypes that a Frappe app offers (#card1670). */
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { symlinkSync } from "node:fs";
import path from "node:path";
import { loneApp } from "../lib/index/frappe.mjs";
import { readFrappeApi } from "../lib/index/frappeApi.mjs";
import { clientFor } from "../lib/client.mjs";
import { saveConfig } from "../lib/config.mjs";
import { pushAppApis } from "../lib/push.mjs";
import { readState, updateState } from "../lib/state.mjs";
import { cleanup, git, makeRepo, runCli, sandbox, until, writeTree } from "./helpers/fixtures.mjs";
import { startFakeDashboard, TEST_TOKEN } from "./helpers/fake-dashboard.mjs";

let fake;
before(async () => { fake = await startFakeDashboard(); });
after(async () => { await fake.close(); cleanup(); });

const HOOKS = { "shop_api/__init__.py": "", "shop_api/hooks.py": 'app_name = "shop_api"\n' };
/** The app `shop_api` with these files in its package, as `phd` reads it. */
const read = async (files) => {
  const box = sandbox(), dir = makeRepo(path.join(box.root, "shop_api"), box.env, { ...HOOKS, ...Object.fromEntries(Object.entries(files).map(([f, text]) => [`shop_api/${f}`, text])) });
  return readFrappeApi(dir, "shop_api");
};
const doctype = (name, rest) => ({ [`shop/doctype/${name.toLowerCase().replaceAll(" ", "_")}/${name.toLowerCase().replaceAll(" ", "_")}.json`]: JSON.stringify({ doctype: "DocType", name, module: "Shop", ...rest }, null, 1) });

test("a function is told with its address, arguments, methods, who may call it, its first line and its place", async () => {
  const { functions, left } = await read({ "api/orders.py": `import frappe

@frappe.whitelist(methods=["POST"])
def create_order(customer: str, items: list, note: str | None = None, count=3, paid: bool=False):
    """Create an order for a customer.

    More words.
    """

@frappe.whitelist(allow_guest=True)
def track_order(order_id):
    pass

def helper(x):
    return x
` });
  assert.deepEqual(functions, [
    { name: "shop_api.api.orders.create_order", args: [
      { name: "customer", type: "str" }, { name: "items", type: "list" }, { name: "note", type: "str | None", default: "None" },
      { name: "count", default: "3" }, { name: "paid", type: "bool", default: "False" },
    ], guest: false, methods: ["POST"], about: "Create an order for a customer.", file: "shop_api/api/orders.py", line: 4 },
    { name: "shop_api.api.orders.track_order", args: [{ name: "order_id" }], guest: true, methods: [], about: null, file: "shop_api/api/orders.py", line: 11 },
  ]);
  assert.deepEqual(left, { functions: 0, docTypes: 0 });
});

test("a function that anybody can call is told as one, also with allow_guest=1", async () => {
  const { functions } = await read({ "api/open.py": ["allow_guest=True", "allow_guest=1", "True", "1", "allow_guest=0", "allow_guest=False", "", "xss_safe=True"].map((said, i) => `@frappe.whitelist(${said})\ndef f${i}(): pass\n`).join("\n") });
  assert.deepEqual(functions.map((f) => f.guest), [true, true, true, true, false, false, false, false]);
});

test("a default that is a text is never told, only that there is one", async () => {
  const { functions } = await read({ "api/pay.py": `import frappe

@frappe.whitelist()
def pay(key="sk-live-1", other='hunter2', long="""a
secret, with a ) and = in it""", raw=rb"x1y2", made=frappe._("hunter3"), pair={"token": "hunter4"}, many=["hunter5", 7], empty="", name=DEFAULT_KEY, part=f"hunter{6}"):
    """Pay."""
` });
  const [{ args }] = functions;
  assert.deepEqual(args.map((a) => [a.name, a.default]), [
    ["key", '"…"'], ["other", '"…"'], ["long", '"…"'], ["raw", '"…"'], ["made", 'frappe._("…")'], ["pair", '{"…": "…"}'], ["many", '["…", 7]'], ["empty", '""'], ["name", "DEFAULT_KEY"], ["part", '"…"'],
  ]);
  assert.doesNotMatch(JSON.stringify(functions), /hunter|sk-live|x1y2|secret/);
});

test("a decorator over several lines, others beside it, and a signature over several lines", async () => {
  const { functions } = await read({ "tools.py": `import frappe
from frappe import whitelist

@frappe.whitelist(
    allow_guest=True,   # everybody
    methods=("GET", "QUERY"),
)
# a word between them
@rate_limit(limit=5,
            seconds=60)
async def search(
    word,              # what to look for
    kinds: Literal["Item", "Order"] = None,
    *,
    page: dict[str, list[int]] = {},
    **more
) -> dict:
    'Find things.'

@whitelist(True)
def ping(): pass

@frappe.whitelist(methods=WRITE_METHODS)
def later(*args, x=(1, 2)):
    return "@frappe.whitelist()\\ndef not_one(): pass"

class Order:
    @frappe.whitelist()
    def of_a_form(self): pass

# @frappe.whitelist()
# def not_this(): pass
` });
  assert.deepEqual(functions.map((f) => [f.name, f.guest, f.methods, f.about, f.args.map((a) => [a.name, a.type, a.default])]), [
    ["shop_api.tools.later", false, ["WRITE_METHODS"], null, [["x", undefined, "(1, 2)"]]],
    ["shop_api.tools.ping", true, [], null, []],
    ["shop_api.tools.search", true, ["GET", "QUERY"], "Find things.", [["word", undefined, undefined], ["kinds", 'Literal["Item", "Order"]', "None"], ["page", "dict[str, list[int]]", "{}"], ["**more", undefined, undefined]]],
  ]);
});

test("a function with type parameters is told as every other one (#card1717)", async () => {
  const { functions } = await read({ "api/typed.py": `import frappe

@frappe.whitelist()
def first[T](rows: list[T], word: T | None = None) -> T:
    """The first one."""

@frappe.whitelist()
async def pick[K: (int, str), *Rest, **Named](
    key: K,
): pass
` });
  assert.deepEqual(functions.map((f) => [f.name, f.args, f.about, f.line]), [
    ["shop_api.api.typed.first", [{ name: "rows", type: "list[T]" }, { name: "word", type: "T | None", default: "None" }], "The first one.", 4],
    ["shop_api.api.typed.pick", [{ name: "key", type: "K" }], null, 8],
  ]);
});

test("a function in an if, a try or a with at the top level of a module can be called, a method and a function in a function cannot (#card1717)", async () => {
  const { functions } = await read({ "api/where.py": `import frappe

if (frappe.conf.developer_mode
or frappe.flags.in_test):
    QUERY = """
select 1
"""

    @frappe.whitelist()
    def in_if(): pass
elif 1:
    try:
        import qrcode
    except ImportError:
        pass
    else:
        with frappe.nothing():

            @frappe.whitelist(allow_guest=True)
            # a word between them
            @other
            def deep(word): pass

class Order:
    if True:
        @frappe.whitelist()
        def of_a_form(self): pass

    @frappe.whitelist()
    def of_a_form_too(self): pass

def outer():
    if True:
        @frappe.whitelist()
        def inside(): pass

class Late: pass
if True:
\t@frappe.whitelist()
\tdef with_a_tab(): pass

ROWS = {
row: 1
for row in ()}
@frappe.whitelist()
def last(): pass
` });
  assert.deepEqual(functions.map((f) => [f.name.split(".").at(-1), f.guest, f.args.length, f.line]), [["deep", true, 1, 22], ["in_if", false, 0, 10], ["last", false, 0, 46], ["with_a_tab", false, 0, 40]]);
});

test("a default that is a lambda with several parameters is one default (#card1717)", async () => {
  const { functions: [{ args }] } = await read({ "api/sort.py": `import frappe

@frappe.whitelist()
def sort(rows: list, by=lambda a, b: a - b, *, then: Callable = lambda a, b=lambda c, d: c: (a, b), last=lambda: "key", many={"x": lambda a, b: 1}, page=1): pass
` });
  assert.deepEqual(args, [
    { name: "rows", type: "list" }, { name: "by", default: "lambda a, b: a - b" }, { name: "then", type: "Callable", default: "lambda a, b=lambda c, d: c: (a, b)" },
    { name: "last", default: 'lambda: "…"' }, { name: "many", default: '{"…": lambda a, b: 1}' }, { name: "page", default: "1" },
  ]);
});

test("a DocType is told with its fields: type, what it points to, the choices, and never a default or a description", async () => {
  const { docTypes } = await read({
    ...doctype("Shop Order", { description: "hunter1", fields: [
      { fieldname: "customer", fieldtype: "Link", options: "Shop Customer", reqd: 1, label: "Customer" },
      { fieldname: "status", fieldtype: "Select", options: "\nNew\nPaid", default: "hunter2", description: "hunter3" },
      { fieldname: "sb", fieldtype: "Section Break" }, { fieldname: "logo", fieldtype: "HTML", options: "<b>hunter4</b>" },
      { fieldname: "items", fieldtype: "Table", options: "Shop Order Item" }, { fieldname: "bad name", fieldtype: "Data" },
      { fieldname: "gateway", fieldtype: "Password", default: "hunter5", options: "hunter6" }] }),
    ...doctype("Shop Order Item", { istable: 1, fields: [] }), ...doctype("Shop Settings", { issingle: 1 }),
    "shop/doctype/broken/broken.json": "{", "shop/doctype/readme/other.json": "{}",
  });
  assert.deepEqual(docTypes, [
    { name: "Shop Order", module: "Shop", single: false, table: false, fields: [
      { name: "customer", type: "Link", to: "Shop Customer", required: true }, { name: "status", type: "Select", choices: ["New", "Paid"] },
      { name: "items", type: "Table", to: "Shop Order Item" }, { name: "gateway", type: "Password" }], more: 0 },
    { name: "Shop Order Item", module: "Shop", single: false, table: true, fields: [], more: 0 },
    { name: "Shop Settings", module: "Shop", single: true, table: false, fields: [], more: 0 },
  ]);
  assert.doesNotMatch(JSON.stringify(docTypes), /hunter/);
});

test("a DocType keeps a name of nine words, and a choice list that is too long says that it goes on", async () => {
  const name = "Shop Order Item Extra Fee For Each Delivery Day", choices = (n) => Array.from({ length: n }, (_, i) => `Choice ${i}`);
  const { docTypes: [dt] } = await read(doctype(name, { fields: [{ fieldname: "short", fieldtype: "Select", options: choices(40).join("\n") }, { fieldname: "long", fieldtype: "Select", options: choices(43).join("\n") }] }));
  assert.equal(dt?.name, name);
  assert.deepEqual(dt.fields.map((f) => [f.choices.length, f.choices.at(-1)]), [[40, "Choice 39"], [41, "…"]]);
});

test("what is over a limit is left out and counted", async () => {
  const many = (n, of) => Array.from({ length: n }, (_, i) => of(String(i).padStart(3, "0")));
  const { functions, docTypes, left } = await read({
    "api/all.py": "import frappe\n" + many(310, (i) => `@frappe.whitelist()\ndef f_${i}(): pass\n`).join(""),
    ...Object.assign({}, ...many(203, (i) => doctype(`Record ${i}`, { fields: i === "000" ? many(90, (n) => ({ fieldname: `f_${n}`, fieldtype: "Data" })) : [] }))),
  });
  assert.deepEqual([functions.length, functions.at(-1).name, docTypes.length, left], [300, "shop_api.api.all.f_299", 200, { functions: 10, docTypes: 3 }]);
  assert.deepEqual([docTypes[0].fields.length, docTypes[0].more], [80, 10]);
});

test("a stock app, a project without Frappe and a package that only has a hooks.py are not read", async () => {
  const box = sandbox();
  const at = (name, files) => makeRepo(path.join(box.root, name), box.env, files);
  assert.equal(await loneApp(at("site", { "package.json": "{}", "src/hooks.py": "" })), null);
  assert.equal(await loneApp(at("plain", { "tool/__init__.py": "", "tool/hooks.py": "def before(): pass\n" })), null);
  assert.equal(await loneApp(at("erpnext", { "erpnext/__init__.py": "", "erpnext/hooks.py": 'app_name = "erpnext"\n' })), null);
  assert.equal(await loneApp(at("my-erp", { "erpnext/__init__.py": "", "erpnext/hooks.py": 'app_name = "erpnext"\n' })), null, "in a folder with another name");
  const copy = at("shop-backend", HOOKS);
  assert.deepEqual(await loneApp(copy), { name: "shop_api", dir: copy, branch: "main" }, "a clone in a folder with another name");
});

/* ── over the wire ── */

const linked = async (make, name) => {
  const box = sandbox(), env = { ...box.env, PHD_URL: fake.url, PHD_TOKEN: TEST_TOKEN }, dir = make(box);
  const run = async (...args) => { const r = await runCli(args, { env, cwd: dir }); assert.equal(r.code, 0, r.stdout + r.stderr); return r.stdout; };
  await run("link", "--create", name);
  const project = fake.projects.find((p) => p.name === name);
  return { box, dir, run, project, lists: () => fake.appApis.filter((a) => a.projectId === project.id).map((a) => a.body) };
};
const FN = (name, args = "") => `import frappe\n\n@frappe.whitelist()\ndef ${name}(${args}): pass\n`;

test("phd index sends one list for each own app of a bench, and none of a stock app", async () => {
  const { box, dir, run, lists } = await linked((b) => {
    const bench = writeTree(path.join(b.root, "frappe-bench"), { Procfile: "web: bench serve\n", "sites/apps.txt": "frappe\n" });
    git(bench, b.env, "init", "-q");
    makeRepo(path.join(bench, "apps", "frappe"), b.env, { "frappe/hooks.py": 'app_name = "frappe"\n', "frappe/client.py": FN("get_list") });
    makeRepo(path.join(bench, "apps", "shop_api"), b.env, { ...HOOKS, "shop_api/api.py": FN("one", "a") });
    makeRepo(path.join(bench, "apps", "quiet"), b.env, { "quiet/hooks.py": 'app_name = "quiet"\n' });
    return bench;
  }, "Bench with an API");
  const said = await run("index");
  assert.match(said, /shop_api offers 1 function and 0 DocTypes/);
  assert.match(said, /quiet offers 0 functions and 0 DocTypes/);
  assert.deepEqual(lists().map((l) => [l.data.app, l.data.branch, l.data.functions.map((f) => f.name)]), [["quiet", "main", []], ["shop_api", "main", ["shop_api.api.one"]]]);
  const app = path.join(dir, "apps", "shop_api"), last = (format) => git(app, box.env, "log", "-1", `--format=${format}`);
  assert.deepEqual([lists()[1].data.commitAt, lists()[1].data.commits], [new Date(last("%cI")).toISOString(), [last("%H").trim().slice(0, 12)]]);
  assert.ok(lists()[1].deviceId);
});

test("an app with a project of its own is not in the lists of the bench around it, also when it was before", async () => {
  const names = ["client_api", "elsewhere", "same_api", "shop_api"];
  const { box, dir, run, project, lists } = await linked((b) => {
    const bench = writeTree(path.join(b.root, "frappe-bench"), { Procfile: "web: bench serve\n", "sites/apps.txt": "frappe\n" });
    git(bench, b.env, "init", "-q");
    makeRepo(path.join(bench, "apps", "frappe"), b.env, { "frappe/hooks.py": 'app_name = "frappe"\n' });
    for (const name of names) makeRepo(path.join(bench, "apps", name), b.env, { [`${name}/hooks.py`]: `app_name = "${name}"\n`, [`${name}/api.py`]: FN("one") });
    return bench;
  }, "Bench with a client's app");
  const link = (app, to) => writeTree(path.join(dir, "apps", app), { ".phd.json": JSON.stringify(to) });
  link("elsewhere", { project: project.id, url: "https://other.example.com" }); link("same_api", { project: project.id, url: fake.url });
  await run("index");
  assert.deepEqual(lists().map((l) => l.data.app), ["client_api", "same_api", "shop_api"], "a link to this very project makes no other one, and another dashboard does");
  link("client_api", { project: "p_client", url: fake.url });
  const from = lists().length, said = await run("index");
  assert.deepEqual(lists().slice(from).map((l) => [l.data.app, l.data.functions?.length ?? l.data]), [["client_api", { app: "client_api", apart: true }], ["same_api", 1], ["shop_api", 1]], "what the bench had of it goes");
  assert.doesNotMatch(said, /client_api|elsewhere/);
  assert.equal(readState(box.env).projects[project.id].appApis.client_api, undefined);
  const again = lists().length; await run("index");
  assert.deepEqual(lists().slice(again).map((l) => l.data.app), ["same_api", "shop_api"], "and that is said once");
});

test("the commits that go along show that the work of another computer was pulled, also through a merge that changed nothing here", async () => {
  const box = sandbox(), dir = makeRepo(path.join(box.root, "shop_api"), box.env, { ...HOOKS, "shop_api/api.py": FN("one") });
  const g = (...args) => git(dir, box.env, ...args).trim(), head = () => g("rev-parse", "HEAD").slice(0, 12), commits = async () => (await readFrappeApi(dir, "shop_api")).commits;
  const add = (name) => { writeTree(dir, { [`shop_api/${name}.py`]: FN(name) }); g("add", "-A"); g("commit", "-qm", name); return head(); };
  const first = head();
  g("checkout", "-qb", "office"); const office = add("office");
  g("checkout", "-q", "main"); const laptop = add("laptop");
  assert.deepEqual(await commits(), [laptop, first]);
  g("merge", "-q", "--no-edit", "-s", "ours", "office");
  const now = await commits();
  assert.deepEqual([now[0], now.length, now.includes(office)], [head(), 4, true]);
  writeTree(dir, { "not_in_git/shop_api/api.py": FN("two") });
  const none = await readFrappeApi(path.join(dir, "not_in_git"), "shop_api");
  assert.deepEqual([none.commits, none.commitAt], [[], null], "the commits of the repository around it are not its own");
});

test("two copies of an app on one computer can be told apart, and nothing says where they are", async () => {
  const box = sandbox(), [one, two] = ["frappe-bench", "second-bench"].map((name) => makeRepo(path.join(box.root, name, "shop_api"), box.env, HOOKS)), link = path.join(box.root, "link");
  symlinkSync(one, link);
  const [a, b, c] = await Promise.all([one, two, link].map(async (dir) => (await readFrappeApi(dir, "shop_api")).folder));
  assert.match(a, /^[0-9a-f]{12}$/);
  assert.notEqual(b, a);
  assert.equal(c, a, "one folder, however it is reached");
});

test("phd index sends the list of an app that is linked without a bench", async () => {
  const { run, lists } = await linked((b) => makeRepo(path.join(b.root, "shop-backend"), b.env, { ...HOOKS, "shop_api/api.py": FN("one") }), "App alone");
  assert.match(await run("index"), /shop_api offers 1 function and 0 DocTypes/);
  assert.deepEqual(lists().map((l) => [l.data.app, l.data.functions.length]), [["shop_api", 1]]);
});

test("a dashboard from before that knows no such list gets the rest of the index, and nobody hears of it", async () => {
  const { run, project } = await linked((b) => makeRepo(path.join(b.root, "shop_api"), b.env, { ...HOOKS, "shop_api/api.py": FN("one") }), "Older dashboard");
  fake.failNext.push({ match: /PUT .*\/app-api$/, status: 404, body: null, text: "<html>404: This page could not be found.</html>", times: 1 });
  const said = await run("index");
  assert.doesNotMatch(said, /offers|404|✗/);
  assert.ok(fake.index.get(project.id));
});

test("when only the list does not get through, the index is there all the same, and the next answer sends the list", async () => {
  const { run, project, lists, box } = await linked((b) => makeRepo(path.join(b.root, "shop_api"), b.env, { ...HOOKS, "shop_api/api.py": FN("one") }), "Dropped");
  fake.failNext.push({ match: /PUT .*\/app-api$/, status: 500, body: { error: "the store is busy" }, times: 9 });
  const said = await run("index");
  fake.failNext.length = 0;
  assert.match(said, /✓ indexed/);
  assert.match(said, /shop_api: what it offers was not sent \(the store is busy\)\. The next answer of Claude in this folder sends it, or run phd index again/);
  assert.ok(fake.index.get(project.id));
  assert.equal(readState(box.env).projects[project.id].appApis?.shop_api, undefined, "nothing says that it went up");
  assert.equal(lists().length, 0);
  assert.match(await run("index"), /shop_api offers 1 function/);
});

test("a list that the dashboard refuses is not sent again after each answer, only when the app changed", async () => {
  const { run, project, lists, box, dir } = await linked((b) => makeRepo(path.join(b.root, "shop_api"), b.env, { ...HOOKS, "shop_api/api.py": FN("one") }), "Refused");
  fake.failNext.push({ match: /PUT .*\/app-api$/, status: 400, body: { error: "no such app" }, times: 1 });
  assert.match(await run("index"), /shop_api: what it offers was not sent \(no such app\)\n/);
  const again = () => pushAppApis({ api: clientFor({ url: fake.url, token: TEST_TOKEN }), cfg: {}, env: box.env, root: dir, projectId: project.id, changedOnly: true });
  assert.deepEqual([await again(), lists().length], [[], 0]);
  writeTree(dir, { "shop_api/more.py": FN("two") });
  assert.deepEqual([(await again()).map((a) => a.functions), lists().length], [[2], 1]);
});

test("when the list of another computer stays, phd index says why and what to do", async () => {
  const { run } = await linked((b) => makeRepo(path.join(b.root, "shop_api"), b.env, { ...HOOKS, "shop_api/api.py": FN("one") }), "Behind");
  fake.failNext.push({ match: /PUT .*\/app-api$/, status: 200, body: { ok: true, kept: true, from: "Office" }, times: 1 });
  assert.match(await run("index"), /shop_api: the dashboard keeps the list from Office, which has something that is missing here\. Get the newest code \(git pull\) or commit your change, then run phd index again/);
});

test("after an answer the list goes up by itself, and only where the app changed", async () => {
  const box = sandbox(), app = makeRepo(path.join(box.root, "shop_api"), box.env, { ...HOOKS, "shop_api/api.py": FN("one"), ".phd.json": JSON.stringify({ project: "p_auto", url: fake.url }) });
  fake.projects.push({ id: "p_auto", ref: "proj77", name: "Automatic", framework: "frappe", frappeApp: null, repoUrl: null });
  saveConfig({ url: fake.url, token: TEST_TOKEN, deviceId: "dev_0123456789abcdef01234567", deviceName: "test box" }, box.env);
  const answered = async (event = "Stop", minute = true) => {
    updateState((s) => { s.lastWorker = null; if (minute) delete (s.projects.p_auto ?? {}).gitAt; }, box.env);      // a minute has passed since the last one
    const from = fake.requests.length;
    await runCli(["hook", event], { env: { ...box.env, CLAUDE_PROJECT_DIR: app }, cwd: app, input: JSON.stringify({ session_id: "11111111-2222-4333-8444-555555555555", cwd: app, hook_event_name: event }) });
    const done = await until(() => readState(box.env).lastWorker);
    assert.equal(done.ok, true, done.error);
    return fake.requests.slice(from).filter((r) => r.path.endsWith("/app-api")).map((r) => r.body.data.functions.map((f) => f.name));
  };
  assert.deepEqual(await answered(), [["shop_api.api.one"]]);
  assert.deepEqual(await answered(), [], "nobody touched it");
  writeTree(app, { "README.md": "# Words\n" });
  assert.deepEqual(await answered(), [], "a page is no part of what it offers");
  writeTree(app, { "shop_api/api.py": FN("one") + FN("two") });
  assert.deepEqual(await answered(), [["shop_api.api.one", "shop_api.api.two"]]);
  git(app, box.env, "commit", "-q", "-am", "two");
  assert.equal((await answered()).length, 1, "a commit changes no file, and says which computer has the newest code");
  assert.deepEqual(await answered(), []);
  git(app, box.env, "switch", "-q", "-c", "next");
  assert.equal((await answered()).length, 1, "another branch has a list of its own");

  writeTree(app, { "shop_api/api.py": FN("three") });
  fake.failNext.push({ match: /PUT .*\/app-api$/, status: 500, body: { error: "made up" }, times: 1 });
  await answered();
  assert.deepEqual(await answered(), [["shop_api.api.three"]], "a list that did not arrive goes up after the next answer");

  writeTree(app, { "shop_api/api.py": FN("four") });
  assert.deepEqual(await answered("Stop", false), [], "an answer right after another one waits for the minute");
  assert.deepEqual(await answered("SessionEnd", false), [["shop_api.api.four"]], "the end of the session does not: nobody may come back here for weeks");
  assert.deepEqual(await answered("SessionEnd", false), [], "nobody touched it since");
});
