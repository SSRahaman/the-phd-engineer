import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ReactElement, ReactNode } from "react";

/*
  The page of the Bin (components/BinView.tsx) shows what is in the Bin, also after its own buttons (#card1605).
  It runs in the real React, in a component that draws nothing, and asks the real routes. What they do is in binSuite.ts.
*/
process.env.PHD_DB_BACKEND = "memory";
process.env.PHD_MODE = "local";
delete process.env.PHD_AUTH;
const { getStore } = await import("../src/lib/store");
const { binEntries } = await import("../src/lib/bin");
const one = await import("../src/app/api/trash/[id]/route"), all = await import("../src/app/api/trash/route");

// ── a stand-in for the page ──
class Ports { port1: { onmessage?: () => void } = {}; port2 = { postMessage: () => setImmediate(() => this.port1.onmessage?.()) }; }
const nothing = { addEventListener() {}, removeEventListener() {} }, told: string[] = [];
/** A server that takes its time: no request goes on before this. */
let slow = Promise.resolve();
const page = { ...nothing, nodeType: 9, hidden: false, activeElement: null, defaultView: null, querySelector: () => null };
const box = { ...nothing, nodeType: 1, nodeName: "DIV", tagName: "DIV", textContent: "", ownerDocument: page };
Object.assign(globalThis, {
  ...nothing, document: page, location: new URL("http://localhost/"), window: globalThis, MessageChannel: Ports, HTMLIFrameElement: class {}, IS_REACT_ACT_ENVIRONMENT: true,
  dispatchEvent: (e: CustomEvent<{ msg: string }>) => told.push(e.detail.msg),
  fetch: async (url: string, init: RequestInit) => {
    await slow;
    const id = url.split("/").at(-1)!, method = init.method as "POST" | "DELETE", req = new Request(`http://localhost${url}`, { method, headers: { "sec-fetch-site": "same-origin" } });
    return url === "/api/trash" ? all.DELETE(req) : one[method](req, { params: Promise.resolve({ id }) });
  },
});

type Row = { label: string; about: string[]; /** Its buttons are off. */ waits: boolean; press(button: "Restore" | "Delete forever"): Promise<void>; /** Presses Restore and goes on before the answer. */ begin(): Promise<void> };
type Tree = ReactElement<Record<string, unknown> & { children?: ReactNode }>;
const ui = await (async () => {
  const { build } = await import("esbuild");
  const out = await build({
    stdin: {
      contents: `
        import { act, createElement } from "react";
        import { createRoot } from "react-dom/client";
        import { BinView } from "@/components/BinView";
        export { act };
        export async function show(box, props, onDrawn) {
          await act(async () => createRoot(box).render(createElement(() => { onDrawn(BinView(props)); return null; })));
        }`,
      resolveDir: path.resolve(import.meta.dirname, ".."), loader: "tsx",
    },
    bundle: true, write: false, format: "cjs", platform: "node", jsx: "automatic", logLevel: "silent", define: { "process.env.NODE_ENV": '"development"' },
  });
  const dir = mkdtempSync(path.join(os.tmpdir(), "phd-bin-page-")), file = path.join(dir, "ui.cjs");
  try {
    writeFileSync(file, out.outputFiles[0].text);
    return createRequire(import.meta.url)(file) as { act(fn: () => unknown): Promise<void>; show(box: object, props: object, onDrawn: (tree: Tree) => void): Promise<void> };
  } finally { rmSync(dir, { recursive: true, force: true }); }
})();

const store = await getStore(), inBin = async () => (await store.listTrash(500)).map((e) => e.label);
/** Every element in the tree that `is` says yes to. */
function find(node: ReactNode, is: (e: Tree) => boolean): Tree[] {
  if (Array.isArray(node)) return node.flatMap((n) => find(n, is));
  if (!node || typeof node !== "object" || !("props" in node)) return [];
  const e = node as Tree;
  return [...(is(e) ? [e] : []), ...find(e.props.children, is)];
}
let tree!: Tree;
/** The button beside the title: it is off while the Bin is emptied, and says so. */
const emptyButton = () => find(tree, (e) => "actions" in e.props)[0].props.actions as Tree;
/** Opens the page as the server gives it. `rows()` is what it shows now. */
async function open(): Promise<() => Row[]> {
  told.length = 0;
  await ui.show({ ...box }, { initial: await binEntries(null), most: 500 }, (drawn) => { tree = drawn; });
  return () => find(tree, (e) => e.type === "li").map((li) => ({
    label: find(li, (e) => e.props.className === "row-title")[0].props.children as string,
    about: find(find(li, (e) => e.props.className === "row-meta")[0].props.children, (e) => e.type === "span").map((e) => [e.props.children].flat().filter((x) => typeof x === "string").join("")),
    waits: find(li, (e) => e.props.children === "Restore")[0].props.disabled === true,
    begin: () => ui.act(async () => (find(li, (e) => e.props.children === "Restore")[0].props.onClick as () => void)()),
    press: (name) => ui.act(async () => {
      const button = find(li, (e) => e.props.children === name)[0].props, before = told.length;
      (button.onConfirm as () => void ?? button.onClick as () => void)();
      // The page tells every end of it. How long that takes depends on the database the tests run on.
      for (let i = 0; i < 1000 && told.length === before; i++) await new Promise((r) => setTimeout(r, 5));
    }),
  }));
}
/** A project with a card that was deleted before it. */
async function deleted(name: string, card: string) {
  const { id } = await store.createProject({ name, slug: name.toLowerCase() });
  const [lane] = (await store.getBoard((await store.listBoards(id))[0].id))!.columns;
  await store.deleteCard((await store.createCard({ columnId: lane.id, title: card })).id);
  await store.deleteProject(id);
}

