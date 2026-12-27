import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

/*
  What the pages with cards on them read, run for real: each page's own code against the memory store,
  with the components on it left out.

  >>> WHY the tab title has a test: Next prepares every link that comes into view, and for that it works out
  the title of the page behind it. The board's title was taken from the whole board, so a look at Home
  read a board of 1,300 cards for each card it linked to, while the person waited (#card1363).
*/
delete process.env.PHD_TEST_DB_BACKEND; // the reads are counted on the memory driver (readMeter.ts), also in `npm run test:sqlite`
process.env.PHD_DB_BACKEND = "memory";
process.env.PHD_MODE = "local";
delete process.env.PHD_AUTH;
const { readsOf } = await import("./readMeter");
const stores = await import("../src/lib/store");

type Page = { default(props: object): Promise<unknown>; generateMetadata?(props: object): Promise<{ title?: unknown }> };
type Pages = Record<"home" | "boards" | "board" | "project", Page>;
const STUBS: Record<string, string> = {
  store: "module.exports = globalThis.__pageStores;",
  "server-only": "",
  "next/headers": "exports.headers = async () => new Headers();",
  components: "module.exports = new Proxy({}, { get: () => () => null });",
};
const pages = await (async () => {
  const { build } = await import("esbuild");
  const root = path.resolve(import.meta.dirname, "..");
  const out = await build({
    stdin: {
      contents: `
        export * as home from "@/app/page";
        export * as boards from "@/app/boards/page";
        export * as board from "@/app/boards/[id]/page";
        export * as project from "@/app/projects/[id]/page";`,
      resolveDir: root, loader: "ts", sourcefile: "pages.ts",
    },
    bundle: true, write: false, format: "cjs", platform: "node", jsx: "automatic", logLevel: "silent",
    plugins: [{ name: "stubs", setup(b) {
      const to = (name: string) => () => ({ path: name, namespace: "stub" });
      b.onResolve({ filter: /(^|\/)store$/ }, to("store"));
      b.onResolve({ filter: /^@\/components\// }, to("components"));
      b.onResolve({ filter: /^(server-only|next\/headers)$/ }, (a) => ({ path: a.path, namespace: "stub" }));
      b.onLoad({ filter: /.*/, namespace: "stub" }, (a) => ({ contents: STUBS[a.path], loader: "js" }));
    } }],
  });
  (globalThis as { __pageStores?: unknown }).__pageStores = stores;
  const dir = mkdtempSync(path.join(os.tmpdir(), "phd-pages-"));
  try {
    writeFileSync(path.join(dir, "pages.cjs"), out.outputFiles[0].text);
    return createRequire(import.meta.url)(path.join(dir, "pages.cjs")) as Pages;
  } finally { rmSync(dir, { recursive: true, force: true }); }
})();

const OPEN = 40, FINISHED = 200;
let project = "", board = "";
before(async () => {
  const store = await stores.getStore(), p = await store.createProject({ name: "Atlas", slug: "atlas" });
  project = p.id;
  board = (await store.listBoards(p.id))[0].id;
  const lanes = await store.listColumns(board);
  for (let i = 0; i < OPEN; i++) await store.createCard({ columnId: lanes[i % 4].id, title: "Open " + i });
  for (let i = 0; i < FINISHED; i++) await store.createCard({ columnId: lanes[4].id, title: "Done " + i });
});
after(() => stores.resetStores());
const at = (id: string) => ({ params: Promise.resolve({ id }), searchParams: Promise.resolve({}) });

/** The time that stands beside a project on Home. */
async function lastOnHome(id: string): Promise<string> {
  const times: string[] = [];
  const walk = (node: unknown, inside: boolean): void => {
    if (Array.isArray(node)) { for (const n of node) walk(n, inside); return; }
    const props = (node as { props?: { href?: string; iso?: string; children?: unknown } } | null)?.props;
    if (!props) return;
    const here = inside || props.href === "/projects/" + id;
    if (here && props.iso) times.push(props.iso);
    walk(props.children, here);
  };
  walk(await pages.home.default({}), false);
  assert.equal(times.length, 1, "one row, one time");
  return times[0];
}

test("the title of a page behind a link reads no cards", async () => {
  let title: unknown;
  const cost = await readsOf(async () => { title = (await pages.board.generateMetadata!(at(board))).title; });
  assert.equal(title, "Atlas board");
  assert.equal(cost.by.cards, undefined, JSON.stringify(cost.by));
  assert.equal((await pages.board.generateMetadata!(at("nothing"))).title, "Board");
  const second = await readsOf(async () => { title = (await pages.project.generateMetadata!(at(project))).title; });
  assert.equal(title, "Atlas");
  assert.equal(second.total, 1);
});

test("each page reads a card once, and Home leaves the finished ones", async () => {
  const cards = async (page: Page, props: object) => (await readsOf(() => page.default(props))).by.cards;
  assert.equal(await cards(pages.board, at(board)), OPEN + FINISHED);
  assert.equal(await cards(pages.project, at(project)), OPEN + FINISHED);
  assert.equal(await cards(pages.boards, at("")), OPEN + FINISHED);
  assert.equal(await cards(pages.home, {}), OPEN);
});

test("Home shows when a finished card was edited or commented on, and still reads none of them", async () => {
  const store = await stores.getStore(), done = (await store.listColumns(board))[4].id;
  const { id } = await store.createCard({ columnId: done, title: "Login", body: "<p>Old</p>" });
  const news: Record<string, () => Promise<unknown>> = {
    "an edit": () => store.updateCard(id, { title: "Sign in" }, "you"),
    "a new description": () => store.updateCard(id, { body: "<p>New</p>" }, "you", { body: "<p>Old</p>" }),
    "a person's note": () => store.addCardFeedback({ cardId: id, note: "The total is wrong", by: "you" }),
    "a note from Claude": () => store.addCardFeedback({ cardId: id, note: "Looked at it", by: "ai" }),
    "a comment on accepting it twice": () => store.moveCard(id, done, "end", { note: "Good", by: "you" }),
    "a card that is added as finished": () => store.createCard({ columnId: done, title: "Done long ago" }),
  };
  for (const [what, change] of Object.entries(news)) {
    const before = await lastOnHome(project);
    await change();
    assert.ok(await lastOnHome(project) > before, what);
  }
  const before = await lastOnHome(project);
  await store.moveCard(id, done, 0);
  await store.updateCard(id, { title: "Sign in" }, "you");
  assert.equal(await lastOnHome(project), before, "another place in the lane, or a save that changes nothing, is no news");
  assert.equal((await readsOf(() => pages.home.default({}))).by.cards, OPEN);
});
