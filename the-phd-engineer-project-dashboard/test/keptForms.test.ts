import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ReactElement, ReactNode } from "react";

/*
  A small form keeps what was typed until the server has it (#card1796). It closed with the click, so a name that was refused or a
  line that broke took the words along. Each component runs in the real React, inside one that draws nothing, and `find` looks
  through the elements it gives. How they look, and where the keyboard is, was seen in a browser.
*/

// ── a stand-in for the page ──
class Ports { port1: { onmessage?: () => void } = {}; port2 = { postMessage: () => setImmediate(() => this.port1.onmessage?.()) }; }
const nothing = { addEventListener() {}, removeEventListener() {} }, told: string[] = [];
const page = { ...nothing, nodeType: 9, hidden: false, activeElement: null, defaultView: null, querySelector: () => null, documentElement: { style: {} } };
const box = { ...nothing, nodeType: 1, nodeName: "DIV", tagName: "DIV", textContent: "", ownerDocument: page };
const kept = new Map<string, string>();
Object.assign(globalThis, {
  ...nothing, document: page, location: new URL("http://localhost/"), window: globalThis, MessageChannel: Ports, MutationObserver: class { observe() {} disconnect() {} }, HTMLIFrameElement: class {}, IS_REACT_ACT_ENVIRONMENT: true,
  localStorage: { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => kept.set(k, v), removeItem: (k: string) => kept.delete(k), key: (i: number) => [...kept.keys()][i] ?? null, get length() { return kept.size; } },
  dispatchEvent: (e: CustomEvent<{ msg: string }>) => told.push(e.detail.msg),
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the props of whatever element a test looks at
type El = ReactElement<Record<string, any>>;
type Part = (props: never) => ReactNode;
const ui = await (async () => {
  const { build } = await import("esbuild");
  const out = await build({
    stdin: {
      contents: `
        import { act, createElement } from "react";
        import { createRoot } from "react-dom/client";
        import { RuntimeProvider } from "@/components/RuntimeProvider";
        export { act };
        export { PromptButton } from "@/components/PromptButton";
        export { TagField } from "@/components/ui/TagField";
        export { Lane } from "@/components/board/Lane";
        export { DriveManager } from "@/components/DriveManager";
        export { AssetsTab } from "@/components/AssetsTab";
        export { ConnectionsPanel } from "@/components/ConnectionsPanel";
        export { AppConnectionsPanel } from "@/components/AppConnectionsPanel";
        export async function show(box, part, props, onDrawn) {
          const root = createRoot(box);
          const Probe = () => { onDrawn(part(props)); return null; };
          await act(async () => root.render(createElement(RuntimeProvider, { value: { authRequired: false, live: false, user: null } }, createElement(Probe))));
          return () => act(async () => root.unmount());
        }`,
      resolveDir: path.resolve(import.meta.dirname, ".."), loader: "tsx",
    },
    bundle: true, write: false, format: "cjs", platform: "node", jsx: "automatic", logLevel: "silent", define: { "process.env.NODE_ENV": '"development"' },
  });
  const dir = mkdtempSync(path.join(os.tmpdir(), "phd-kept-forms-")), file = path.join(dir, "ui.cjs");
  try {
    writeFileSync(file, out.outputFiles[0].text);
    return createRequire(import.meta.url)(file) as Record<"PromptButton" | "TagField" | "Lane" | "DriveManager" | "AssetsTab" | "ConnectionsPanel" | "AppConnectionsPanel", Part>
      & { act(fn: () => unknown): Promise<void>; show(box: object, part: Part, props: object, onDrawn: (now: ReactNode) => void): Promise<() => Promise<void>> };
  } finally { rmSync(dir, { recursive: true, force: true }); }
})();

/** Every element of a tree, also those in a prop such as `actions`. */
function every(node: unknown): El[] {
  if (Array.isArray(node)) return node.flatMap(every);
  if (!node || typeof node !== "object" || !("props" in node)) return [];
  const el = node as El;
  return [el, ...Object.values(el.props ?? {}).flatMap(every)];
}
const settle = () => ui.act(async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); });
async function shown(part: Part, props: object) {
  let now: ReactNode = null;
  const leave = await ui.show({ ...box }, part, props, (drawn) => { now = drawn; });
  await settle();
  const find = (is: (el: El) => boolean) => every(now).find(is);
  const get = (is: (el: El) => boolean, what: string) => find(is) ?? assert.fail(`${what} is not on the page`);
  /** One thing a person does. The answer of the server comes with it, unless `answer` holds it back. */
  const go = async (does: () => unknown) => { await ui.act(async () => { void does(); }); await settle(); };
  /** The same for something that answers whether it was saved. */
  const says = async (does: () => unknown) => { let said: unknown; await go(async () => { said = await does(); }); return said; };
  return { find, get, go, says, leave };
}
const saying = (words: string) => (el: El) => el.type === "button" && [el.props.children].flat().some((c) => typeof c === "string" && c.trim() === words);
const labelled = (label: string) => (el: El) => el.props["aria-label"] === label || el.props.label === label || el.props.ariaLabel === label;
const typing = (value: string) => ({ target: { value } });
const key = (name: string) => ({ key: name, preventDefault() {}, stopPropagation() {}, currentTarget: { blur() {}, focus() {}, value: "" } });

