/** The rules every project carries: they reach Claude by every route, and only where they apply. */
import assert from "node:assert/strict";
import test from "node:test";
import type { MemoryEntry } from "../src/lib/store/types";

process.env.PHD_DB_BACKEND = "memory";
process.env.PHD_STORAGE_BACKEND = "memory";
const { DOC_RULE } = await import("../src/lib/docs/rules");
const { benchReminder, benchRule, SKILL_RULE, standingRules, withStandingRules } = await import("../src/lib/standingRules");
const { agentBriefing, promptDigest, sopBlock, sopHashOf, DIGEST_BUDGET, TEXT_BUDGET } = await import("../src/lib/agentBriefing");
const { buildBriefing } = await import("../src/lib/briefing");
const { saveFacet } = await import("../src/lib/deviceData");
const { renderMarkdown } = await import("../src/lib/markdown");
const { newestNotes } = await import("../src/lib/projectMemory");
const { composePrompt } = await import("../src/lib/promptTemplate");
const { contextSnapshot } = await import("../src/lib/projectContext");
const { seedStandardSop } = await import("../src/lib/sopSeed");
const { getStore } = await import("../src/lib/store");
const memoryRoute = await import("../src/app/api/projects/[id]/memory/route");
const { projectContext } = await import("../src/lib/projectContext");
const sopRoute = await import("../src/app/api/projects/[id]/sop/route");
const template = await import("../src/app/api/projects/[id]/template/route");

const bench = { framework: "frappe", frappeApp: "sales_app" };
/** A project. A Frappe one is a whole bench: a computer has reported its apps. (One app without a bench: oneApp.test.ts.) */
const project = async (name: string, on: { framework: string | null; frappeApp: string | null }) => {
  const store = await getStore();
  const p = await store.createProject({ name, slug: name.toLowerCase().replace(/\W+/g, "-") });
  if (on.framework === "frappe") await saveFacet(p.id, "frappe", { data: { bench: "/home/alex/frappe-bench", apps: [{ name: "frappe", core: true }, { name: "sales_app", core: false }], sites: [] } });
  return (await store.updateProject(p.id, on))!;
};

test("only a Frappe project gets the bench rule, also when it is built on more than Frappe", () => {
  for (const framework of [null, "nextjs", "frappe-ui"]) {
    assert.equal(benchRule({ framework, frappeApp: "sales_app" }), null);
    assert.equal(benchReminder({ framework, frappeApp: null }), null);
    assert.deepEqual(standingRules({ framework, frappeApp: null }), [DOC_RULE, SKILL_RULE]);
  }
  assert.match(benchRule({ framework: "rust,frappe", frappeApp: "sales_app" })!, /apps\/sales_app\/\.claude/);
});

test("the bench rule names the project app, and never a path that is not an app", () => {
  assert.match(benchRule(bench)!, /^Memory on this bench\./, "the agent quotes these words");
  assert.match(benchRule(bench)!, /The project app is `sales_app`/);
  for (const frappeApp of [null, "", "../other", "a b", "x`y", "a".repeat(101)]) {
    const rule = benchRule({ framework: "frappe", frappeApp })!;
    assert.doesNotMatch(rule, /The project app is/);
    assert.match(benchReminder({ framework: "frappe", frappeApp })!, /apps\/<app>\/\.claude/);
  }
});

test("in an app of the bench both rules name that app, and in a stock app none", () => {
  assert.match(benchReminder(bench, "hr_tools")!, /apps\/hr_tools\/\.claude/);
  assert.match(benchRule(bench, "hr_tools")!, /You are working on `hr_tools`, so its memory is in `apps\/hr_tools\/\.claude`/);
  for (const told of [benchReminder(bench, "hr_tools")!, benchRule(bench, "hr_tools")!]) assert.doesNotMatch(told, /sales_app/, "the project app counts in the bench folder only");
  for (const none of [null, "", " "]) assert.match(benchReminder(bench, none)!, /apps\/sales_app\/\.claude/, "in the bench folder itself");
  assert.match(benchReminder(bench)!, /apps\/<app>\/\.claude/, "nobody knows where the session is, so no app is named");
  assert.match(benchReminder(bench, "hr_tools")!, /`apps\/hr_tools\/\.claude` of the bench/, "in the folder of the app itself the path alone is a folder inside it");

  // Claude never writes in one, and a name that is no app gets no path.
  for (const app of ["frappe", "erpnext", "../other"]) for (const told of [benchReminder(bench, app)!, benchRule(bench, app)!]) {
    assert.match(told, /apps\/<app>\/\.claude/);
    assert.doesNotMatch(told, /You are working on|sales_app|apps\/frappe|\.\.\/other/);
  }
});

