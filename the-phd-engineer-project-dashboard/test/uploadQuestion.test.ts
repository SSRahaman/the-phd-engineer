import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ReactElement, ReactNode } from "react";
import { assetFileName, driveFileName } from "../src/lib/fileName";

/*
  The question before an upload (components/useUpload.tsx, #card1581): when it is asked, and what is sent after each answer.
  The hook runs in the real React, in a component that draws nothing. What the routes do with an upload is in takenNames.test.ts.
*/

// ── a stand-in for the page ──
class Ports { port1: { onmessage?: () => void } = {}; port2 = { postMessage: () => setImmediate(() => this.port1.onmessage?.()) }; }
const nothing = { addEventListener() {}, removeEventListener() {} }, told: string[] = [];
const page = { ...nothing, nodeType: 9, hidden: false, activeElement: null, defaultView: null, querySelector: () => null };
const box = { ...nothing, nodeType: 1, nodeName: "DIV", tagName: "DIV", textContent: "", ownerDocument: page };
Object.assign(globalThis, {
  ...nothing, document: page, location: new URL("http://localhost/"), window: globalThis, MessageChannel: Ports, HTMLIFrameElement: class {}, IS_REACT_ACT_ENVIRONMENT: true,
  dispatchEvent: (e: CustomEvent<{ msg: string }>) => told.push(e.detail.msg),
});

type Upload = (files: File[], place: import("../src/components/useUpload").UploadPlace) => Promise<string | null>;
interface Shown { upload: Upload; busy: boolean; question: ReactElement<{ open: boolean; title: string; children: ReactNode; footer: ReactElement<{ children: ReactElement<{ children: string; onClick(): void }>[] }> }> }
const ui = await (async () => {
  const { build } = await import("esbuild");
  const out = await build({
    stdin: {
      contents: `
        import { act, createElement } from "react";
        import { createRoot } from "react-dom/client";
        import { renderToStaticMarkup } from "react-dom/server";
        import { useUpload } from "@/components/useUpload";
        export { act };
        export const words = (node) => renderToStaticMarkup(node).replace(/<[^>]+>/g, " ").replace(/\\s+/g, " ").trim();
        export async function show(box, onDrawn) {
          const root = createRoot(box);
          await act(async () => root.render(createElement(() => { onDrawn(useUpload()); return null; })));
          return () => act(async () => root.unmount());
        }`,
      resolveDir: path.resolve(import.meta.dirname, ".."), loader: "tsx",
    },
    bundle: true, write: false, format: "cjs", platform: "node", jsx: "automatic", logLevel: "silent", define: { "process.env.NODE_ENV": '"development"' },
  });
  const dir = mkdtempSync(path.join(os.tmpdir(), "phd-upload-question-")), file = path.join(dir, "ui.cjs");
  try {
    writeFileSync(file, out.outputFiles[0].text);
    return createRequire(import.meta.url)(file) as { act(fn: () => unknown): Promise<void>; words(node: ReactNode): string; show(box: object, onDrawn: (now: Shown) => void): Promise<() => Promise<void>> };
  } finally { rmSync(dir, { recursive: true, force: true }); }
})();

/** The folder on the server, and what was sent to it. `list`: how it answers when the page looks into the folder. */
let nameOf: (given: string) => string, folder: string[], sent: string[], list: () => Promise<Response>, refuse: (name: string) => Response | null, now: Shown, leave: () => Promise<void>;
globalThis.fetch = (async (url: string, init?: RequestInit) => {
  if (init?.method !== "POST") return list();
  const q = new URL(url, "http://localhost").searchParams, name = nameOf(q.get("name")!), how = q.get("taken");
  const no = refuse(name);
  if (no) return no;
  sent.push(`${q.get("name")} ${how}`);
  const replaced = how === "replace" && folder.includes(name);
  folder.push(name);
  return Response.json({ replaced }, { status: 201 });
}) as typeof fetch;
beforeEach(async () => {
  nameOf = assetFileName; folder = ["logo.png", "my_plan.txt"]; sent = []; told.length = 0; list = async () => Response.json(folder); refuse = () => null;
  leave = await ui.show({ ...box }, (drawn) => { now = drawn; });
});

