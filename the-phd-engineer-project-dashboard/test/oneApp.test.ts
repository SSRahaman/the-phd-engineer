/** A project that is one Frappe app and no bench: what is written there under the app's name, and without one, is one thing (#card1666). */
import assert from "node:assert/strict";
import test from "node:test";

process.env.PHD_DB_BACKEND = "memory";
process.env.PHD_STORAGE_BACKEND = "memory";
const { agentBriefing, promptDigest } = await import("../src/lib/agentBriefing");
const { textScope } = await import("../src/lib/appScope");
const { buildBriefing } = await import("../src/lib/briefing");
const { saveFacet } = await import("../src/lib/deviceData");
const { contextSnapshot, projectContext } = await import("../src/lib/projectContext");
const { composePrompt, getTemplate, resetTemplate, saveTemplate } = await import("../src/lib/promptTemplate");
const { getStore } = await import("../src/lib/store");
const assetsRoute = await import("../src/app/api/projects/[id]/assets/route");
const memoryRoute = await import("../src/app/api/projects/[id]/memory/route");
const notesRoute = await import("../src/app/api/projects/[id]/notes/route");
const roadmapRoute = await import("../src/app/api/projects/[id]/roadmap/route");
const sopRoute = await import("../src/app/api/projects/[id]/sop/route");