test("adding the rules to a text never repeats one it already has", () => {
  const once = withStandingRules("Done means tested.", bench);
  assert.equal(withStandingRules(once, bench), once);
  for (const rule of standingRules(bench)) assert.equal(once.split(rule).length, 2);
});

test("the bench rule reaches an existing Frappe project by every route, and a change of project app reaches it too", async () => {
  const store = await getStore();
  const p = await project("Practice bench", bench);
  await store.addSopStep({ projectId: p.id, text: "Our own step, written long before the rule." });

  const rule = benchRule(p)!;
  const brief = (await agentBriefing(p.id))!;
  const snapshot = (await contextSnapshot(p.id))!;
  const routes = {
    "session brief": brief.text,
    ".phd/SOP.md": brief.sopMarkdown,
    "synced SOP": snapshot.context.sopMarkdown,
    "synced prompt": snapshot.context.workPrompt!.after,
    "copied briefing": (await buildBriefing(p.id))!.markdown,
    "work prompt": await composePrompt(p.id, "Add a field"),
  };
  for (const [route, text] of Object.entries(routes)) assert.ok(text.includes(rule), `${route} lacks the rule`);
  assert.ok(brief.digest.includes(benchReminder(p, null)!), "every prompt carries the reminder");

  // The Prompt tab works the rules out from what this route sends about the project.
  const ask = (q: string) => template.GET(new Request(`http://localhost/api/projects/${p.id}/template${q}`), { params: Promise.resolve({ id: p.id }) });
  const sent = await (await ask("?app=sales_app")).json() as { project: { framework: string | null; frappeApp: string | null } };
  assert.equal(benchRule(sent.project), rule);
  assert.ok((await (await ask("?format=md")).text()).includes(rule));
  assert.equal(snapshot.context.sopHash, brief.sopHash);

  // A computer rewrites .phd/SOP.md when the hash changes, so choosing another app must change it.
  await store.updateProject(p.id, { frappeApp: "stock_app" });
  const after = (await agentBriefing(p.id))!;
  assert.notEqual(after.sopHash, brief.sopHash);
  assert.match(after.sopMarkdown, /apps\/stock_app\/\.claude/);
  await store.updateProject(p.id, { name: "Practice bench, renamed" });   // the file's title
  assert.notEqual((await agentBriefing(p.id))!.sopHash, after.sopHash);
});

test("a session inside an app follows the bench's steps and its own, and the shared SOP file stays the bench's", async () => {
  const store = await getStore();
  const p = await project("A practice bench, one app with a step", bench);
  await store.addSopStep({ projectId: p.id, text: "Read before you touch code" });
  await store.addSopStep({ projectId: p.id, text: "Log as you go" });
  const atBench = (await agentBriefing(p.id))!;

  // An app nobody wrote a step for used to be told that the project has no SOP.
  const plain = (await agentBriefing(p.id, { app: "stock_app" }))!;
  assert.match(plain.text, /1\. Read before you touch code\n2\. Log as you go/);
  assert.match(plain.digest, /1\. Read before you touch code/);

  await store.addSopStep({ projectId: p.id, appRef: "sales_app", text: "<p>Log as  you go</p>" });   // pasted from the bench
  await store.addSopStep({ projectId: p.id, appRef: "sales_app", text: "Check the invoice totals" });
  const inApp = (await agentBriefing(p.id, { app: "sales_app" }))!;
  const all = /1\. Read before you touch code\n2\. Log as you go\n3\. Check the invoice totals(?!\n4)/;
  assert.match(inApp.text, all);
  assert.match(inApp.digest, all);
  assert.match((await buildBriefing(p.id, "sales_app"))!.markdown, all);

  // One file at the bench root serves every app, so no session may change it to its own app's view.
  for (const b of [plain, inApp]) assert.deepEqual([b.sopHash, b.sopMarkdown], [atBench.sopHash, atBench.sopMarkdown]);

  const texts = async (q: string) => ((await (await sopRoute.GET(new Request(`http://localhost/x${q}`), { params: Promise.resolve({ id: p.id }) })).json()) as { text: string }[]).map((s) => s.text);
  assert.deepEqual(await texts("?app=sales_app&all=1"), ["Read before you touch code", "Log as you go", "Check the invoice totals"]);
  assert.equal((await texts("?app=sales_app")).length, 2, "the SOP tab edits the app's own steps only");
});

