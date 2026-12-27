/** One board serves every app of a bench: a new card says which app it is for, and a session in an app hears of the cards that name none (#card1658). */
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";

process.env.PHD_DB_BACKEND = "memory";
process.env.PHD_STORAGE_BACKEND = "memory";
const { agentBriefing } = await import("../src/lib/agentBriefing");
const { contextSnapshot } = await import("../src/lib/projectContext");
const { getStore } = await import("../src/lib/store");
const { buildTools } = await import("../src/app/api/mcp/tools");

const root = path.resolve(import.meta.dirname, "..");
interface Words { text: string; kind: string; app?: string }
/* The form as a person finds it with words in it, drawn for real. What they typed comes from the test and not from a browser. */
const draw = await (async () => {
  const { build } = await import("esbuild");
  const out = await build({
    stdin: {
      contents: `
        import { createElement } from "react";
        import { renderToStaticMarkup } from "react-dom/server";
        import { AddCard } from "@/components/board/AddCard";
        export const draw = (words, board) => { globalThis.typedWords = words;
          return renderToStaticMarkup(createElement(AddCard, { laneId: "todo", laneTitle: "To do", defaultKind: null, onAdded() {}, ...board })); };`,
      resolveDir: root, loader: "tsx", sourcefile: "form.tsx",
    },
    bundle: true, write: false, format: "cjs", platform: "node", jsx: "automatic", logLevel: "silent",
    define: { "process.env.NODE_ENV": '"production"' },
    plugins: [{ name: "stubs", setup(b) {
      b.onResolve({ filter: /\/useDraft$/ }, () => ({ path: "draft", namespace: "stub" }));
      b.onLoad({ filter: /.*/, namespace: "stub" }, () => ({ contents: `module.exports = { useDraft: () => ({ now: globalThis.typedWords, waiting: false, kept: true }), addWords: () => {} };`, loader: "js" }));
    } }],
  });
  const dir = mkdtempSync(path.join(os.tmpdir(), "phd-form-"));
  try {
    writeFileSync(path.join(dir, "ui.cjs"), out.outputFiles[0].text);
    return (createRequire(import.meta.url)(path.join(dir, "ui.cjs")) as { draw(words: Words, board: { app: string; apps: string[] }): string }).draw;
  } finally { rmSync(dir, { recursive: true, force: true }); }
})();
/** What a menu of the form shows as chosen. Null: there is no such menu. */
const chosen = (html: string, menu: string) => new RegExp(`aria-label="${menu}"[^>]*><span[^>]*>([^<]*)<`).exec(html)?.[1] ?? null;

test("a new card on a bench says which app it is for: the one the board shows, or the bench itself", () => {
  const apps = ["hr_tools", "sales_app"], typed = { text: "Print the payslip", kind: "bug" };
  const app = (words: Words, shown: string, all = apps) => chosen(draw(words, { app: shown, apps: all }), "App");
  assert.equal(app(typed, "hr_tools"), "hr_tools", "also for words that a release before this one kept");
  assert.equal(app(typed, ""), "The bench itself", "the board shows all apps");
  assert.equal(app({ ...typed, app: "sales_app" }, "hr_tools"), "sales_app", "the app a title was typed for stays, whatever the board shows by now");
  assert.equal(app({ ...typed, app: "" }, "hr_tools"), "The bench itself", "a card for the whole bench, while the board shows one app");
  assert.equal(app({ ...typed, app: "new_app" }, ""), "new_app", "the list of the apps is still on its way");

  const html = draw(typed, { app: "", apps: [] });
  assert.equal(chosen(html, "Kind"), "Bug");
  assert.equal(chosen(html, "App"), null, "a project that is no bench has the form it had");
});

test("every menu of apps has one name for the whole bench", () => {
  const files = readdirSync(path.join(root, "src/components"), { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".tsx"));
  const holding = (words: string) => files.filter((f) => readFileSync(path.join(root, "src/components", f), "utf8").includes(words));
  assert.deepEqual(holding('"No app"'), [], "the board called it so");
  assert.deepEqual(holding('"The bench itself"'), ["AppScope.tsx"], "one place gives it to all of them");
});