test("what goes with a project that is deleted for good leaves the page too", async () => {
  await deleted("Atlas", "Buy the domain");
  await deleted("Borealis", "Draw the logo");
  const rows = await open(), labels = () => rows().map((r) => r.label);
  assert.deepEqual(labels().sort(), ["Atlas", "Borealis", "Buy the domain", "Draw the logo"]);
  assert.equal((await store.listTrash(500)).find((e) => e.label === "Atlas")!.origin, "1 board · 0 cards · 0 notes");
  await rows().find((r) => r.label === "Atlas")!.press("Delete forever");
  assert.deepEqual(labels(), await inBin(), "the page offers to restore what is no longer there");
  assert.deepEqual(labels().sort(), ["Borealis", "Draw the logo"]);
  assert.deepEqual(told, ["Atlas was deleted for good, with 1 item that you deleted in it before."]);
});

test("Restore of something that has left the Bin says so, and the row goes. So does Delete forever", async () => {
  for (const button of ["Restore", "Delete forever"] as const) {
    await deleted("Elm", "Water the tree");
    const rows = await open();
    await store.purgeTrash((await store.listTrash(500)).filter((e) => e.label === "Water the tree").map((e) => e.id));   // another window
    await rows().find((r) => r.label === "Water the tree")!.press(button);
    assert.deepEqual(told, ["Water the tree is no longer in the Bin. It was restored or deleted for good meanwhile."], button);
    assert.deepEqual(rows().map((r) => r.label), await inBin());
  }
});

test("each line names the project, and the folder of the Drive, that the thing came from (#card1655)", async () => {
  await deleted("Cedar", "Sign the contract");
  const live = await store.createProject({ name: "Dune", slug: "dune" }), [lane] = (await store.getBoard((await store.listBoards(live.id))[0].id))!.columns;
  await store.deleteCard((await store.createCard({ columnId: lane.id, title: "Paint the door" })).id);
  const plans = await store.createDriveFolder({ parentId: null, name: "Plans" }), year = await store.createDriveFolder({ parentId: plans.id, name: "2026" });
  const save = (parentId: string | null, key: string) => store.upsertDriveFile({ parentId, name: "CLAUDE.md", key: `drive/${key}`, contentType: "text/plain", size: 5 });
  const file = await save(year.id, "a");
  await save(year.id, "b");
  await store.deleteDriveNode(file.id);
  await store.deleteDriveNode((await save(null, "c")).id);
  await store.deleteDriveNode(plans.id);
  const rows = await open(), about = (label: string) => rows().filter((r) => r.label === label).map((r) => r.about.slice(0, -1));
  assert.deepEqual(about("Sign the contract"), [["Cedar (in the Bin too)", "Cedar board · To do"]]);
  assert.deepEqual(about("Paint the door"), [["Dune", "Dune board · To do"]]);
  assert.deepEqual(about("CLAUDE.md"), [["top of the Drive"], ["Plans / 2026"], ["Plans / 2026 · replaced by a newer file"]]);
  assert.deepEqual(about("Plans"), [["top of the Drive · folder with 1 item"]]);
  await rows().find((r) => r.label === "Cedar")!.press("Restore");
  assert.deepEqual(about("Sign the contract"), [["Cedar", "Cedar board · To do"]], "its project is back");
});

test("while the server is slow, every row waits for its own answer, and the button says that the Bin is being emptied", async () => {
  await deleted("Elm", "Water the elm");
  await deleted("Fir", "Cut the fir");
  const rows = await open(), row = (label: string) => rows().find((r) => r.label === label)!;
  let answer!: () => void;
  const hold = () => { slow = new Promise((go) => { answer = go; }); };
  const answered = (most: number) => ui.act(async () => { answer(); for (let i = 0; i < 1000 && told.length < most; i++) await new Promise((r) => setTimeout(r, 5)); });
  hold();
  await row("Elm").begin();
  await row("Fir").begin();
  assert.deepEqual([row("Elm").waits, row("Fir").waits, row("Cut the fir").waits], [true, true, false], "a second press on Elm would end in an error");
  await answered(2);
  assert.deepEqual([...told].sort(), ["Elm was restored to where it was.", "Fir was restored to where it was."]);

  hold();
  assert.deepEqual([emptyButton().props.disabled, emptyButton().props.children], [false, "Empty bin"]);
  await ui.act(async () => (emptyButton().props.onConfirm as () => void)());
  assert.deepEqual([emptyButton().props.disabled, emptyButton().props.children], [true, "Emptying"]);
  await answered(3);
  assert.equal(told[2], "The Bin was emptied.");
  assert.deepEqual([rows(), await inBin()], [[], []]);
});