/** What the pages sent, and how the server answers. `null`: the line broke. */
let sent: { method: string; url: string; body: Record<string, unknown> }[], answer: (method: string, url: string, body: Record<string, unknown>) => Response | null | Promise<Response | null>, lists: Record<string, unknown>;
const LONG = "The name is too long: 130 characters, and 120 is the most. Nothing was saved.";
const refuse = (status = 413, error = LONG) => Response.json({ error }, { status });
globalThis.fetch = (async (url: string, init?: RequestInit) => {
  const method = init?.method ?? "GET";
  if (method === "GET") return url in lists ? Response.json(lists[url]) : Response.json([]);
  const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {};
  sent.push({ method, url, body });
  return await answer(method, url, body) ?? Promise.reject(new TypeError("Failed to fetch"));
}) as typeof fetch;
beforeEach(() => { sent = []; told.length = 0; kept.clear(); lists = {}; answer = () => Response.json({ ok: true }); });

test("one value: the field stays with the words until they are saved, and is sent once", async () => {
  const asked: string[] = [];
  let say: (saved: boolean) => void = () => {};
  const { find, get, go, leave } = await shown(ui.PromptButton, { label: "Folder name", children: "New folder", onSubmit: (v: string) => { asked.push(v); return new Promise<boolean>((done) => { say = done; }); } });
  const field = () => get((el) => el.type === "input", "the field");
  await go(() => get((el) => el.type === "button", "the button").props.onClick());
  await go(() => field().props.onChange(typing(" Holiday photos ")));
  await go(() => field().props.onKeyDown(key("Enter")));
  assert.deepEqual(asked, ["Holiday photos"]);
  assert.equal(field().props.value, " Holiday photos ", "nobody has answered yet");
  await go(() => field().props.onKeyDown(key("Enter")));
  assert.equal(asked.length, 1, "a second Enter asks nothing while the first is on its way");
  await go(() => say(false));
  assert.equal(field().props.value, " Holiday photos ", "the server refused it");
  await go(() => field().props.onChange(typing("Photos")));
  await go(() => field().props.onKeyDown(key("Enter")));
  assert.deepEqual(asked, ["Holiday photos", "Photos"], "it can be sent again");
  await go(() => say(true));
  assert.equal(find((el) => el.type === "input"), undefined, "saved: the button is back");
  await leave();
});

test("one value: what answers nothing is taken as it is, and an empty field is given up", async () => {
  const asked: string[] = [];
  const { find, get, go, leave } = await shown(ui.PromptButton, { label: "Tab name", children: "Rename", onSubmit: (v: string) => { asked.push(v); } });
  for (const [typed, then] of [["Plans", ["Plans"]], ["  ", ["Plans"]]] as const) {
    await go(() => get((el) => el.type === "button", "the button").props.onClick());
    await go(() => get((el) => el.type === "input", "the field").props.onChange(typing(typed)));
    await go(() => get((el) => el.type === "input", "the field").props.onKeyDown(key("Enter")));
    assert.deepEqual([asked, find((el) => el.type === "input")], [then, undefined]);
  }
  await leave();
});