test("an app's own steps stay in the reminder when a long SOP and feedback leave little room", async () => {
  const store = await getStore();
  const p = await project("A practice bench, many steps", bench);
  await seedStandardSop(p.id);
  for (let i = 1; i <= 5; i++) await store.addSopStep({ projectId: p.id, appRef: "sales_app", text: `Own step ${i}: check the totals of each invoice before you hand it over` });
  const count = (await store.listSop(p.id)).length + 5;
  const every = (digest: string) => { for (let i = 1; i <= count; i++) assert.match(digest, new RegExp(`\\n${i}\\. `), `step ${i} is missing`); };
  every((await agentBriefing(p.id, { app: "sales_app", sessionId: "sess-many-1" }))!.digest);

  const board = await store.createBoard({ projectId: p.id, title: "Board" });
  const card = await store.createCard({ columnId: (await store.createColumn({ boardId: board.id, title: "UAT" })).id, title: "Invoice total" });
  await store.addCardFeedback({ cardId: card.id, note: `Still wrong. ${"The total is not right. ".repeat(12)}`, by: "you" });
  const told = (await agentBriefing(p.id, { app: "sales_app", sessionId: "sess-many-2" }))!.digest;
  assert.ok(told.length <= DIGEST_BUDGET);
  assert.match(told, /Still wrong/);
  every(told);

  // no room for even a few words of each: the reader is told where the others are
  const block = sopBlock(Array.from({ length: 40 }, (_, i) => ({ text: `Step about subject ${i + 1} in many words`, dirRef: null, skillRef: null })), 400);
  assert.ok(block.length <= 400);
  assert.match(block, /\nSteps \d+ to 40: phd_list_sop$/);
});

test("a SOP that cannot be read is an error, never an empty SOP written over the file", async (t) => {
  const store = await getStore();
  const p = await project("A practice bench, store down", bench);
  t.mock.method(store, "listSop", async () => { throw new Error("store unavailable"); });
  await assert.rejects(agentBriefing(p.id), /store unavailable/);
});

test("every project's SOP file says how to add the skill, and a project off Frappe hears nothing about a bench", async () => {
  const store = await getStore();
  const p = await project("Website", { framework: "nextjs", frappeApp: null });
  await store.addSopStep({ projectId: p.id, text: "Check the label" });
  const steps = await store.listSop(p.id);
  // >>> A new number here means `.phd/SOP.md` is written again, once, in every linked project on
  // every computer. That was intended on 22 Dec 2026 (SKILL_RULE). It must never happen by accident.
  assert.equal(sopHashOf(steps, p), "981bc17fc0db8b24");
  const brief = (await agentBriefing(p.id))!;
  assert.ok(brief.sopMarkdown.includes(SKILL_RULE), "the file is all a new laptop has before phd setup");
  for (const text of [brief.text, brief.digest, brief.sopMarkdown]) assert.doesNotMatch(text, /bench/i);
});