const APP = "sales_app", store = await getStore();
const project = async (name: string) => {
  const p = await store.createProject({ name, slug: name.toLowerCase().replace(/\W+/g, "-") });
  return (await store.updateProject(p.id, { framework: "frappe", frappeApp: APP }))!;
};
/** A computer reports that this project is a whole bench. */
const reportBench = (id: string) => saveFacet(id, "frappe", { data: { bench: "/home/alex/frappe-bench", apps: ["frappe", APP, "hr_tools"].map((name) => ({ name, core: name === "frappe" })), sites: [] } });
/** The words of a list, as the page of the project or a tool of Claude asks for it. */
const list = async (route: { GET(req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> }, id: string, query: string) =>
  (await (await route.GET(new Request(`http://localhost/x${query}`), { params: Promise.resolve({ id }) })).json() as Record<string, string>[]).map((r) => r.text || r.content || r.title || r.name);

/** One step, one note and one saved prompt from the person (under the app, as the pages store them), and a step and a note from Claude. */
async function filled(name: string) {
  const p = await project(name), projectId = p.id;
  await store.addSopStep({ projectId, text: "Read before you touch code" });
  await store.addSopStep({ projectId, appRef: APP, text: "Check the invoice totals" });
  await store.addSopStep({ projectId, appRef: APP, text: "<p>Read before  you touch code</p>" });       // the same rule, pasted
  await store.addMemory({ projectId, content: "Prices are stored without tax.", author: "ai" });
  await store.addMemory({ projectId, appRef: APP, content: "Invoices are never deleted.", author: "you" });
  await saveTemplate(projectId, { before: "Our own words before the work." }, APP);
  return p;
}

test("what a person writes on the pages of a project that is one app reaches Claude by every route", async () => {
  const p = await filled("Sales app"), steps = /1\. Read before you touch code\n2\. Check the invoice totals(?!\n3)/;
  for (const app of [null, APP]) {
    const brief = (await agentBriefing(p.id, { app }))!, context = (await projectContext(p.id, app))!;
    for (const [route, text] of Object.entries({ "session brief": brief.text, "its digest": brief.digest, "every prompt": (await promptDigest(p.id, { app }))!, "copied briefing": (await buildBriefing(p.id, app))!.markdown }))
      assert.match(text, steps, `${route}, ${app ?? "no app named"}`);
    // Both notes, and no line that says for whom: there is no bench beside the app.
    const memory = brief.text.split("## Memory")[1];
    for (const note of ["Prices are stored without tax.", "Invoices are never deleted."]) assert.ok(memory.includes(note), note);
    assert.doesNotMatch(memory, /For .* only:|whole bench/);
    assert.deepEqual(context.sop.map((s) => s.text), ["Read before you touch code", "Check the invoice totals"]);
    assert.equal(context.memory.length, 2);
    assert.match(context.workPrompt!.before, /^Our own words before the work\./);
    const prompt = await composePrompt(p.id, "Add a field", app);
    assert.match(prompt, /Our own words before the work\./);
  }
  // The file every session in that folder reads, and the copy on a computer: the same steps, by the same mark.
  const brief = (await agentBriefing(p.id))!, { context } = (await contextSnapshot(p.id))!;
  assert.match(brief.sopMarkdown, /Check the invoice totals/);
  assert.deepEqual([context.sopMarkdown, context.sopHash], [brief.sopMarkdown, brief.sopHash]);
  assert.equal((await agentBriefing(p.id, { app: APP }))!.sopHash, brief.sopHash);
});

test("the pages of such a project, and Claude's lists, show what was written under either name", async () => {
  const p = await filled("Sales app, its pages"), id = p.id;
  for (const appRef of [null, APP]) {
    const by = appRef ? "the person" : "Claude";
    await store.createNote({ projectId: id, appRef, title: `Note of ${by}`, content: "", format: "md" });
    await store.addRoadmapItem({ projectId: id, appRef, title: `Plan of ${by}` });
    await store.upsertAsset({ projectId: id, appRef, folder: "logo", name: `${by}.png`, key: `${id}/${by}`, contentType: "image/png", size: 1 });
  }
  const page = `?app=${APP}`, both = (what: string) => [`${what} of Claude`, `${what} of the person`];
  assert.deepEqual(await list(sopRoute, id, page), ["Read before you touch code", "Check the invoice totals", "<p>Read before  you touch code</p>"], "each step can be changed and deleted there");
  assert.deepEqual((await list(memoryRoute, id, page)).sort(), ["Invoices are never deleted.", "Prices are stored without tax."]);
  assert.deepEqual((await list(notesRoute, id, page)).sort(), both("Note"));
  assert.deepEqual((await list(roadmapRoute, id, page)).sort(), both("Plan"));
  assert.deepEqual((await list(assetsRoute, id, page)).sort(), ["Claude.png", "the person.png"]);
  assert.deepEqual(await list(assetsRoute, id, `?folder=logo&app=${APP}`), ["the person.png"], "the names that an upload there would meet");

  assert.deepEqual(await list(sopRoute, id, "?all=1"), ["Read before you touch code", "Check the invoice totals"]);
  assert.equal((await list(memoryRoute, id, "?all=1")).length, 2);
  assert.equal((await list(assetsRoute, id, "?all=1&folder=logo")).length, 2);
  const { context } = (await contextSnapshot(id))!;
  assert.deepEqual([context.notes.length, context.roadmap.length, context.assets.length], [2, 2, 2]);
});

test("a bench keeps an app's texts apart from its own, and so does another app that is named", async () => {
  const p = await filled("Sales bench");
  await store.addRoadmapItem({ projectId: p.id, title: "One login for all" });
  await store.addRoadmapItem({ projectId: p.id, appRef: APP, title: "Credit notes" });
  assert.doesNotMatch((await agentBriefing(p.id, { app: "hr_tools" }))!.text, /invoice totals|never deleted/i, "nobody has reported the bench yet, and this is another app");
  await reportBench(p.id);

  const atBench = (await agentBriefing(p.id))!, inApp = (await agentBriefing(p.id, { app: APP }))!;
  assert.doesNotMatch(atBench.text + atBench.sopMarkdown, /invoice totals|never deleted/i);
  assert.match(inApp.text, /For sales_app only:\n- Invoices are never deleted\.\nFor the whole bench:\n- Prices are stored without tax\./);
  assert.deepEqual([inApp.sopHash, inApp.sopMarkdown], [atBench.sopHash, atBench.sopMarkdown]);
  assert.deepEqual(await list(memoryRoute, p.id, `?app=${APP}`), ["Invoices are never deleted."]);
  assert.deepEqual(await list(memoryRoute, p.id, ""), ["Prices are stored without tax."]);
  assert.doesNotMatch(await composePrompt(p.id, "Add a field"), /Our own words/);
  assert.match(await composePrompt(p.id, "Add a field", APP), /Our own words/);
  // An app's plans come first, then those of the bench. In the bench folder only its own.
  assert.deepEqual((await projectContext(p.id, APP))!.roadmap.map((r) => r.title), ["Credit notes", "One login for all"]);
  assert.deepEqual((await projectContext(p.id))!.roadmap.map((r) => r.title), ["One login for all"]);
});

test("a composed prompt has a description of one line as a heading, and one of several lines as text below the headings", async () => {
  const store = await getStore(), p = await project("Its description"), head = async () => (await composePrompt(p.id, "Add a field")).split("\n\n").slice(0, 2);
  await store.updateProject(p.id, { description: "Sells tea online." });
  assert.match((await head())[0], /\n# Sells tea online\.$/);
  await store.updateProject(p.id, { description: "Sells tea online.\n- a shop\n- a till" });
  const [headings, text] = await head();
  assert.doesNotMatch(headings, /Sells tea/);
  assert.equal(text, "Sells tea online.\n- a shop\n- a till");
});

test("of two saved prompts of one app the later one counts, and it is the one that is changed and reset", async () => {
  const p = await project("Sales app, its prompt"), later = () => new Promise((r) => setTimeout(r, 5));
  await saveTemplate(p.id, { before: "From the page" }, APP);
  await later();
  await saveTemplate(p.id, { after: "From Claude" });                                    // names no app: goes to the same text
  const now = await getTemplate(p.id);
  assert.deepEqual([now.beforeSaved, now.afterSaved, now.app], ["From the page", "From Claude", null]);
  await saveTemplate(p.id, { before: "Changed on the page" }, APP, { before: now.beforeSaved });
  assert.equal((await getTemplate(p.id)).beforeSaved, "Changed on the page");

  // Two texts from before the names were one: Claude had saved under the project, the person under the app.
  await reportBench(p.id);
  await later();
  await saveTemplate(p.id, { before: "Of the project" });
  await saveFacet(p.id, "frappe", { data: { apps: [] } });
  for (const app of [undefined, APP]) assert.equal((await getTemplate(p.id, app)).beforeSaved, "Of the project", "the later one");
  await resetTemplate(p.id, APP);
  for (const app of [undefined, APP]) assert.equal((await getTemplate(p.id, app)).generated, true, "no older text comes back");
});

test("whether it is a bench has to be known: a failed look is an error and never a guess", async () => {
  const p = await project("Sales app, no answer");
  await assert.rejects(textScope(p, null, Promise.reject(new Error("no answer"))), /no answer/);
  assert.deepEqual(await textScope(p, "hr_tools", Promise.reject(new Error("not asked")).catch(() => null)), { id: p.id, app: "hr_tools", joined: false });
  assert.deepEqual(await textScope({ id: p.id, framework: "nextjs", frappeApp: APP }), { id: p.id, app: null, joined: false });
});