test("a tag: Enter and leaving the field both take it, and a refused one stays in the field", async () => {
  const asked: string[] = [];
  let takes = false;
  const { get, go, leave } = await shown(ui.TagField, { label: "Add a tag", onAdd: async (t: string) => { asked.push(t); return takes; } });
  const field = () => get((el) => el.type === "input", "the field").props;
  await go(() => field().onChange(typing(" shop ")));
  await go(() => field().onKeyDown(key("Enter")));
  assert.deepEqual([asked, field().value], [["shop"], " shop "]);
  takes = true;
  await go(() => field().onBlur());
  assert.deepEqual([asked, field().value], [["shop", "shop"], ""]);
  await go(() => field().onBlur());
  assert.equal(asked.length, 2, "an empty field is no tag");
  await leave();
});

test("a lane: a refused name stays in its field", async () => {
  const lane = { id: "l1", title: "To do" };
  const { find, get, go, leave } = await shown(ui.Lane, { lane, lanes: [lane], cards: [], matching: 0, total: 0, filtered: false, dropTarget: false, selectedId: null, defaultKind: null, app: "", apps: [], onOpen() {}, onMove() {}, onChanged() {}, onMore() {} });
  await go(() => get((el) => !!el.props.items?.some?.((i: { id: string }) => i.id === "rename"), "the menu").props.items[0].onSelect());
  const field = () => get(labelled("Lane name"), "the field").props;
  await go(() => field().onChange(typing("Next week")));
  answer = () => refuse();
  await go(() => field().onBlur());
  assert.deepEqual([field().value, told], ["Next week", ["The lane was not renamed. The name is too long: 130 characters, and 120 is the most."]]);
  answer = () => null;
  await go(() => field().onKeyDown(key("Enter")));
  assert.equal(field().value, "Next week", "the line broke");
  answer = () => Response.json({ ok: true });
  await go(() => field().onKeyDown(key("Enter")));
  assert.deepEqual([find(labelled("Lane name")), sent.map((s) => s.body.title)], [undefined, ["Next week", "Next week", "Next week"]]);
  await leave();
});

test("the Drive: a refused name of a file, a folder or a new file stays in its field", async () => {
  const file = { id: "f1", parentId: null, kind: "file", name: "plan.md", contentType: "text/markdown", size: 3, color: null, addedBy: "you", createdAt: "2026-12-01T10:00:00Z", updatedAt: "2026-12-01T10:00:00Z" };
  lists["/api/drive"] = { nodes: [file], path: [] };
  lists["/api/drive/f1"] = { node: file, content: "" };
  const { find, get, go, says, leave } = await shown(ui.DriveManager, {});
  const field = () => get(labelled("New name for plan.md"), "the field").props;
  await go(() => get(labelled("Rename plan.md"), "Rename").props.onClick());
  await go(() => field().onBlur());
  assert.deepEqual([sent, find(labelled("New name for plan.md"))], [[], undefined], "nothing was changed, so nothing is sent");
  await go(() => get(labelled("Rename plan.md"), "Rename").props.onClick());
  await go(() => field().onChange(typing("holiday plan.md")));
  answer = () => refuse();
  await go(() => field().onKeyDown(key("Enter")));
  assert.deepEqual([field().value, told], ["holiday plan.md", [LONG]]);
  answer = () => Response.json(file);
  await go(() => field().onKeyDown(key("Enter")));
  assert.equal(find(labelled("New name for plan.md")), undefined);
  for (const label of ["Folder name", "File name"]) {
    const { onSubmit } = get(labelled(label), label).props;
    answer = () => refuse();
    assert.equal(await says(() => onSubmit("Holiday")), false, `${label}: refused`);
    answer = () => null;
    assert.equal(await says(() => onSubmit("Holiday")), false, `${label}: the line broke`);
    answer = () => Response.json(file);
    assert.equal(await says(() => onSubmit("Holiday")), true, label);
  }
  await leave();
});