const settle = () => ui.act(async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); });
/** Drops these files into the folder. `receipt` is what the person is told in the end. */
async function drop(...files: (string | File)[]) {
  const done: { receipt?: string | null } = {};
  await ui.act(async () => {
    void now.upload(files.map((f) => (typeof f === "string" ? new File(["words"], f) : f)), { label: "pics", nameOf, list: "/list", namesIn: (a) => a as string[], to: (n) => `/upload?name=${encodeURIComponent(n)}` })
      .then((receipt) => { done.receipt = receipt; });
  });
  await settle();
  return done;
}
const question = () => (now.question.props.open ? `${now.question.props.title}. ${ui.words(now.question.props.children)}` : null);
async function answer(button: "Replace" | "Keep both" | "Cancel") {
  await ui.act(async () => now.question.props.footer.props.children.find((b) => b.props.children === button)!.props.onClick());
  await settle();
}

test("a name that is taken is asked about before anything is sent, and Cancel sends nothing", async () => {
  const done = await drop("new.png", "logo.png");
  assert.match(question()!, /^This name is taken\. There is already a file with this name in pics: logo\.png/);
  assert.deepEqual(sent, []);
  await answer("Cancel");
  assert.deepEqual([question(), sent, done.receipt], [null, [], null]);
});

test("Replace is only for the names that were asked about, and free names are not asked about", async () => {
  const done = await drop("logo.png", "new.png", "logo.png");
  await answer("Replace");
  // The second file with one name is another file. The free name can be taken by now, and nobody was asked about that one.
  assert.deepEqual(sent, ["logo.png replace", "new.png both", "logo.png both"]);
  assert.equal(done.receipt, "Uploaded 3 files to pics. The older one is in the Bin.");
  await drop("other.png");
  assert.deepEqual([question(), sent.at(-1)], [null, "other.png both"]);
  await drop("logo.png");
  await answer("Keep both");
  assert.equal(sent.at(-1), "logo.png both");
});

test("files that are dropped while others are on their way wait: every question is answered, and every file arrives", async () => {
  const slow = Promise.withResolvers<void>();
  list = async () => { await slow.promise; return Response.json(folder); };
  await drop("logo.png");
  await drop("my_plan.txt");
  assert.equal(now.busy, true, "the page can say that something is on its way");
  slow.resolve();
  await settle();
  assert.match(question()!, /logo\.png/, "the first question stays until it is answered");
  assert.equal(now.busy, false, "nothing is sent before the answer");
  await answer("Replace");
  assert.match(question()!, /my_plan\.txt/);
  await answer("Replace");
  assert.deepEqual([sent, now.busy], [["logo.png replace", "my_plan.txt replace"], false]);
});

test("the same new file dropped twice, because nothing seemed to happen, is asked about the second time", async () => {
  const slow = Promise.withResolvers<void>();
  list = async () => { const there = [...folder]; await slow.promise; return Response.json(there); };
  await drop("new.png");
  await drop("new.png");
  slow.resolve();
  await settle();
  assert.match(question()!, /new\.png/);
  await answer("Cancel");
  assert.deepEqual(sent, ["new.png both"]);
});

test("the folder could not be read, or only half of it: nothing is sent, and the person is told", async () => {
  for (const broken of [async () => { throw new TypeError("Failed to fetch"); }, async () => new Response('["logo.p'), async () => new Response("", { status: 500 })]) {
    told.length = 0; list = broken;
    const done = await drop("logo.png");
    assert.deepEqual([question(), sent, done.receipt, told.map((t) => t.split(".")[0])], [null, [], null, ["Nothing was uploaded"]]);
  }
});