test("a session in an app hears of the open cards that name no app, in one line", async () => {
  const store = await getStore(), made = await store.createProject({ name: "Practice bench", slug: "practice-bench" });
  const p = (await store.updateProject(made.id, { framework: "frappe", frappeApp: "sales_app" }))!;
  const lanes = await store.listColumns((await store.listBoards(p.id))[0].id);
  const add = (title: string, appRef: string | null, lane = 0) => store.createCard({ columnId: lanes[lane].id, title, appRef, kind: "task" });
  const tool = async (args: object) => await buildTools({ origin: "http://localhost", headers: {} }).find((t) => t.name === "phd_project_context")!.run({ projectId: p.id, ...args }) as Record<string, unknown>;
  const cards = async (app: string | null) => (await agentBriefing(p.id, { app }))!.text.split("\n## Open cards ")[1]?.split("\n\n")[0] ?? null;

  const own = await add("Print the payslip", "hr_tools");
  assert.equal(await cards("hr_tools"), `(1: 0 bugs, 1 task)\n- #${own.ref} [task] (To do) Print the payslip`, "every card names its app: nothing is added");
  assert.ok(!("cardsWithoutApp" in await tool({ app: "hr_tools" })) || (await tool({ app: "hr_tools" })).cardsWithoutApp === undefined);

  await add("Round the total", "sales_app");
  await add("Shipped long ago", null, lanes.length - 1);
  const backup = await add("Back up every night", null);
  const one = `1 open card is about the bench itself, or nobody chose its app yet: #${backup.ref} (phd_get_card)`;
  assert.equal(await cards("hr_tools"), `(1: 0 bugs, 1 task)\n- #${own.ref} [task] (To do) Print the payslip\n- ${one}`);
  const python = await add("Move to the next Python", null, 1);
  const two = `2 open cards are about the bench itself, or nobody chose their app yet: #${python.ref}, #${backup.ref} (phd_get_card)`;
  assert.equal(await cards("new_app"), `(0: 0 bugs, 0 tasks)\n- ${two}`, "an app without a card of its own, and what is in hand comes first");

  const inApp = await tool({ app: "hr_tools" });
  assert.deepEqual([(inApp.openWork as { ref: string }[]).map((c) => c.ref), inApp.cardsWithoutApp], [[own.ref], two]);
  assert.ok(Object.keys(inApp).indexOf("cardsWithoutApp") === Object.keys(inApp).indexOf("openWork") + 1, "beside the cards of the app, never where a long answer is cut");

  // In the bench folder the list has them all, and the copy on a computer stays as it was: a new part would load it again everywhere.
  assert.match((await cards(null))!, /^\(4: 0 bugs, 4 tasks\)/);
  assert.doesNotMatch((await cards(null))!, /the bench itself/);
  assert.doesNotMatch(JSON.stringify([await tool({}), (await contextSnapshot(p.id))!.context]), /cardsWithoutApp/);

  for (let n = 0; n < 9; n++) await add(`More ${n}`, null);
  assert.match((await cards("hr_tools"))!, /\n- 11 open cards are about the bench itself, or nobody chose their app yet: (#card\d+, ){7}#card\d+ and 3 more \(phd_get_board\)$/);
});

test("in a project that is one app, every open card is a card of that app", async () => {
  // Its cards name no app, because the board has no menu for one there. A tool that names the app heard that they are about the bench.
  const store = await getStore(), made = await store.createProject({ name: "Sales app", slug: "sales-app-alone" });
  const p = (await store.updateProject(made.id, { framework: "frappe", frappeApp: "sales_app" }))!;
  const lane = (await store.listColumns((await store.listBoards(p.id))[0].id))[0];
  const plain = await store.createCard({ columnId: lane.id, title: "Print the invoice", kind: "bug" }), named = await store.createCard({ columnId: lane.id, title: "Round the total", appRef: "sales_app", kind: "task" });
  const tool = buildTools({ origin: "http://localhost", headers: {} }).find((t) => t.name === "phd_project_context")!;
  for (const app of ["sales_app", null]) {
    const brief = (await agentBriefing(p.id, { app }))!.text, context = await tool.run({ projectId: p.id, ...(app && { app }) }) as { openWork: { ref: string }[]; cardsWithoutApp?: string };
    assert.match(brief, /\n## Open cards \(2: 1 bug, 1 task\)\n/, String(app));
    assert.doesNotMatch(brief, /the bench itself/, String(app));
    assert.deepEqual([context.openWork.map((c) => c.ref).sort(), context.cardsWithoutApp], [[plain.ref, named.ref].sort(), undefined], String(app));
  }
});
