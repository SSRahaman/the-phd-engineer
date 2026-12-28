import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { fresh, key, labelled, load, refuse as no, saying, server, shown, told, typing, type El } from "./screen";

/*
  A small form keeps what was typed until the server has it (#card1796). It closed with the click, so a name that was refused or a
  line that broke took the words along. How the forms look, and where the keyboard is, was seen in a browser.
*/
const ui = await load({
  PromptButton: "@/components/PromptButton", TagField: "@/components/ui/TagField", Lane: "@/components/board/Lane", DriveManager: "@/components/DriveManager",
  AssetsTab: "@/components/AssetsTab", ConnectionsPanel: "@/components/ConnectionsPanel", AppConnectionsPanel: "@/components/AppConnectionsPanel",
});
const LONG = "The name is too long: 130 characters, and 120 is the most. Nothing was saved.";
const refuse = (status = 413, error = LONG) => no(error, status);
beforeEach(fresh);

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
  // The browser says "blur" for the whole window too. The field is then still the one that has the keyboard on this page.
  const input = {}, page = document as unknown as { activeElement: unknown }, blur = () => go(() => field().onBlur({ currentTarget: input }));
  page.activeElement = input;
  await blur();
  assert.deepEqual([asked, field().value], [["shop"], " shop "], "another window is in front: half a word is no tag");
  page.activeElement = null;
  await blur();
  assert.deepEqual([asked, field().value], [["shop", "shop"], ""]);
  await blur();
  assert.equal(asked.length, 2, "an empty field is no tag");
  await leave();
});

test("a lane: a refused name stays in its field", async () => {
  const lane = { id: "l1", title: "To do" };
  const { find, get, go, leave } = await shown(ui.Lane, { lane, lanes: [lane], cards: [], matching: 0, total: 0, filtered: false, dropTarget: false, selectedId: null, defaultKind: null, app: "", apps: [], onOpen() {}, onMove() {}, onChanged() {}, onMore() {} });
  await go(() => get((el) => !!el.props.items?.some?.((i: { id: string }) => i.id === "rename"), "the menu").props.items[0].onSelect());
  const field = () => get(labelled("Lane name"), "the field").props;
  await go(() => field().onChange(typing("Next week")));
  server.answer = () => refuse();
  await go(() => field().onBlur());
  assert.deepEqual([field().value, told], ["Next week", ["The lane was not renamed. The name is too long: 130 characters, and 120 is the most."]]);
  server.answer = () => null;
  await go(() => field().onKeyDown(key("Enter")));
  assert.equal(field().value, "Next week", "the line broke");
  server.answer = () => Response.json({ ok: true });
  await go(() => field().onKeyDown(key("Enter")));
  assert.deepEqual([find(labelled("Lane name")), server.sent.map((s) => s.body.title)], [undefined, ["Next week", "Next week", "Next week"]]);
  await leave();
});

test("the Drive: a refused name of a file, a folder or a new file stays in its field", async () => {
  const file = { id: "f1", parentId: null, kind: "file", name: "plan.md", contentType: "text/markdown", size: 3, color: null, addedBy: "you", createdAt: "2026-12-01T10:00:00Z", updatedAt: "2026-12-01T10:00:00Z" };
  server.lists["/api/drive"] = { nodes: [file], path: [] };
  server.lists["/api/drive/f1"] = { node: file, content: "" };
  const { find, get, go, says, leave } = await shown(ui.DriveManager, {});
  const field = () => get(labelled("New name for plan.md"), "the field").props;
  await go(() => get(labelled("Rename plan.md"), "Rename").props.onClick());
  await go(() => field().onBlur());
  assert.deepEqual([server.sent, find(labelled("New name for plan.md"))], [[], undefined], "nothing was changed, so nothing is sent");
  await go(() => get(labelled("Rename plan.md"), "Rename").props.onClick());
  await go(() => field().onChange(typing("holiday plan.md")));
  server.answer = () => refuse();
  await go(() => field().onKeyDown(key("Enter")));
  assert.deepEqual([field().value, told], ["holiday plan.md", [LONG]]);
  server.answer = () => Response.json(file);
  await go(() => field().onKeyDown(key("Enter")));
  assert.equal(find(labelled("New name for plan.md")), undefined);
  for (const label of ["Folder name", "File name"]) {
    const { onSubmit } = get(labelled(label), label).props;
    server.answer = () => refuse();
    assert.equal(await says(() => onSubmit("Holiday")), false, `${label}: refused`);
    server.answer = () => null;
    assert.equal(await says(() => onSubmit("Holiday")), false, `${label}: the line broke`);
    server.answer = () => Response.json(file);
    assert.equal(await says(() => onSubmit("Holiday")), true, label);
  }
  await leave();
});

