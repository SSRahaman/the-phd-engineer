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
type Pages = Record<"home" | "bin" | "boards" | "board" | "project", Page>;
const STUBS: Record<string, string> = {
  store: "module.exports = globalThis.__pageStores;",
  "server-only": "",
  "next/headers": "exports.headers = async () => new Headers(globalThis.__pageHeaders);",
  components: "module.exports = new Proxy({}, { get: () => () => null });",
};
const pages = await (async () => {
  const { build } = await import("esbuild");
  const root = path.resolve(import.meta.dirname, "..");
  const out = await build({
    stdin: {
      contents: `
        export * as home from "@/app/page";
        export * as bin from "@/app/bin/page";
        export * as boards from "@/app/boards/page";
        export * as board from "@/app/boards/[id]/page";
        export * as project from "@/app/projects/[id]/page";`,
      resolveDir: root, loader: "ts", sourcefile: "pages.ts",
    },
    bundle: true, write: false, format: "cjs", platform: "node", jsx: "automatic", logLevel: "silent",
    plugins: [{ name: "stubs", setup(b) {
      const to = (name: string) => () => ({ path: name, namespace: "stub" });
      b.onResolve({ filter: /(^|\/)store$/ }, to("store"));
      // The model of the board holds no component, only words: with it, a page says who did something.
      b.onResolve({ filter: /^@\/components\// }, (x) => (x.path === "@/components/board/model" ? undefined : to("components")()));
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

test("Home calls a conversation as Sessions does, and reads the names of the ones it shows (#card1720)", async () => {
  const { CLAUDE_SESSIONS } = await import("../src/lib/store/collections"), store = await stores.getStore(), docs = await stores.getDocStore();
  for (let i = 0; i < 9; i++) {
    await docs.set(CLAUDE_SESSIONS, `session-${i}`, { projectId: project, title: `Question ${i}`, status: "ended", lastActivityAt: new Date(Date.now() - i * 60_000).toISOString() });
    await store.setClaudeSessionName(`session-${i}`, i === 1 ? null : `Name ${i}`);
  }
  const words: string[] = [];
  const walk = (node: unknown, inside: boolean): void => {
    if (Array.isArray(node)) { for (const n of node) walk(n, inside); return; }
    const props = (node as { props?: Record<string, unknown> } | null)?.props;
    if (props?.className === "row-title truncate" && inside && typeof props.children === "string") words.push(props.children);
    if (props) walk(props.children, inside || props["aria-labelledby"] === "home-sessions");
  };
  const cost = await readsOf(async () => walk(await pages.home.default({}), false));
  assert.deepEqual(words, ["Name 0", "Question 1", "Name 2", "Name 3", "Name 4", "Name 5"]);
  assert.equal(cost.by.claude_session_names, 5, "8 have a name, and 6 conversations are shown");
  for (let i = 0; i < 9; i++) { await docs.delete(CLAUDE_SESSIONS, `session-${i}`); await store.setClaudeSessionName(`session-${i}`, null); }
});

test("Home names the colleague who asked for something, and says You to the reader (#card1676)", async () => {
  const { signPrincipal, PRINCIPAL_HEADER } = await import("../src/lib/auth/principal"), { createUser } = await import("../src/lib/auth/users");
  Object.assign(process.env, { PHD_AUTH: "required", PHD_SECRET: "test-secret-for-the-pages" });
  const seen = globalThis as { __pageHeaders?: Record<string, string> };
  try {
    const [asha, ravi] = [(await createUser({ email: "asha@example.com", name: "Asha Rao", role: "owner" }))!, (await createUser({ email: "ravi@example.com", name: "Ravi Nair", role: "member" }))!];
    const store = await stores.getStore();
    await store.addLog({ projectId: project, actor: "you", personId: asha.id, action: "Asked Claude: Mend the total" });
    await store.addLog({ projectId: project, actor: "ai", action: "Mended the total" });
    let words: string[] = [];
    const activity = async (reader: typeof asha) => {
      seen.__pageHeaders = { [PRINCIPAL_HEADER]: signPrincipal({ kind: "user", userId: reader.id, name: reader.name, email: reader.email, role: reader.role, scopes: ["read"], tokenId: null, deviceId: null }) };
      words = [];
      const walk = (node: unknown, inside: boolean): void => {
        if (Array.isArray(node)) { for (const n of node) walk(n, inside); return; }
        if (typeof node === "string" && inside) words.push(node);
        const props = (node as { props?: Record<string, unknown> } | null)?.props;
        if (props) walk(props.children, inside || props["aria-labelledby"] === "home-activity");
      };
      const cost = await readsOf(async () => walk(await pages.home.default({}), false));
      return { who: words.filter((w) => ["Claude", "You", "Asha Rao"].includes(w)), people: cost.by["x:users"] };
    };
    assert.deepEqual(await activity(asha), { who: ["Claude", "You"], people: undefined });
    assert.deepEqual(await activity(ravi), { who: ["Claude", "Asha Rao"], people: 1 });
    await store.addLog({ projectId: project, actor: "ai", action: "**Done**: run `phd sync` twice" });
    await activity(ravi);
    assert.ok(words.includes("Done: run phd sync twice"), "nothing draws the format there, so its signs are left out (#card1795)");
    // The Bin comes with its entries, so the first look at it says it too.
    for (const { id } of [asha, ravi]) await store.deleteSopStep((await store.addSopStep({ projectId: project, text: "**Of** " + id })).id, { by: "you", personId: id });
    const { props } = await pages.bin.default({}) as { props: { initial: { label: string; person?: string | null }[] } };
    assert.deepEqual(props.initial.map((e) => [e.label, e.person]).sort(), [["SOP step: Of " + asha.id, "Asha Rao"], ["SOP step: Of " + ravi.id, undefined]].sort());
  } finally { delete process.env.PHD_AUTH; delete seen.__pageHeaders; }
});

/* ── the table of services (#card1611) ─────────────────────────────────────────────────────── */

/*
  >>> WHY on the Firestore driver and not on the memory store: the open cards come from a list that only that driver keeps,
  and the first look on a server that has just started costs more than the next ones. Both are counted here.
*/
test("the table of services reads no finished card, one list of cards for a whole bench, and little when it is opened again", async () => {
  const { standInForFirestore } = await import("./firestoreStandIn");
  const { saveFacet, saveGitSnapshot } = await import("../src/lib/deviceData");
  const { sealForgeToken } = await import("../src/lib/forgeAuth");
  const route = await import("../src/app/api/projects/[id]/services/route");
  stores.resetStores();
  process.env.PHD_DB_BACKEND = "firestore";
  const db = standInForFirestore();
  try {
    let store = await stores.getStore();
    const account = async (login: string) => (await store.createForgeCredential({ label: login, host: "github", tokenType: "classic", tokenEnc: sealForgeToken("ghp_" + login, "https://api.github.com"), tokenTail: "tail", username: login })).id;
    const accounts = [await account("demo-work"), await account("demo-school"), await account("demo-notes")];
    const report = async (id: string, repos: Record<string, unknown>[]) => { for (const deviceId of ["laptop", "office"]) await saveGitSnapshot(id, { deviceId, deviceName: deviceId, repos }); };
    /** Cards, written at once: one by one takes half a minute on the stand-in. */
    const fill = async (id: string, open: number, finished: number, app: (i: number) => string | null) => {
      const lanes = await store.listColumns((await store.listBoards(id))[0].id), at = new Date().toISOString();
      const rows = Array.from({ length: open + finished }, (_, i) => ({ id: `${id}-${i}`, ref: null, column_id: lanes[i < open ? i % 3 : 4].id, app_ref: app(i), title: `Card ${i}`, body: null, tags: "[]", priority: null, kind: "task", position: i, created_at: at, updated_at: at }));
      await (store as unknown as { rawWrite(table: string, rows: object[]): Promise<void> }).rawWrite("cards", rows);
    };

    const group = await store.createGroup({ name: "Shop" }), members: string[] = [];
    for (const [i, name] of ["Backend", "Website", "Mobile app", "Desktop app", "Shop"].entries()) {
      const p = await store.createProject({ name, slug: `service-${i}`, repoUrl: `https://github.com/demo-work/service-${i}`, forgeCredentialId: accounts[i % 2] });
      await store.updateProject(p.id, { groupId: group.id });
      await report(p.id, [{ root: `/shop/${i}`, branch: "main", remoteUrl: `https://github.com/demo-work/service-${i}`, statusKnown: true }]);
      await fill(p.id, 20, 200, () => null);
      members.push(p.id);
    }
    const bench = (await store.createProject({ name: "Demo bench", slug: "demo-bench" })).id, apps = Array.from({ length: 12 }, (_, i) => `app_${i}`);
    await store.updateProject(bench, { framework: "frappe", frappeApp: "app_0" });
    await saveFacet(bench, "frappe", { data: { bench: "/bench", apps: ["frappe", ...apps].map((name) => ({ name, core: name === "frappe" })) } });
    await report(bench, apps.map((app) => ({ app, root: `/bench/apps/${app}`, branch: "main", remoteUrl: `https://github.com/demo-work/${app}`, statusKnown: true })));
    for (const [i, app] of apps.entries()) await store.setAppAccount(bench, app, { repoUrl: `https://github.com/demo-work/${app}`, forgeCredentialId: accounts[i % 3] });
    await fill(bench, 100, 1_200, (i) => apps[i % 12]);

    // A server that has just started, some minutes later: it keeps no list yet.
    stores.resetStores();
    db.pass(5 * 60_000);
    store = await stores.getStore();
    const look = async (id: string, rows: number) => {
      const before = db.reads;
      const res = await route.GET(new Request(`http://localhost/api/projects/${id}/services`, { headers: { "sec-fetch-site": "same-origin" } }), at(id));
      const answer = (await res.json()) as { rows: { openCards: number | null; account: { login: string | null } }[] };
      assert.equal(answer.rows.length, rows);
      assert.equal(answer.rows.filter((r) => r.account.login).length, id === bench ? 12 : 5);
      assert.equal(answer.rows.reduce((sum, r) => sum + (r.openCards ?? 0), 0), 100);
      return db.reads - before;
    };
    const counted = { group: [await look(members[0], 5), await look(members[0], 5)], bench: [await look(bench, 13), await look(bench, 13)] };
    // Measured on 27 Dec 2026: 165 and 67 for the group, 118 and 18 for the bench. 100 of the first ones are the open cards.
    assert.ok(counted.group[0] <= 170 && counted.group[1] <= 70, JSON.stringify(counted));
    assert.ok(counted.bench[0] <= 120 && counted.bench[1] <= 18, JSON.stringify(counted));
  } finally {
    process.env.PHD_DB_BACKEND = "memory";
    delete (globalThis as { __phdFirestore?: unknown }).__phdFirestore;
    stores.resetStores();
  }
});
