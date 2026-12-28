import { test } from "node:test";
import assert from "node:assert/strict";
import { BACKENDS, dashboard, held, person } from "./claudeCalls";

/*
  A move names the lane Claude saw the card in, and an edit the text it began with (src/app/api/mcp/edits.ts, #card1409).

  >>> WHY: on 24 Dec 2026 a move that arrived late pulled a finished card back to Testing, and a
  description Claude had begun from an older text replaced what a person had just written. Claude was
  told that both had worked.
*/
const { PATCH: patchCard } = await import("../src/app/api/cards/[id]/route");
const { PATCH: patchSop } = await import("../src/app/api/sop/[id]/route");
const { PATCH: patchProject } = await import("../src/app/api/projects/[id]/route");
const { POST: saveCheatsheet } = await import("../src/app/api/projects/[id]/cheatsheets/route");
const { PUT: savePrompt } = await import("../src/app/api/projects/[id]/template/route");
const { PUT: saveNotes } = await import("../src/app/api/resources/[code]/route");
const { buildTools } = await import("../src/app/api/mcp/tools");
const { getDoc } = await import("../src/lib/resources");
const { getTemplate } = await import("../src/lib/promptTemplate");

type Store = Awaited<ReturnType<typeof dashboard>>["store"];
/** Somebody else is quicker by a moment: `first` runs once, just before the store does `method`. */
function before(store: Store, method: "moveCard" | "updateCard" | "updateSopStep" | "updateProject" | "updateAsset" | "setProjectPalette", first: () => Promise<unknown>) {
  const s = store as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
  const real = s[method].bind(store);
  s[method] = async (...args) => { s[method] = real; await first(); return real(...args); };
}

/** Somebody saves in the moment after the tool has looked: `then` runs once, when `method` has read `what`. */
function afterLook(of: object, method: "getCheatsheet" | "get", what: string, then: () => Promise<unknown>) {
  const s = of as Record<string, (...args: unknown[]) => Promise<unknown>>, real = s[method];
  s[method] = async (...args) => {
    const found = await real.apply(of, args);
    if (args.some((a) => String(a).includes(what))) { s[method] = real; await then(); }
    return found;
  };
}