test("assets: a refused folder and a refused tag stay in their fields, and two tags one after the other are both kept", async () => {
  const asset = { id: "a1", folder: "assets", name: "logo.svg", contentType: "image/svg+xml", size: 3, tags: ["blue"], createdAt: "2026-12-01T10:00:00Z", updatedAt: "2026-12-01T10:00:00Z" };
  server.lists["/api/projects/p1/folders"] = [{ id: "d1", path: "assets" }];
  server.lists["/api/projects/p1/assets"] = [asset];
  const { get, go, says, leave } = await shown(ui.AssetsTab, { projectId: "p1", logoAssetId: null, features: [], palette: [], onChanged() {} });
  const folder = get(labelled("Folder name"), "New folder").props;
  server.answer = () => refuse();
  assert.equal(await says(() => folder.onSubmit("Pictures")), false);
  server.answer = () => Response.json({ id: "d2", path: "Mypictures" }, { status: 201 });
  told.length = 0;
  assert.equal(await says(() => folder.onSubmit("My pictures")), true);
  assert.deepEqual([get((el) => el.props.ariaLabel === "Folder", "the folders").props.value, told], ["Mypictures", ["The folder is here called Mypictures. The name of a folder has no spaces and no signs such as &."]]);
  await go(() => get((el) => el.props.ariaLabel === "Folder", "the folders").props.onChange("assets"));
  const tag = () => get(labelled("Add a tag to logo.svg"), "the field for a tag").props;
  server.answer = () => refuse(413, "These are 31 tags, and 30 is the most. Nothing was saved.");
  assert.equal(await says(() => tag().onAdd("Red")), false);
  server.answer = (_, __, body) => Response.json({ ...asset, ...body });
  server.sent = [];
  assert.equal(await says(() => tag().onAdd("Red")), true);
  assert.equal(await says(() => tag().onAdd("green")), true);
  assert.deepEqual(server.sent.map((s) => s.body.tags), [["blue", "red"], ["blue", "red", "green"]], "the second one knows of the first");
  await leave();
});

const FORM = (el: El) => el.type === "form";
const submit = { preventDefault() {} };