test("a session in an app hears of the memory of that app by every route (#card1658)", async () => {
  const store = await getStore();
  const p = await project("A practice bench, two apps", bench);
  await store.addSopStep({ projectId: p.id, text: "Read before you touch code" });
  const apps = ["sales_app", "hr_tools"].map((name) => ({ name, core: false }));
  await saveFacet(p.id, "frappe", { deviceId: null, deviceName: null, data: { bench: "/home/alex/frappe-bench", apps, sites: [] } });

  const params = Promise.resolve({ id: p.id }), md = (q: string) => template.GET(new Request(`http://localhost/x?format=md${q}`), { params }).then((r) => r.text());
  const routes = async (app: string | null) => {
    const brief = (await agentBriefing(p.id, { app }))!, context = (await projectContext(p.id, app))!;
    return {
      "session brief": brief.text, "every prompt": (await promptDigest(p.id, { app }))!, "digest of the brief": brief.digest,
      "project context": context.frappeApps!.memory!, "its prompt": context.workPrompt!.after,
      "copied briefing": (await buildBriefing(p.id, app))!.markdown, "work prompt": await composePrompt(p.id, "Add a field", app), "prompt as Markdown": await md(app ? `&app=${app}` : ""),
    };
  };
  for (const [route, text] of Object.entries(await routes("hr_tools"))) {
    assert.match(text, /apps\/hr_tools\/\.claude/, route);
    assert.doesNotMatch(text, /apps\/sales_app/, `${route} names the project app`);
  }
  for (const [route, text] of Object.entries(await routes(null))) assert.match(text, /apps\/sales_app\/\.claude/, `${route}, in the bench folder`);

  const copy = (await contextSnapshot(p.id))!.context.apps.find((a) => a.name === "hr_tools")!;
  assert.match(copy.prompt.after, /apps\/hr_tools\/\.claude/, "the copy on a computer");
  assert.doesNotMatch(copy.prompt.after, /apps\/sales_app/);
});

test("a long SOP and fresh feedback still fit, and what the person wrote is not pushed out", async () => {
  const store = await getStore();
  const p = await project("A practice bench, full SOP", bench);
  await seedStandardSop(p.id);
  const quiet = (await agentBriefing(p.id, { sessionId: "sess-rules-1" }))!;
  assert.ok(quiet.text.length <= TEXT_BUDGET && quiet.digest.length <= DIGEST_BUDGET);
  assert.ok(quiet.digest.includes(benchReminder(p, null)!));
  for (let i = 1; i <= 7; i++) assert.match(quiet.digest, new RegExp(`\\n${i}\\. `), `step ${i} is missing from the digest`);
  // The reminder gives way to the steps. Each letter more in it takes it away from somebody who has written steps of their own.
  const own = await project("Shop", bench);
  await seedStandardSop(own.id);
  for (const text of ["Run the tests of the app before a push", "Ask before you change a doctype that has data"]) await store.addSopStep({ projectId: own.id, text });
  assert.ok((await promptDigest(own.id, { app: "sales_app" }))!.includes(benchReminder(own, "sales_app")!), "with nine steps it still says where the memory is");

  const board = await store.createBoard({ projectId: p.id, title: "Board" });
  const lane = await store.createColumn({ boardId: board.id, title: "UAT" });
  const card = await store.createCard({ columnId: lane.id, title: "Invoice total" });
  await store.addCardFeedback({ cardId: card.id, note: "The total is still wrong for zero-rated items.", by: "you" });
  const told = (await agentBriefing(p.id, { sessionId: "sess-rules-2" }))!;
  assert.ok(told.digest.length <= DIGEST_BUDGET);
  assert.match(told.digest, /still wrong for zero-rated items/);
});

test("a session inside an app is told the app's notes first, then the bench's, within the same room", async () => {
  const store = await getStore();
  const p = await project("A practice bench with notes", bench);
  const section = async (app?: string) => (await agentBriefing(p.id, { app }))!.text.split("## Memory")[1]?.split("\n## ")[0] ?? "";
  assert.equal(await section("sales_app"), "", "nothing is recorded yet");

  await store.addMemory({ projectId: p.id, content: "Every app shares one database.", author: "ai" });
  assert.match(await section("sales_app"), /recorded\)\n- Every app shares one database\.\n*$/, "an app without notes gets the bench's, without a label");
  await store.addMemory({ projectId: p.id, appRef: "sales_app", content: "Invoices are never deleted.", author: "ai" });
  await store.addMemory({ projectId: p.id, appRef: "stock_app", content: "Bins are counted at night.", author: "ai" });

  const inApp = await section("sales_app");
  assert.match(inApp, /For sales_app only:\n- Invoices are never deleted\.\nFor the whole bench:\n- Every app shares one database\./);
  assert.doesNotMatch(inApp, /Bins are counted/, "another app's note does not hold here");
  assert.doesNotMatch(await section(), /Invoices|For the whole bench/, "a session on the bench reads the bench's notes");

  // The tool, the context and the prompt tell the same; the Memory tab edits one scope.
  const both = ["Invoices are never deleted.", "Every app shares one database."];
  const ask = async (q: string) => (await (await memoryRoute.GET(new Request(`http://localhost/x${q}`), { params: Promise.resolve({ id: p.id }) })).json() as { content: string }[]).map((m) => m.content);
  assert.deepEqual(await ask("?app=sales_app&all=1"), both);
  assert.deepEqual(await ask("?app=sales_app"), both.slice(0, 1));
  assert.deepEqual(await ask(""), both.slice(1));
  assert.deepEqual((await projectContext(p.id, "sales_app"))!.memory.map((m) => m.content), both);
  assert.match(await composePrompt(p.id, "Add a field", "sales_app"), /Project memory \(2 notes\)/);

  // Many notes in both places: twelve lines, and the bench keeps four of them.
  for (let i = 0; i < 20; i++) for (const appRef of [null, "sales_app"])
    await store.addMemory({ projectId: p.id, appRef, content: `${appRef ? "App" : "Bench"} note ${i}: ${"why it is so ".repeat(40)}`, author: "ai" });
  const full = await section("sales_app");
  assert.equal(full.match(/^- App note/gm)?.length, 8);
  assert.equal(full.match(/^- Bench note/gm)?.length, 4);
  assert.ok((await agentBriefing(p.id, { app: "sales_app" }))!.text.length <= TEXT_BUDGET);
});