test("whoever leaves the page without an answer is told that nothing was sent", async () => {
  const told1 = "logo.png was not uploaded to pics: a name is taken there. Open the folder and upload again to choose what happens.";
  const open = await drop("logo.png");
  assert.match(question()!, /logo\.png/);
  await leave();
  await settle();
  assert.deepEqual([sent, open.receipt, told], [[], null, [told1]], "the question went away with the page");

  leave = await ui.show({ ...box }, (drawn) => { now = drawn; });
  const slow = Promise.withResolvers<void>();
  list = async () => { await slow.promise; return Response.json(folder); };
  const taken = await drop("logo.png"), free = await drop("new.png");
  await leave();
  slow.resolve();
  await settle();
  assert.deepEqual([sent, taken.receipt, free.receipt], [["new.png both"], null, "Uploaded 1 file to pics."]);
  assert.deepEqual(told, [told1, told1], "the page was gone before it could ask");
});

test("files that did not arrive are told in one message for each reason, with their number", async () => {
  const names = Array.from({ length: 50 }, (_, i) => `photo ${i + 1}.png`);
  refuse = (name) => { if (+name.match(/\d+/)![0] > 20) throw new TypeError("Failed to fetch"); return name === "photo_3.png" ? Response.json({ error: "too large" }, { status: 413 }) : null; };
  const done = await drop(...names);
  assert.equal(done.receipt, "Uploaded 19 files to pics.");
  assert.deepEqual(told, ["photo 3.png was not uploaded: too large", "photo 21.png, photo 22.png, photo 23.png and 27 more were not uploaded. The server could not be reached. Check the connection and try again."]);
});

test("what an upload was refused for is said in the words of every other button (#card1655)", async () => {
  const says = async (status: number, body: string) => { told.length = 0; refuse = () => new Response(body, { status }); await drop("plan.txt"); return told.join("|"); };
  assert.equal(await says(401, '{"error":"unauthorized — sign in, or send an access token"}'), "plan.txt was not uploaded. Your sign-in has ended. Sign in again.");
  assert.equal(await says(403, '{"error":"forbidden — this needs the \"admin\" permission"}'), "plan.txt was not uploaded. You do not have permission for this.");
  assert.equal(await says(404, '{"error":"This folder was deleted meanwhile. Choose another folder."}'), "plan.txt was not uploaded: This folder was deleted meanwhile. Choose another folder.");
  assert.equal(await says(500, ""), "plan.txt was not uploaded. Try again.", "the connection is fine");
  // The host in front of the dashboard refuses a body with a page of its own. "Check the connection" was the answer to it.
  assert.equal(await says(413, "<html>Request Entity Too Large</html>"), "plan.txt was not uploaded. It is too large to save. Shorten it or remove an image.");
});

test("a file over the limit is not sent, and the message names the limit (#card1655)", async () => {
  const film = Object.defineProperty(new File(["frames"], "film.mp4"), "size", { value: 40_000_000 });
  const done = await drop("plan.txt", film);
  assert.deepEqual([sent, done.receipt], [["plan.txt both"], "Uploaded 1 file to pics."]);
  assert.deepEqual(told, ["film.mp4 was not uploaded: This is too large (40 MB). At most 32 MB can be sent at once. Nothing was saved."]);
});

test("the question says the name that the person knows, and the one the file has here", async () => {
  await drop("my plan.txt", "logo.png");
  assert.match(question()!, /^2 names are taken\..* my plan\.txt , here called my_plan\.txt logo\.png Replace/);
});

// A Mac writes "ö" as two signs, and a narrow space before "PM" in the name of a screenshot.
test("two names that look the same are not told as two (#card1606)", async () => {
  nameOf = driveFileName; folder = ["Größe.png", "Screenshot 4.15 PM.png"];
  await drop("Gro\u0308ße.png", "Screenshot 4.15\u202fPM.png");
  assert.match(question()!, /^2 names are taken\./);
  assert.doesNotMatch(question()!, /here called/);
});