test("connecting projects: what they share was refused, and is sent again without connecting twice", async () => {
  const shop = { id: "p1", name: "Shop", framework: null }, phone = { id: "p2", name: "Phone app", framework: null };
  server.lists["/api/projects"] = [shop, phone];
  server.lists["/api/projects/p1/connections"] = { connections: [] };
  server.lists["/api/groups/g1"] = { id: "g1", ref: "group1", name: "Shop", description: "Old words", members: [] };
  const { find, get, go, words, leave } = await shown(ui.ConnectionsPanel, { project: { id: "p1", name: "Shop ".repeat(50), groupId: null, groupRole: null }, onUpdate() {} });
  await go(() => get(saying("Connect a project"), "Connect a project").props.onClick());
  const project = () => get((el) => el.props.placeholder === "Choose a project", "the choice").props;
  await go(() => project().onChange("p2"));
  await go(() => get((el) => el.props.maxLength === 200, "the role").props.onChange(typing("mobile app")));
  await go(() => get((el) => el.props.maxLength === 4000, "the note").props.onChange(typing("One sign-in for both.")));
  const LONG_TEXT = "The text is too long: 40,012 characters, and 40,000 is the most. Nothing was saved.";
  server.answer = (method, url) => url === "/api/groups" ? Response.json({ id: "g1" }, { status: 201 }) : url === "/api/groups/g1" ? refuse(413, LONG_TEXT) : Response.json({ ok: true });
  await go(() => get(FORM, "the form").props.onSubmit(submit));
  assert.ok(String(server.sent[0].body.name).length <= 200, "a group takes 200 characters, and the name of a project can be longer");
  assert.deepEqual(server.sent.map((s) => `${s.method} ${s.url}`), ["POST /api/groups", "PATCH /api/projects/p1", "PATCH /api/projects/p2", "PATCH /api/groups/g1"]);
  assert.match(words(), /The projects are connected, but what they share was not saved\. The text is too long: 40,012 characters, and 40,000 is the most\./, "both halves");
  assert.equal(get((el) => el.props.maxLength === 4000, "the note").props.value, "One sign-in for both.");
  assert.equal(find((el) => el.props.placeholder === "Choose a project"), undefined, "it is connected, so there is nothing to choose");
  server.sent = [];
  server.answer = () => Response.json({ ok: true });
  await go(() => get(FORM, "the form").props.onSubmit(submit));
  assert.deepEqual(server.sent, [{ method: "PATCH", url: "/api/groups/g1", body: { description: "Old words\n- **Phone app**: One sign-in for both.", was: { description: "Old words" } } }], "the line alone");
  assert.equal(find(FORM), undefined, "all of it is saved");
  await leave();
});

test("connecting projects: what they share is written once, also when only the answer was lost", async () => {
  const group = { id: "g1", ref: "group1", name: "Shop", description: "Old words", members: [] };
  server.lists["/api/projects"] = [{ id: "p1", name: "Shop", framework: null }, { id: "p2", name: "Phone app", framework: null }];
  server.lists["/api/projects/p1/connections"] = { connections: [] };
  server.lists["/api/projects/p1/services?of=group"] = { rows: [] };
  server.lists["/api/groups/g1"] = group;
  const { find, get, go, leave } = await shown(ui.ConnectionsPanel, { project: { id: "p1", name: "Shop", groupId: "g1", groupRole: null }, onUpdate() {} });
  await go(() => get(saying("Connect a project"), "Connect a project").props.onClick());
  await go(() => get((el) => el.props.placeholder === "Choose a project", "the choice").props.onChange("p2"));
  await go(() => get((el) => el.props.maxLength === 4000, "the note").props.onChange(typing("One sign-in for both.")));
  let lost = true;
  server.answer = (_, url, body) => { if (url === "/api/groups/g1") group.description = String(body.description); return url === "/api/groups/g1" && lost ? null : Response.json({ ok: true }); };
  await go(() => get(FORM, "the form").props.onSubmit(submit));
  assert.ok(find(FORM), "the page does not know that it is saved");
  lost = false;
  await go(() => get(FORM, "the form").props.onSubmit(submit));
  assert.deepEqual([group.description, find(FORM)], ["Old words\n- **Phone app**: One sign-in for both.", undefined]);
  await leave();
});

