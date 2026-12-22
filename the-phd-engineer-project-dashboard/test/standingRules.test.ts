/** The rules every project carries: they reach Claude by every route, and only where they apply. */
import assert from "node:assert/strict";
import test from "node:test";

process.env.PHD_DB_BACKEND = "memory";
process.env.PHD_STORAGE_BACKEND = "memory";
const { DOC_RULE } = await import("../src/lib/docs/rules");
const { benchReminder, benchRule, standingRules, withStandingRules } = await import("../src/lib/standingRules");
const { agentBriefing, sopHashOf, DIGEST_BUDGET, TEXT_BUDGET } = await import("../src/lib/agentBriefing");
const { buildBriefing } = await import("../src/lib/briefing");
const { composePrompt } = await import("../src/lib/promptTemplate");
const { contextSnapshot } = await import("../src/lib/projectContext");
const { seedStandardSop } = await import("../src/lib/sopSeed");
const { getStore } = await import("../src/lib/store");
const template = await import("../src/app/api/projects/[id]/template/route");

const bench = { framework: "frappe", frappeApp: "sales_app" };
const project = async (name: string, on: { framework: string | null; frappeApp: string | null }) => {
  const store = await getStore();
  const p = await store.createProject({ name, slug: name.toLowerCase().replace(/\W+/g, "-") });
  return (await store.updateProject(p.id, on))!;
};

test("only a Frappe project gets the bench rule, also when it is built on more than Frappe", () => {
  for (const framework of [null, "nextjs", "frappe-ui"]) {
    assert.equal(benchRule({ framework, frappeApp: "sales_app" }), null);
    assert.equal(benchReminder({ framework, frappeApp: null }), null);
    assert.deepEqual(standingRules({ framework, frappeApp: null }), [DOC_RULE]);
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
  assert.ok(brief.digest.includes(benchReminder(p)!), "every prompt carries the reminder");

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
});

test("another kind of project keeps the hash it had, so no computer rewrites its SOP file", async () => {
  const store = await getStore();
  const p = await project("Website", { framework: "nextjs", frappeApp: null });
  await store.addSopStep({ projectId: p.id, text: "Check the label" });
  const steps = await store.listSop(p.id);
  // Taken from the release before the bench rule, for this one step.
  assert.equal(sopHashOf(steps, p), "723f4a99949d4516");
  const brief = (await agentBriefing(p.id))!;
  for (const text of [brief.text, brief.digest, brief.sopMarkdown]) assert.doesNotMatch(text, /bench/i);
});

test("a long SOP and fresh feedback still fit, and what the person wrote is not pushed out", async () => {
  const store = await getStore();
  const p = await project("A practice bench, full SOP", bench);
  await seedStandardSop(p.id);
  const quiet = (await agentBriefing(p.id, { sessionId: "sess-rules-1" }))!;
  assert.ok(quiet.text.length <= TEXT_BUDGET && quiet.digest.length <= DIGEST_BUDGET);
  assert.ok(quiet.digest.includes(benchReminder(p)!));
  for (let i = 1; i <= 7; i++) assert.match(quiet.digest, new RegExp(`\\n${i}\\. `), `step ${i} is missing from the digest`);

  const board = await store.createBoard({ projectId: p.id, title: "Board" });
  const lane = await store.createColumn({ boardId: board.id, title: "UAT" });
  const card = await store.createCard({ columnId: lane.id, title: "Invoice total" });
  await store.addCardFeedback({ cardId: card.id, note: "The total is still wrong for zero-rated items.", by: "you" });
  const told = (await agentBriefing(p.id, { sessionId: "sess-rules-2" }))!;
  assert.ok(told.digest.length <= DIGEST_BUDGET);
  assert.match(told.digest, /still wrong for zero-rated items/);
});