for (const backend of BACKENDS) {
  /** A dashboard with one card in Working on it, and its lanes by title. */
  const withCard = async (more: Record<string, unknown> = {}) => {
    const d = await dashboard(backend);
    const lanes = Object.fromEntries((await d.store.listColumns(d.board)).map((c) => [c.title, c.id]));
    const card = (await d.claude("phd_add_card", { projectId: d.project.id, title: "Round the totals", lane: "Working on it", ...more })).data;
    const lane = async () => { const at = (await d.store.getCard(card.id))!.columnId; return Object.keys(lanes).find((t) => lanes[t] === at); };
    /** The history without the card's creation, oldest first: where it went, or what was said. */
    const history = async () => (await d.store.listCardMoves(card.id)).filter((m) => m.kind !== "create").reverse().map((m) => (m.kind === "move" ? `${m.fromCol} > ${m.toCol}` : m.kind) + (m.note ? `: ${m.note}` : ""));
    return { ...d, lanes, card, lane, history };
  };

  /* ── moves ──────────────────────────────────────────────────────────────────────────── */

  test(`${backend}: a move that arrives late does not pull a finished card back`, async () => {
    const { claude, card, lane, lanes } = await withCard();
    const move = { card: card.ref, from: "Working on it", lane: "Testing", note: "Built." };
    assert.equal((await claude("phd_move_card", move)).failed, false);
    await person(patchCard, card.id, { toColumnId: lanes.Done, toPosition: "end", note: "Accepted." });
    const late = await claude("phd_move_card", move);
    assert.equal(await lane(), "Done");
    assert.equal(late.failed, true);
    assert.equal(late.text, `Nothing was moved. #${card.ref} is in "Done", not in "Working on it". A person moved it from "Testing" to "Done" just now.`);
  });

  test(`${backend}: the same move twice is one move, and the second answer is no fault`, async () => {
    const { store, claude, card, lane, lanes, history } = await withCard();
    const move = { card: card.ref, from: "Working on it", lane: "Testing", note: "Built." };
    await claude("phd_move_card", move);
    await store.createCard({ columnId: lanes.Testing, title: "Another" });
    await person(patchCard, card.id, { toColumnId: lanes.Testing, toPosition: "end" }); // the person sorts the lane
    const again = await claude("phd_move_card", move);
    assert.deepEqual([again.failed, again.data.columnId, await lane()], [false, lanes.Testing, "Testing"]);
    assert.deepEqual(await history(), ["Working on it > Testing: Built."]);
    assert.deepEqual((await store.getBoard(card.boardId ?? (await store.resolveRef(card.ref) as { boardId: string }).boardId))!.cards.filter((c) => c.columnId === lanes.Testing).map((c) => c.title), ["Another", "Round the totals"], "the person's order stays");
    // Three at the same moment: one of them moves the card, the other two find it there.
    const back = { card: card.ref, from: "Testing", lane: "Working on it", note: "The rounding is wrong for refunds." };
    const answers = await Promise.all([claude("phd_move_card", back), claude("phd_move_card", back), claude("phd_move_card", back)]);
    assert.deepEqual(answers.map((a) => [a.failed, a.data?.columnId]), Array(3).fill([false, lanes["Working on it"]]));
    assert.deepEqual(await history(), ["Working on it > Testing: Built.", "Testing > Working on it: The rounding is wrong for refunds."]);
  });

  test(`${backend}: a person moved it where Claude wants it: what Claude says about it is kept, once`, async () => {
    const { claude, card, lanes, history } = await withCard();
    await person(patchCard, card.id, { toColumnId: lanes.Testing, toPosition: 0 });
    const move = { card: card.ref, from: "Working on it", lane: "Testing", note: "Built, and the tests pass." };
    for (let i = 0; i < 2; i++) assert.equal((await claude("phd_move_card", move)).failed, false);
    assert.deepEqual(await history(), ["Working on it > Testing", "feedback: Built, and the tests pass."]);
  });

  test(`${backend}: a person moves the card between Claude's look and the write`, async () => {
    const { store, claude, card, lane, lanes, history } = await withCard();
    before(store, "moveCard", () => person(patchCard, card.id, { toColumnId: lanes.Done, toPosition: "end" }));
    const late = await claude("phd_move_card", { card: card.ref, from: "Working on it", lane: "Testing", note: "Built." });
    assert.equal(late.text, `Nothing was moved. #${card.ref} is in "Done", not in "Working on it". A person moved it from "Working on it" to "Done" just now.`);
    assert.deepEqual([await lane(), await history()], ["Done", ["Working on it > Done"]]);
    // Something else about the card changed in that moment: it is still where Claude saw it, so it moves.
    before(store, "moveCard", () => person(patchCard, card.id, { title: "Round the totals once" }));
    assert.equal((await claude("phd_move_card", { card: card.ref, from: "Done", lane: "Working on it", note: "Reopened by request." })).failed, false);
    assert.equal(await lane(), "Working on it");
  });

  test(`${backend}: an older client names no lane: it moves cards as before, but takes none out of the last lane`, async () => {
    const { store, claude, card, lane, lanes, history } = await withCard();
    for (const to of ["Testing", "UAT", "Working on it", "UAT", "Done"]) assert.equal((await claude("phd_move_card", { card: card.ref, lane: to })).failed, false, to);
    const refused = await claude("phd_move_card", { card: card.ref, lane: "Testing" });
    assert.deepEqual([refused.failed, await lane()], [true, "Done"]);
    assert.equal(refused.text, `Nothing was moved. #${card.ref} is in "Done". Claude moved it from "UAT" to "Done" just now. A call takes a card out of the last lane only when it names that lane in \`from\`.`);
    assert.equal((await claude("phd_move_card", { card: card.ref, lane: "Done", note: "Shipped." })).failed, false, "it is there already");
    assert.equal((await history()).at(-1), "feedback: Shipped.");
    assert.equal((await claude("phd_move_card", { card: card.ref, lane: "Testing", from: "Done", note: "It came back." })).failed, false);
    // Without `from` as well: a person finishes it between the look and the write.
    before(store, "moveCard", () => person(patchCard, card.id, { toColumnId: lanes.Done, toPosition: "end" }));
    assert.match((await claude("phd_move_card", { card: card.ref, lane: "UAT" })).text, /^Nothing was moved\. .* is in "Done"\. A person moved it/);
    assert.equal(await lane(), "Done");
  });

  test(`${backend}: how a lane can be named, and what is said when the card was never moved`, async () => {
    const { store, claude, card, lane, lanes, history } = await withCard();
    assert.equal((await claude("phd_move_card", { card: card.ref, from: " working ON it ", lane: "testing" })).failed, false);
    assert.equal((await claude("phd_move_card", { card: card.id, from: lanes.Testing, lane: lanes.UAT })).failed, false);
    assert.equal(await lane(), "UAT");
    assert.match((await claude("phd_move_card", { card: card.ref, from: "UAT", lane: "Shipped" })).text, /^No lane "Shipped" on that board\. Lanes are: To do, Working on it, Testing, UAT, Done\.$/);
    assert.deepEqual(await history(), ["Working on it > Testing", "Testing > UAT"]);
    const fresh = await store.createCard({ columnId: lanes["To do"], title: "Fresh" });
    assert.equal((await claude("phd_move_card", { card: fresh.ref, from: "Working on it", lane: "Testing" })).text, `Nothing was moved. #${fresh.ref} is in "To do", not in "Working on it".`);
    // A place in the lane is still something Claude can ask for.
    const other = await store.createCard({ columnId: lanes["To do"], title: "Other" });
    await claude("phd_move_card", { card: other.ref, from: "To do", lane: "To do", position: 0 });
    assert.deepEqual((await store.getBoard((await store.resolveRef(fresh.ref!) as { boardId: string }).boardId))!.cards.filter((c) => c.columnId === lanes["To do"]).map((c) => c.title), ["Other", "Fresh"]);
  });

  /* ── texts ──────────────────────────────────────────────────────────────────────────── */

  test(`${backend}: a description that began with an older text does not replace a person's newer one`, async () => {
    const { store, claude, card } = await withCard({ body: "Totals are off." });
    const read = (await claude("phd_get_card", { card: card.ref })).data, body = async () => (await store.getCard(card.id))!.body;
    await person(patchCard, card.id, { body: "Totals are off by one cent, only in Safari.", bodyWas: "Totals are off." });
    const old = await claude("phd_update_card", { card: card.ref, body: "Totals are off. Cause: rounding.", bodyVersion: read.bodyVersion });
    assert.equal(await body(), "Totals are off by one cent, only in Safari.");
    assert.equal(old.failed, true);
    const version = /^Nothing was saved\. The description is another one by now\. The present text is below, bodyVersion "([0-9a-f]{12})"\. Put your change into it and send the call again with that version\.\n\nTotals are off by one cent, only in Safari\.$/.exec(old.text)?.[1];
    assert.ok(version, old.text);
    // That answer is enough to put the two together.
    const both = "Totals are off by one cent, only in Safari. Cause: rounding.";
    const saved = await claude("phd_update_card", { card: card.ref, body: both, bodyVersion: version });
    assert.deepEqual([saved.failed, saved.data.body, await body()], [false, both, both]);
    // And the answer of an edit is enough for the next one.
    assert.equal((await claude("phd_update_card", { card: card.ref, body: both + " Mended.", bodyVersion: saved.data.bodyVersion })).failed, false);
  });

  test(`${backend}: a project's texts that began with older ones do not replace a person's newer ones (#card1562)`, async () => {
    const { store, claude, project } = await dashboard(backend), id = project.id, now = async () => (await store.getProject(id))!;
    await person(patchProject, id, { description: "Sells shoes.", setupGuide: "npm ci" });
    const read = (await claude("phd_get_project", { projectId: id })).data;
    await person(patchProject, id, { description: "Sells shoes, only in Europe." });
    const old = await claude("phd_update_project", { projectId: id, description: "Sells shoes and boots.", homepage: "https://example.com", textVersion: read.textVersion });
    assert.deepEqual([old.failed, (await now()).description, (await now()).homepage], [true, "Sells shoes, only in Europe.", null], "nothing at all was saved");
    const version = /^Nothing was saved\. The project's text is another one by now\. The present text is below, textVersion "([0-9a-f]{12})"\. [^]*## description\n\nSells shoes, only in Europe\.\n\n## setupGuide\n\nnpm ci\n/.exec(old.text)?.[1];
    assert.ok(version, old.text);
    const both = { projectId: id, description: "Sells shoes and boots, only in Europe.", textVersion: version };
    const saved = await claude("phd_update_project", both);
    assert.deepEqual([saved.failed, (await now()).description], [false, both.description]);
    assert.equal((await claude("phd_update_project", both)).failed, false, "the same call again: the text is there already");
    assert.equal((await claude("phd_update_project", { projectId: id, uiPhilosophy: "Quiet.", textVersion: saved.data.textVersion })).failed, false, "the answer of an edit is enough for the next one");
    assert.match((await claude("phd_update_project", { projectId: id, setupGuide: "yarn" })).text, /^Nothing was saved\. Say in `textVersion` which text you began with\./);
    assert.equal((await claude("phd_update_project", { projectId: id, homepage: "https://example.com", brandColor: "#2f6fed" })).failed, false, "none of these texts, no version");
    const made = (await claude("phd_create_project", { name: "Second shop" })).data;
    assert.equal((await claude("phd_update_project", { projectId: made.id, description: "New.", textVersion: made.textVersion })).failed, false, "a project Claude has just made");
    // A person writes between the look and the write.
    const last = (await claude("phd_get_project", { projectId: id })).data;
    before(store, "updateProject", () => person(patchProject, id, { description: "The person was faster." }));
    assert.equal((await claude("phd_update_project", { projectId: id, description: "Claude's words.", textVersion: last.textVersion })).failed, true);
    assert.equal((await now()).description, "The person was faster.");
    // Something else about the project changed in that moment: Claude's text is saved.
    const free = (await claude("phd_get_project", { projectId: id })).data;
    before(store, "updateProject", () => person(patchProject, id, { homepage: "https://example.org" }));
    assert.equal((await claude("phd_update_project", { projectId: id, description: "Claude's words.", textVersion: free.textVersion })).failed, false);
    assert.deepEqual([(await now()).description, (await now()).homepage], ["Claude's words.", "https://example.org"]);
  });

  test(`${backend}: an edit without a version is refused, except when no text can be lost`, async () => {
    const { store, project, claude, card } = await withCard({ body: "Totals are off." });
    const none = await claude("phd_update_card", { card: card.ref, title: "Other", body: "New" });
    assert.match(none.text, /^Nothing was saved\. Say in `bodyVersion` which text you began with\. .*\n\nTotals are off\.$/);
    assert.deepEqual([(await store.getCard(card.id))!.title, (await store.getCard(card.id))!.body], ["Round the totals", "Totals are off."], "nothing at all was saved");
    assert.equal((await claude("phd_update_card", { card: card.ref, title: "Round the totals once", tags: ["billing"] })).failed, false, "no description, no version");
    // The same call again, after its answer was lost: the text is there already.
    const edit = { card: card.ref, body: "<p>Totals are off. <script>x</script>Cause: rounding.</p>", bodyVersion: card.bodyVersion };
    const [first, again] = [await claude("phd_update_card", edit), await claude("phd_update_card", edit)];
    assert.deepEqual([first.failed, again.failed, again.data.body], [false, false, "<p>Totals are off. Cause: rounding.</p>"]);
    assert.equal((await store.listCardMoves(card.id)).filter((m) => m.kind === "edit" && /description/.test(m.note!)).length, 1);
    // A description a person emptied counts as a text like any other.
    await person(patchCard, card.id, { body: "" });
    assert.match((await claude("phd_update_card", { ...edit, body: "Totals are off. Cause: rounding. Mended.", bodyVersion: again.data.bodyVersion })).text, /another one by now\. .*\n\n\(empty\)$/);
    // Without a version Claude does not say that it knows a text, and an empty place has none to lose. The same in a project (#card1797).
    assert.equal((await claude("phd_update_card", { card: card.ref, body: "Totals are right." })).failed, false);
    assert.equal((await claude("phd_update_project", { projectId: project.id, setupGuide: "Open the till." })).failed, false);
    assert.match((await claude("phd_update_project", { projectId: project.id, setupGuide: "Close it.", description: "Counts." })).text, /^Nothing was saved\. Say in `textVersion` which text you began with\. [^]*Open the till\./, "one of the two is not empty");
  });

  test(`${backend}: a person saves between Claude's look and the write`, async () => {
    const { store, claude, card, lanes } = await withCard({ body: "Totals are off." });
    before(store, "updateCard", () => person(patchCard, card.id, { body: "A person's words." }));
    const lost = await claude("phd_update_card", { card: card.ref, body: "Claude's words.", bodyVersion: card.bodyVersion });
    assert.match(lost.text, /^Nothing was saved\. .*\n\nA person's words\.$/);
    assert.equal((await store.getCard(card.id))!.body, "A person's words.");
    // A move in that moment changes no text, so the edit is saved.
    const read = (await claude("phd_get_card", { card: card.ref })).data;
    before(store, "updateCard", () => person(patchCard, card.id, { toColumnId: lanes.UAT, toPosition: 0 }));
    assert.equal((await claude("phd_update_card", { card: card.ref, body: "Both.", bodyVersion: read.bodyVersion })).failed, false);
    assert.deepEqual([(await store.getCard(card.id))!.body, (await store.getCard(card.id))!.columnId], ["Both.", lanes.UAT]);
  });

  test(`${backend}: an SOP step that began with an older text does not replace a person's newer one`, async () => {
    const { store, project, claude } = await dashboard(backend);
    const made = (await claude("phd_add_sop", { projectId: project.id, text: "Run the tests." })).data;
    const read = (await claude("phd_list_sop", { projectId: project.id })).data.at(-1), text = async () => (await store.getSopStep(read.id))!.text;
    assert.deepEqual([read.id, read.textVersion], [made.id, made.textVersion]);
    await person(patchSop, read.id, { text: "Run the tests, also on a phone." });
    const edit = { stepId: read.id, text: "Run the tests twice.", textVersion: read.textVersion };
    const old = await claude("phd_update_sop", edit);
    assert.equal(await text(), "Run the tests, also on a phone.");
    assert.equal(old.failed, true);
    const version = /^Nothing was saved\. The step is another one by now\. The present text is below, textVersion "([0-9a-f]{12})"\. .*\n\nRun the tests, also on a phone\.$/.exec(old.text)?.[1];
    assert.ok(version, old.text);
    assert.match((await claude("phd_update_sop", { stepId: read.id, text: "Short." })).text, /^Nothing was saved\. Say in `textVersion` which text you began with\./);
    const saved = await claude("phd_update_sop", { stepId: read.id, text: "Run the tests twice, also on a phone.", textVersion: version });
    assert.deepEqual([saved.failed, saved.data.text, await text()], [false, "Run the tests twice, also on a phone.", "Run the tests twice, also on a phone."]);
    assert.equal((await claude("phd_update_sop", { stepId: read.id, dirRef: "src/lib" })).failed, false, "the text stays, so no version");
    // A person saves between the look and the write.
    before(store, "updateSopStep", () => person(patchSop, read.id, { text: "A person's rule." }));
    assert.match((await claude("phd_update_sop", { stepId: read.id, text: "Claude's rule.", textVersion: saved.data.textVersion })).text, /\n\nA person's rule\.$/);
    assert.equal(await text(), "A person's rule.");
    assert.equal((await claude("phd_update_sop", { stepId: "gone", text: "x", textVersion: "y" })).text, "SOP step not found");
  });

  test(`${backend}: a cheatsheet, a work prompt and the notes on a product that a person has just written are not replaced (#card1797)`, async () => {
    const { store, project, claude } = await dashboard(backend), projectId = project.id, code = backend === "memory" ? "gcp:cloud_run" : "gcp:cloud_sql";
    const above = (text: string) => /^textVersion "([0-9a-f]{12})" /.exec(text)?.[1];
    /** What Claude calls, where it reads the version, how a person saves the same text, what is stored, and where the tool looks. */
    const SETS = [
      { tool: "phd_set_cheatsheet", what: "The cheatsheet", args: (content: string) => ({ projectId, library: "react", content }),
        read: async () => (await claude("phd_list_cheatsheets", { projectId })).data[0]?.textVersion as string | undefined,
        person: (content: string, was?: string) => person(saveCheatsheet, projectId, { library: "react", content, was }, 201),
        now: async () => (await store.getCheatsheet(projectId, "react"))?.content, looks: [store, "getCheatsheet", "react"] },
      { tool: "phd_set_work_prompt", what: "The work prompt", args: (after: string) => ({ projectId, after }),
        read: async () => above((await claude("phd_work_prompt", { projectId, requirement: "Count the till" })).text),
        person: (after: string, afterWas?: string) => person(savePrompt, projectId, { after, afterWas }),
        now: async () => (await getTemplate(projectId)).afterSaved, looks: [null, "get", "prompt-templates/"] },
      { tool: "phd_set_resource_doc", what: "The text of the notes", args: (markdown: string) => ({ code, markdown }),
        read: async () => above((await claude("phd_resource_doc", { code })).text),
        person: (markdown: string, was?: string) => person(saveNotes, code, { markdown, was }),
        now: () => getDoc(code), looks: [null, "get", "gcp-docs/"] },
    ] as const;
    for (const { tool, what, args, read, person: save, now, looks } of SETS) {
      const call = (text: string, textVersion?: string) => claude(tool, { ...args(text), textVersion });
      assert.equal(await read(), undefined, `${tool}: nobody has written anything, so there is nothing to name`);
      const first = await call("Count the till.");
      assert.equal(first.failed, false, `${tool}: an empty place asks for nothing: ${first.text}`);
      assert.match(first.data.textVersion, /^[0-9a-f]{12}$/, tool);
      assert.equal(await read(), first.data.textVersion, `${tool}: the tool that reads and the one that writes name the same version`);

      await save("Count the till twice.", "Count the till.");
      const old = await call("Count the till at night.", first.data.textVersion);
      assert.deepEqual([old.failed, await now()], [true, "Count the till twice."], tool);
      const said = new RegExp(`^Nothing was saved\\. ${what} is another one by now\\. The present text is below, textVersion "([0-9a-f]{12})"\\. Put your change into it and send the call again with that version\\.\n\n[^]*Count the till twice\\.$`).exec(old.text);
      assert.ok(said, old.text);
      assert.equal(await read(), said[1], tool);

      // A session that holds the older list of tools does not know the field. The answer names it, and is enough to go on.
      const none = await call("Count the till at night.");
      assert.deepEqual([none.failed, await now()], [true, "Count the till twice."], tool);
      assert.match(none.text, /^Nothing was saved\. Say in `textVersion` which text you began with\. The present text is below, /);
      assert.equal(/textVersion "([0-9a-f]{12})"/.exec(none.text)?.[1], said[1]);
      const both = await call("Count the till twice, also at night.", said[1]);
      assert.deepEqual([both.failed, await now()], [false, "Count the till twice, also at night."], both.text);

      // The same call once more, and without a version: the words are there already. The answer of an edit is enough for the next one.
      for (const version of [said[1], undefined]) assert.equal((await call("Count the till twice, also at night.", version)).failed, false, `${tool}: ${version}`);
      assert.equal((await call("Count the till.", both.data.textVersion)).failed, false, tool);

      // A person saves between the look and the write.
      const last = await read();
      afterLook(looks[0] ?? await (held.__phdStores as { objects: Promise<object> }).objects, looks[1], looks[2], () => save("The person was faster.", "Count the till."));
      assert.match((await call("Claude's words.", last)).text, new RegExp(`^Nothing was saved\\. ${what} is another one by now\\. [^]*The person was faster\\.$`), tool);
      assert.equal(await now(), "The person was faster.", tool);
    }
  });

  test(`${backend}: a tag or a colour that somebody has added does not go with Claude's list (#card1801)`, async () => {
    const { store, project, claude } = await dashboard(backend), projectId = project.id;
    const logo = await store.upsertAsset({ projectId, folder: "assets", name: "logo.png", key: "k", contentType: "image/png", size: 1 });
    const colour = (name: string) => ({ name, color: { Ink: "#111111", Sea: "#2F6FED", Sand: "#e0c090" }[name]! });
    const lists: [string, string, "updateAsset" | "setProjectPalette", (all: string[]) => Record<string, unknown>, (all: string[]) => Promise<unknown>, () => Promise<string[]>, string[], string][] = [
      ["phd_tag_asset", "tagsVersion", "updateAsset", (tags) => ({ assetId: logo.id, tags }), (tags) => store.updateAsset(logo.id, { tags }), async () => (await store.getAsset(logo.id))!.tags, ["logo", "print", "dark"], "logo\nprint"],
      ["phd_set_palette", "paletteVersion", "setProjectPalette", (all) => ({ projectId, palette: all.map(colour) }), (all) => store.setProjectPalette(projectId, all.map(colour)), async () => (await store.getProjectInfo(projectId))!.palette!.map((c) => c.name), ["Ink", "Sea", "Sand"], "#111111 Ink\n#2f6fed Sea"],
    ];
    for (const [tool, field, set, args, person, now, [one, two, three], shown] of lists) {
      assert.equal((await claude(tool, args([one]))).failed, false, `${tool}: nothing was there`);
      await person([one, two]);
      const late = await claude(tool, args([one, three]));
      assert.ok(late.failed && late.text.startsWith(`Nothing was saved. Say in \`${field}\` which text you began with.`) && late.text.endsWith(`\n\n${shown}`), late.text);
      assert.deepEqual(await now(), [one, two]);
      assert.equal((await claude(tool, args([one, two, three]))).failed, false, `${tool}: a longer list takes nothing away`);
      const version = new RegExp(`${field} "([0-9a-f]{12})"`).exec((await claude(tool, args([one]))).text)![1];
      assert.equal((await claude(tool, { ...args([one]), [field]: version })).failed, false, `${tool}: and with the version it does what it says`);
      assert.deepEqual(await now(), [one]);
      assert.equal((await claude(tool, { ...args([one]), [field]: version })).failed, false, `${tool}: the same call twice is no fault`);
      // A person saves between Claude's look and the write.
      before(store, set, () => person([one, two]));
      const beaten = await claude(tool, { ...args([three]), [field]: new RegExp(`${field} "([0-9a-f]{12})"`).exec((await claude(tool, args([three]))).text)![1] });
      assert.ok(beaten.failed && beaten.text.startsWith("Nothing was saved."), beaten.text);
      assert.deepEqual(await now(), [one, two]);
    }
  });

  test(`${backend}: the line with the version says that it is no part of the notes below it, which come as they are stored (#card1797)`, async () => {
    const { claude } = await dashboard(backend), code = "gcp:pubsub", markdown = "    count(till)\n\n## When to use it\n\nAt night.\n";
    const { data } = await claude("phd_set_resource_doc", { code, markdown });
    assert.equal((await claude("phd_resource_doc", { code })).text, `textVersion "${data.textVersion}" names these notes, and phd_set_resource_doc asks for it. This line is not part of them.\n\n${markdown}`);
  });

  test(`${backend}: a cheatsheet keeps the version of its library when Claude names none (#card1797)`, async () => {
    const { store, project, claude } = await dashboard(backend), sheet = { projectId: project.id, library: "react" }, version = async () => (await store.getCheatsheet(project.id, "react"))!.version;
    const made = (await claude("phd_set_cheatsheet", { ...sheet, content: "Hooks.", version: "19" })).data;
    const next = (await claude("phd_set_cheatsheet", { ...sheet, content: "Hooks and refs.", textVersion: made.textVersion })).data;
    assert.deepEqual([next.version, await version()], ["19", "19"]);
    await claude("phd_set_cheatsheet", { ...sheet, content: "Hooks and refs.", version: "20" });
    assert.equal(await version(), "20", "the same words for another version of the library");
  });

  test(`${backend}: each part of the work prompt that somebody has rewritten is kept, and a part that is still the standard text asks for nothing (#card1797)`, async () => {
    const { project, claude } = await dashboard(backend), projectId = project.id, saved = async () => { const t = await getTemplate(projectId); return [t.beforeSaved, t.afterSaved]; };
    await person(savePrompt, projectId, { before: "Ada: read the rules first." });
    assert.equal((await claude("phd_set_work_prompt", { projectId, after: "Test it." })).failed, false, "nobody has rewritten that part");
    // An empty text takes a part back to the standard one, so it takes somebody's words away like any other.
    const none = await claude("phd_set_work_prompt", { projectId, before: "", after: "Test it twice." });
    assert.deepEqual([none.failed, await saved()], [true, ["Ada: read the rules first.", "Test it."]], none.text);
    assert.match(none.text, /\n\n## before\n\nAda: read the rules first\.\n\n## after\n\nTest it\.$/);
    const textVersion = /textVersion "([0-9a-f]{12})"/.exec(none.text)![1];
    assert.equal((await claude("phd_set_work_prompt", { projectId, before: "", after: "Test it twice.", textVersion })).failed, false);
    assert.deepEqual(await saved(), ["", "Test it twice."]);
    assert.match((await claude("phd_set_work_prompt", { projectId, after: "Test." })).text, /\n\n## before\n\n\(the standard text, as phd_work_prompt shows it\)\n\n## after\n\nTest it twice\.$/);
  });

  test(`${backend}: every answer that shows a card says which description that is`, async () => {
    const { claude, card, lanes } = await withCard({ body: "Totals are off." });
    const { bodyVersion } = card;
    assert.match(bodyVersion, /^[0-9a-f]{12}$/);
    assert.equal((await claude("phd_get_card", { card: card.ref })).data.bodyVersion, bodyVersion);
    assert.equal((await claude("phd_update_card", { card: card.ref, title: "Other title" })).data.bodyVersion, bodyVersion);
    assert.equal((await claude("phd_move_card", { card: card.ref, from: lanes["Working on it"], lane: "Testing" })).data.bodyVersion, bodyVersion);
    assert.equal((await claude("phd_resolve_ref", { ref: card.ref })).data.entity.bodyVersion, bodyVersion);
    assert.notEqual((await claude("phd_update_card", { card: card.ref, body: "Totals.", bodyVersion })).data.bodyVersion, bodyVersion);
  });
}

test("firestore: the check and the write are one step, also when many calls overlap", async () => {
  const { db, store, claude, board } = await dashboard("firestore");
  const [todo, working, testing] = await store.listColumns(board);
  const card = await store.createCard({ columnId: todo.id, title: "Everybody wants it" });
  let seed = 7;
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  // Every question and every write takes its own time.
  db!.pause = async () => { for (let n = Math.floor(random() * 6); n > 0; n--) await new Promise((r) => setImmediate(r)); };
  const lanes = [todo, working, testing], told: boolean[] = [];
  await Promise.all(Array.from({ length: 6 }, async (_, who) => {
    for (let i = 0; i < 12; i++) {
      const at = (await store.getCard(card.id))!.columnId, to = lanes[Math.floor(random() * 3)];
      if (to.id === at) continue;
      const a = await claude("phd_move_card", { card: card.ref, from: at, lane: to.id, note: `${who}/${i}` });
      told.push(!a.failed);
      if (a.failed) assert.match(a.text, /^Nothing was moved\./);
    }
  }));
  db!.pause = async () => {};
  const moves = (await store.listCardMoves(card.id)).reverse();
  const steps = moves.filter((m) => m.kind === "move");
  assert.ok(told.includes(false) && steps.length > 5, "some were too late, some moved it");
  // Each move began where the one before it ended. A move over another one would break the chain.
  steps.forEach((m, i) => assert.equal(m.fromCol, i ? steps[i - 1].toCol : "To do", `move ${i}`));
  assert.equal((await store.getCard(card.id))!.columnId, lanes.find((l) => l.title === steps.at(-1)!.toCol)!.id);
  // Everyone who was told that it worked finds the note in the history, and the others do not.
  assert.equal(moves.filter((m) => m.note).length, told.filter(Boolean).length);
});

test("the tools ask for it: `from` is required, each version is named with the text it belongs to", () => {
  const tool = (name: string) => buildTools({ origin: "http://dashboard", headers: {} }).find((t) => t.name === name)!;
  const schemaOf = (name: string) => tool(name).inputSchema as { required?: string[]; properties: Record<string, { description: string }> };
  assert.deepEqual(schemaOf("phd_move_card").required, ["card", "lane", "from"]);
  assert.match(tool("phd_move_card").description, /Name the lane you saw it in as `from`/);
  assert.match(schemaOf("phd_update_card").properties.bodyVersion.description, /^needed with `body`/);
  assert.match(schemaOf("phd_update_sop").properties.textVersion.description, /^needed with `text`/);
  assert.match(schemaOf("phd_update_project").properties.textVersion.description, /^needed with `description`, `setupGuide`, `aiPhilosophy` or `uiPhilosophy`/);
});