test("the standard prompt shows no Markdown signs on the Prompt tab", async () => {
  const p = await project("A practice project for the prompt", { framework: null, frappeApp: null });
  const html = renderMarkdown(await composePrompt(p.id, "Add a field"));
  const text = html.replace(/<code>.*?<\/code>/g, "").replace(/<[^>]+>/g, "");
  assert.doesNotMatch(text, /\*|&gt;|(^|\s)_\S/m);
  assert.match(html, /<strong>ONE card in <em>Working on it<\/em> at a time\.<\/strong>/);
  assert.match(html, /<li>(?:(?!<\/li>)[\s\S])*<blockquote><strong>Testing is passed through/, "the quote belongs to its step");
});

test("on a busy bench the app's older notes give way, its newest stays, and the bench keeps its own", async () => {
  const store = await getStore();
  const p = await project("A busy practice bench", bench);
  for (let i = 0; i < 8; i++) await store.addSopStep({ projectId: p.id, text: `Step ${i}: ${"what to do and why it is done ".repeat(20)}` });
  for (let i = 0; i < 12; i++) for (const appRef of [null, "sales_app"])
    await store.addMemory({ projectId: p.id, appRef, content: `${appRef ? "App" : "Bench"} note ${i}: ${"why it is so ".repeat(40)}`, author: "ai" });
  const lane = (await store.getBoard((await store.listBoards(p.id))[0].id))!.columns[0].id;
  let fewest = 12;
  for (let cards = 0; cards <= 15; cards++) {
    const { text } = (await agentBriefing(p.id, { app: "sales_app" }))!;
    const app = text.match(/^- App note.{200,}$/gm)?.length ?? 0, shared = text.match(/^- Bench note.{200,}$/gm)?.length ?? 0, left = Number(/^- … (\d+) more — phd_list_memory$/m.exec(text)?.[1] ?? 0);
    assert.ok(text.length <= TEXT_BUDGET);
    fewest = Math.min(fewest, app + shared);
    // Filed under the app, or this session would not see it.
    await store.createCard({ columnId: lane, appRef: "sales_app", title: `Card ${cards}: ${"what a person sees when it is done ".repeat(3)}` });
    if (fewest === 0) { assert.match(text, /cut to fit — phd_project_context has the rest/); assert.ok(cards > 12, `${cards} cards`); continue; }
    assert.ok(app >= 1 && text.includes("For sales_app only:"), `${cards} cards: the app's newest note is there`);
    assert.ok(shared === 4 || app === 1, `${cards} cards: ${app} of the app and ${shared} of the bench`);
    assert.equal(app + shared + left, 24, `${cards} cards: the brief says how many it leaves out`);
  }
  assert.ok(fewest < 5, `the room did become small: ${fewest} notes`);
});

test("a very small room never shows more notes than it holds", () => {
  const notes = (n: number) => Array.from({ length: n }, (_, i) => ({ createdAt: String(i) }) as MemoryEntry);
  for (const lines of [1, 2, 3, 5]) {
    const { own, shared } = newestNotes({ own: notes(8), shared: notes(8) }, lines);
    assert.equal(own.length + shared.length, lines);
  }
});