test("assets: a refused folder and a refused tag stay in their fields, and two tags one after the other are both kept", async () => {
  const asset = { id: "a1", folder: "assets", name: "logo.svg", contentType: "image/svg+xml", size: 3, tags: ["blue"], createdAt: "2026-12-01T10:00:00Z", updatedAt: "2026-12-01T10:00:00Z" };
  lists["/api/projects/p1/folders"] = [{ id: "d1", path: "assets" }];
  lists["/api/projects/p1/assets"] = [asset];
  const { get, go, says, leave } = await shown(ui.AssetsTab, { projectId: "p1", logoAssetId: null, features: [], palette: [], onChanged() {} });
  const folder = get(labelled("Folder name"), "New folder").props;
  answer = () => refuse();
  assert.equal(await says(() => folder.onSubmit("Pictures")), false);
  answer = () => Response.json({ id: "d2", path: "Mypictures" }, { status: 201 });
  told.length = 0;
  assert.equal(await says(() => folder.onSubmit("My pictures")), true);
  assert.deepEqual([get((el) => el.props.ariaLabel === "Folder", "the folders").props.value, told], ["Mypictures", ["The folder is here called Mypictures. The name of a folder has no spaces and no signs such as &."]]);
  await go(() => get((el) => el.props.ariaLabel === "Folder", "the folders").props.onChange("assets"));
  const tag = () => get(labelled("Add a tag to logo.svg"), "the field for a tag").props;
  answer = () => refuse(413, "These are 31 tags, and 30 is the most. Nothing was saved.");
  assert.equal(await says(() => tag().onAdd("Red")), false);
  answer = (_, __, body) => Response.json({ ...asset, ...body });
  sent = [];
  assert.equal(await says(() => tag().onAdd("Red")), true);
  assert.equal(await says(() => tag().onAdd("green")), true);
  assert.deepEqual(sent.map((s) => s.body.tags), [["blue", "red"], ["blue", "red", "green"]], "the second one knows of the first");
  await leave();
});

const FORM = (el: El) => el.type === "form";
const submit = { preventDefault() {} };

test("connecting projects: what they share was refused, and is sent again without connecting twice", async () => {
  const shop = { id: "p1", name: "Shop", framework: null }, phone = { id: "p2", name: "Phone app", framework: null };
  lists["/api/projects"] = [shop, phone];
  lists["/api/projects/p1/connections"] = { connections: [] };
  lists["/api/groups/g1"] = { id: "g1", ref: "group1", name: "Shop", description: "Old words", members: [] };
  const { find, get, go, leave } = await shown(ui.ConnectionsPanel, { project: { id: "p1", name: `${"Shop ".repeat(50)}`, groupId: null, groupRole: null }, onUpdate() {} });
  await go(() => get(saying("Connect a project"), "Connect a project").props.onClick());
  const project = () => get((el) => el.props.placeholder === "Choose a project", "the choice").props;
  await go(() => project().onChange("p2"));
  await go(() => get((el) => el.props.maxLength === 80, "the role").props.onChange(typing("mobile app")));
  await go(() => get((el) => el.props.maxLength === 4000, "the note").props.onChange(typing("One sign-in for both.")));
  const LONG_TEXT = "The text is too long: 40,012 characters, and 40,000 is the most. Nothing was saved.";
  answer = (method, url) => url === "/api/groups" ? Response.json({ id: "g1" }, { status: 201 }) : url === "/api/groups/g1" ? refuse(413, LONG_TEXT) : Response.json({ ok: true });
  await go(() => get(FORM, "the form").props.onSubmit(submit));
  assert.ok(String(sent[0].body.name).length <= 200, "a group takes 200 characters, and the name of a project can be longer");
  assert.deepEqual(sent.map((s) => `${s.method} ${s.url}`), ["POST /api/groups", "PATCH /api/projects/p1", "PATCH /api/projects/p2", "PATCH /api/groups/g1"]);
  const why = () => every(get(FORM, "the form")).map((el) => el.props.children).filter((c) => typeof c === "string").join(" ");
  assert.match(why(), /The projects are connected, but what they share was not saved\. The text is too long: 40,012 characters, and 40,000 is the most\./, "both halves");
  assert.equal(get((el) => el.props.maxLength === 4000, "the note").props.value, "One sign-in for both.");
  assert.equal(find((el) => el.props.placeholder === "Choose a project"), undefined, "it is connected, so there is nothing to choose");
  sent = [];
  answer = () => Response.json({ ok: true });
  await go(() => get(FORM, "the form").props.onSubmit(submit));
  assert.deepEqual(sent, [{ method: "PATCH", url: "/api/groups/g1", body: { description: "Old words\n- **Phone app**: One sign-in for both.", was: { description: "Old words" } } }], "the line alone");
  assert.equal(find(FORM), undefined, "all of it is saved");
  await leave();
});