test("connecting a bench: the apps that were refused stay chosen, the others are not sent again", async () => {
  server.lists["/api/projects"] = [{ id: "p1", name: "Shop", framework: null }, { id: "p2", name: "Bench", framework: "frappe" }];
  server.lists["/api/projects/p1/connections"] = { connections: [] };
  server.lists["/api/projects/p1/services?of=group"] = { rows: [] };
  server.lists["/api/projects/p2/facets/frappe"] = { facet: { apps: [{ name: "stock" }, { name: "sales" }, { name: "wages" }] } };
  server.lists["/api/groups"] = [{ id: "g1", ref: "group1", name: "Shop", description: null, members: [] }];
  const { find, get, go, leave } = await shown(ui.ConnectionsPanel, { project: { id: "p1", name: "Shop", groupId: "g1", groupRole: "r".repeat(200) }, onUpdate() {} });
  await go(() => get(saying("Connect a project"), "Connect a project").props.onClick());
  await go(() => get((el) => el.props.placeholder === "Choose a project", "the choice").props.onChange("p2"));
  const apps = () => get((el) => el.props.noun === "apps", "the apps").props;
  await go(() => apps().onChange(["stock", "sales", "wages"]));
  await go(() => get((el) => el.props.maxLength === 4000, "the note").props.onChange(typing("One price list.")));
  server.answer = (_, __, body) => body.app === "sales" ? refuse(409, "These two are connected already.") : body.app === "wages" ? null : Response.json({ ok: true });
  await go(() => get(FORM, "the form").props.onSubmit(submit));
  assert.deepEqual([apps().values, get((el) => el.props.maxLength === 4000, "the note").props.value], [["sales", "wages"], "One price list."]);
  assert.ok(server.sent.filter((s) => s.body.app).every((s) => s.body.role === "r".repeat(200)), "the longest role of a project goes to each app whole");
  server.sent = [];
  server.answer = () => Response.json({ ok: true });
  await go(() => get(FORM, "the form").props.onSubmit(submit));
  assert.deepEqual([server.sent.map((s) => s.body.app), find(FORM)], [["sales", "wages"], undefined]);
  await leave();
});

test("connecting one app: the apps that were refused stay chosen with the role and the note, whether the server or the line said no", async () => {
  server.lists["/api/projects"] = [{ id: "p1", name: "Bench", framework: "frappe" }, { id: "p2", name: "Other bench", framework: "frappe" }];
  server.lists["/api/projects/p1/connections?app=shop&all=1"] = { connections: [], connected: [], shared: null, group: null };
  server.lists["/api/projects/p2/facets/frappe"] = { facet: { apps: [{ name: "stock" }, { name: "sales" }, { name: "wages" }] } };
  const { find, get, go, leave } = await shown(ui.AppConnectionsPanel, { projectId: "p1", app: "shop" });
  await go(() => get(saying("Connect a project"), "Connect a project").props.onClick());
  await go(() => get((el) => el.props.placeholder === "Choose a project", "the choice").props.onChange("p2"));
  const now = () => [get((el) => el.props.noun === "apps", "the apps").props.values, get((el) => el.props.maxLength === 200, "the role").props.value, get((el) => el.props.maxLength === 4000, "the note").props.value];
  await go(() => get((el) => el.props.noun === "apps", "the apps").props.onChange(["stock", "sales", "wages"]));
  await go(() => get((el) => el.props.maxLength === 200, "the role").props.onChange(typing("warehouse")));
  await go(() => get((el) => el.props.maxLength === 4000, "the note").props.onChange(typing("One price list.")));
  server.answer = (_, __, body) => body.connectedApp === "sales" ? refuse(409, "These two are connected already.") : Response.json({ ok: true });
  await go(() => get(FORM, "the form").props.onSubmit(submit));
  assert.deepEqual(now(), [["sales"], "warehouse", "One price list."]);
  // The line breaks at the second of three: the first is connected and is not sent again.
  await go(() => get((el) => el.props.noun === "apps", "the apps").props.onChange(["sales", "stock", "wages"]));
  server.answer = (_, __, body) => body.connectedApp === "sales" ? Response.json({ ok: true }) : null;
  await go(() => get(FORM, "the form").props.onSubmit(submit));
  assert.deepEqual(now(), [["stock", "wages"], "warehouse", "One price list."]);
  server.sent = [];
  server.answer = () => Response.json({ ok: true });
  await go(() => get(FORM, "the form").props.onSubmit(submit));
  assert.deepEqual([server.sent.map((s) => s.body.connectedApp), find(FORM)], [["stock", "wages"], undefined]);
  await leave();
});