test("connecting a bench: the apps that were refused stay chosen, the others are not sent again", async () => {
  lists["/api/projects"] = [{ id: "p1", name: "Shop", framework: null }, { id: "p2", name: "Bench", framework: "frappe" }];
  lists["/api/projects/p1/connections"] = { connections: [] };
  lists["/api/projects/p1/services?of=group"] = { rows: [] };
  lists["/api/projects/p2/facets/frappe"] = { facet: { apps: [{ name: "stock" }, { name: "sales" }, { name: "wages" }] } };
  lists["/api/groups"] = [{ id: "g1", ref: "group1", name: "Shop", description: null, members: [] }];
  const { find, get, go, leave } = await shown(ui.ConnectionsPanel, { project: { id: "p1", name: "Shop", groupId: "g1", groupRole: "r".repeat(150) }, onUpdate() {} });
  await go(() => get(saying("Connect a project"), "Connect a project").props.onClick());
  await go(() => get((el) => el.props.placeholder === "Choose a project", "the choice").props.onChange("p2"));
  const apps = () => get((el) => el.props.noun === "apps", "the apps").props;
  await go(() => apps().onChange(["stock", "sales", "wages"]));
  await go(() => get((el) => el.props.maxLength === 4000, "the note").props.onChange(typing("One price list.")));
  answer = (_, __, body) => body.app === "sales" ? refuse(409, "These two are connected already.") : body.app === "wages" ? null : Response.json({ ok: true });
  await go(() => get(FORM, "the form").props.onSubmit(submit));
  assert.deepEqual([apps().values, get((el) => el.props.maxLength === 4000, "the note").props.value], [["sales", "wages"], "One price list."]);
  assert.ok(sent.filter((s) => s.body.app).every((s) => s.body.role === undefined), "a connection takes a role of 80 characters. The group has this one whole");
  sent = [];
  answer = () => Response.json({ ok: true });
  await go(() => get(FORM, "the form").props.onSubmit(submit));
  assert.deepEqual([sent.map((s) => s.body.app), find(FORM)], [["sales", "wages"], undefined]);
  await leave();
});

test("connecting one app: the apps that were refused stay chosen with the role and the note, whether the server or the line said no", async () => {
  lists["/api/projects"] = [{ id: "p1", name: "Bench", framework: "frappe" }, { id: "p2", name: "Other bench", framework: "frappe" }];
  lists["/api/projects/p1/connections?app=shop&all=1"] = { connections: [], connected: [], shared: null, group: null };
  lists["/api/projects/p2/facets/frappe"] = { facet: { apps: [{ name: "stock" }, { name: "sales" }, { name: "wages" }] } };
  const { find, get, go, leave } = await shown(ui.AppConnectionsPanel, { projectId: "p1", app: "shop" });
  await go(() => get(saying("Connect a project"), "Connect a project").props.onClick());
  await go(() => get((el) => el.props.placeholder === "Choose a project", "the choice").props.onChange("p2"));
  const now = () => [get((el) => el.props.noun === "apps", "the apps").props.values, get((el) => el.props.maxLength === 80, "the role").props.value, get((el) => el.props.maxLength === 4000, "the note").props.value];
  await go(() => get((el) => el.props.noun === "apps", "the apps").props.onChange(["stock", "sales", "wages"]));
  await go(() => get((el) => el.props.maxLength === 80, "the role").props.onChange(typing("warehouse")));
  await go(() => get((el) => el.props.maxLength === 4000, "the note").props.onChange(typing("One price list.")));
  answer = (_, __, body) => body.connectedApp === "sales" ? refuse(409, "These two are connected already.") : Response.json({ ok: true });
  await go(() => get(FORM, "the form").props.onSubmit(submit));
  assert.deepEqual(now(), [["sales"], "warehouse", "One price list."]);
  // The line breaks at the second of three: the first is connected and is not sent again.
  await go(() => get((el) => el.props.noun === "apps", "the apps").props.onChange(["sales", "stock", "wages"]));
  answer = (_, __, body) => body.connectedApp === "sales" ? Response.json({ ok: true }) : null;
  await go(() => get(FORM, "the form").props.onSubmit(submit));
  assert.deepEqual(now(), [["stock", "wages"], "warehouse", "One price list."]);
  sent = [];
  answer = () => Response.json({ ok: true });
  await go(() => get(FORM, "the form").props.onSubmit(submit));
  assert.deepEqual([sent.map((s) => s.body.connectedApp), find(FORM)], [["stock", "wages"], undefined]);
  await leave();
});
