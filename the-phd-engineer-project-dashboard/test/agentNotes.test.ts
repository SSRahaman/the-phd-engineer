import { after, test } from "node:test";
import assert from "node:assert/strict";

/*
  What a person writes on a card reaches Claude, whatever goes wrong on the way.

  >>> WHY a file of its own: a note that is never delivered looks like nothing at all. Nobody sees an
  error, and the person believes Claude read it. Each test here is a way one was lost.
*/
process.env.PHD_DB_BACKEND = "memory";
process.env.PHD_MODE = "local";
delete process.env.PHD_AUTH;
const { getStore, resetStores } = await import("../src/lib/store");
const { RowStore } = await import("../src/lib/store/rowStore");
const { MemoryRows } = await import("../src/lib/store/memoryRows");
const { promptDigest } = await import("../src/lib/agentBriefing");
const promptRoute = await import("../src/app/api/agent/prompt/route");
const briefRoute = await import("../src/app/api/agent/briefing/route");
const cardRoute = await import("../src/app/api/cards/[id]/route");
const feedbackRoute = await import("../src/app/api/cards/[id]/feedback/route");
after(() => resetStores());

const headers = { "content-type": "application/json", "sec-fetch-site": "same-origin" };
const request = (method: string, path: string, body?: unknown) =>
  new Request("http://localhost" + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
const at = (id: string) => ({ params: Promise.resolve({ id }) });

/** A project with its lanes, a way to add cards and notes, and one session's hook at each prompt. */
async function setup(slug: string, session = "notes-session-" + slug) {
  const store = await getStore(), p = await store.createProject({ name: slug, slug });
  const lanes = Object.fromEntries((await store.listColumns((await store.listBoards(p.id))[0].id)).map((c) => [c.title, c.id]));
  const add = (title: string, lane = "To do") => store.createCard({ columnId: lanes[lane], title });
  const note = (cardId: string, text: string) => store.addCardFeedback({ cardId, note: text, by: "you" });
  const post = () => promptRoute.POST(request("POST", "/api/agent/prompt", { projectId: p.id, sessionId: session, prompt: "go" }));
  const digest = async (): Promise<string> => { const res = await post(); assert.ok(res.ok, String(res.status)); return (await res.json()).digest; };
  const prompt = async () => told(await digest());
  const start = async (): Promise<string> => (await (await briefRoute.GET(request("GET", `/api/agent/briefing?project=${p.id}&session=${session}&event=start`))).json()).text;
  return { store, project: p, lanes, add, note, post, digest, prompt, start };
}
/** The lines that name what the person wrote: under the heading for new notes, or the one for notes that were shown before. */
const under = (heading: RegExp, text: string): string[] => {
  const lines = text.split("\n"), from = lines.findIndex((l) => heading.test(l)) + 1, to = lines.findIndex((l, i) => i >= from && !l.startsWith("- "));
  return from ? lines.slice(from, to < 0 ? undefined : to) : [];
};
const told = (text: string) => under(/New from the person/, text);
const repeated = (text: string) => under(/^Shown once before/, text);

/** One method of a class fails, or does something first, for as long as `during` runs. */
async function replaced<T extends object, K extends keyof T>(of: T, method: K, by: (real: T[K]) => T[K], during: () => Promise<unknown>) {
  const real = of[method];
  of[method] = by(real);
  try { await during(); } finally { of[method] = real; }
}
const down = async (): Promise<never> => { throw new Error("the database is down"); };

test("a note is new once, comes once more as a repeat, and then no more", async () => {
  const { add, note, digest } = await setup("once");
  const c = await add("Login"), line = '- on "Login": The total is wrong';
  await note(c.id, "The total is wrong");
  const seen = [await digest(), await digest(), await digest()];
  assert.deepEqual(seen.map(told), [[line], [], []]);
  assert.deepEqual(seen.map(repeated), [[], [line], []]);
});

test("a note comes again when the answer that held it got lost", async () => {
  // Nobody hears of a lost answer: neither the server nor the person. So the server cannot count on the first one.
  for (const lost of ["post", "start"] as const) {
    const s = await setup("lost-" + lost);
    await s.note((await s.add("Login")).id, "Stop, this is wrong");
    await s[lost]();
    assert.match(repeated(await s.digest()).join(), /Stop, this is wrong/, lost);
  }
});

test("a note that comes while another one is repeated is shown first", async () => {
  const { add, note, digest } = await setup("first");
  const c = await add("Login");
  for (const text of ["One", "Two", "Three"]) await note(c.id, text);
  assert.deepEqual(told(await digest()), ['- on "Login": One', '- on "Login": Two', "- … 1 more, with your next prompt"]);
  await note(c.id, "Four");
  assert.deepEqual(told(await digest()), ['- on "Login": Three', '- on "Login": Four']);
  assert.deepEqual(repeated(await digest()), ['- on "Login": One', '- on "Login": Two']);
  assert.deepEqual(repeated(await digest()), ['- on "Login": Three', '- on "Login": Four']);
  assert.doesNotMatch(await digest(), /on "Login"/);
});

test("every note a prompt shows can be read: long ones are shortened, none is cut off at the end", async () => {
  const { add, note, digest } = await setup("long");
  for (const n of [1, 2, 3]) await note((await add(`Card ${n}, which has a title of more than sixty characters as well`)).id, `Note ${n}: ` + "the total is wrong when a customer has two addresses. ".repeat(6));
  for (const at of [1, 2, 3]) {
    const text = await digest(), lines = [...told(text), ...repeated(text)].filter((l) => l.startsWith("- on"));
    assert.equal(lines.length, 2, `prompt ${at}`);
    for (const l of lines) assert.match(l, /^- on "Card \d.*…": Note \d: the total is wrong.*…$/);
    assert.ok(text.length <= 900, String(text.length));
    if (at === 1) assert.match(text, /- … 1 more, with your next prompt$/);
  }
});

test("a note is told at the next prompt when the first look for it failed", async () => {
  const { add, note, prompt } = await setup("look");
  await note((await add("Login")).id, "The total is wrong");
  await replaced(RowStore.prototype, "listHumanFeedback", () => down, prompt);
  assert.match((await prompt()).join(), /The total is wrong/);
});

test("a note that arrives while the notes are read is told at the next prompt", async () => {
  const { store, add, prompt } = await setup("late");
  const c = await add("Login");
  await replaced(RowStore.prototype, "listHumanFeedback", (real) => async function (this: InstanceType<typeof RowStore>, ...a) {
    const got = await real.apply(this, a);
    await store.addCardFeedback({ cardId: c.id, note: "One more thing", by: "you" });
    return got;
  }, prompt);
  assert.match((await prompt()).join(), /One more thing/);
});

test("a prompt that failed for another reason has not told the note", async () => {
  const { add, note, post, prompt, start } = await setup("sop");
  await note((await add("Login")).id, "Please fix");
  await replaced(RowStore.prototype, "listSop", () => down, async () => { await assert.rejects(post(), /database is down/); });
  assert.match((await prompt()).join(), /Please fix/);
  await note((await add("Logout")).id, "This one too");
  await replaced(RowStore.prototype, "listSop", () => down, async () => { await assert.rejects(start(), /database is down/); });
  assert.match((await prompt()).join(), /This one too/);
});

test("a session that works in two projects is told the notes of both", async () => {
  const a = await setup("alpha", "one-session"), b = await setup("beta", "one-session");
  await b.note((await b.add("Beta card")).id, "Beta needs work");
  assert.deepEqual(await a.prompt(), []);
  assert.match((await b.prompt()).join(), /Beta needs work/);
});

test("more notes than one prompt shows come with the next ones, the oldest first", async () => {
  const { add, note, digest } = await setup("many");
  for (const n of [1, 2, 3, 4, 5]) await note((await add("Card " + n)).id, "Note " + n);
  const texts: string[] = [];
  for (let i = 0; i < 6; i++) texts.push(await digest());
  const numbers = (lines: string[]) => lines.flatMap((l) => l.match(/: Note (\d)/)?.[1] ?? []).join("");
  assert.deepEqual(texts.map((t) => numbers(told(t))), ["12", "34", "5", "", "", ""]);
  assert.deepEqual(texts.map((t) => numbers(repeated(t))), ["", "", "1", "23", "45", ""]);
  assert.match(told(texts[0]).at(-1)!, /3 more/, "Claude knows that there are more");
  assert.doesNotMatch(texts[2], /more, with/);
});

/** What Accept in a card's panel sends, and Request rework. */
const accept = (cardId: string, lane: string, note = "<p>Accepted.</p>") => cardRoute.PATCH(request("PATCH", "/api/cards/x", { toColumnId: lane, toPosition: "end", note }), at(cardId));
const sendBack = (cardId: string, lane: string, note: string) => feedbackRoute.POST(request("POST", "/api/cards/x/feedback", { note, rework: true, toColumnId: lane }), at(cardId));

test("every note is told, also the one under many newer ones", async () => {
  const { add, note, prompt, start } = await setup("deep");
  const c = await add("Login"), seen: string[] = [];
  for (let n = 1; n <= 27; n++) await note(c.id, `Note ${n}.`);
  assert.match((await start()).match(/- … .*/)![0], /22 more, with your next prompt/);
  for (let i = 0; i < 11; i++) seen.push(...await prompt());
  assert.deepEqual(seen.flatMap((l) => l.match(/: Note (\d+)\./)?.[1] ?? []).map(Number), Array.from({ length: 22 }, (_, i) => i + 6));
});

test("a card sent back is told at once, however many others were accepted around it", async () => {
  const { lanes, add, prompt, digest, start } = await setup("review");
  const accepted = async (from: number, to: number) => { for (let n = from; n <= to; n++) assert.equal((await accept((await add("Card " + n, "UAT")).id, lanes.Done)).status, 200); };
  await accepted(1, 30);
  assert.equal((await sendBack((await add("Totals", "UAT")).id, lanes["Working on it"], "The total is wrong")).status, 201);
  await accepted(31, 60);
  assert.equal((await accept((await add("Names", "UAT")).id, lanes.Done, "Good, but shorter next time")).status, 200);
  assert.deepEqual(await prompt(), ['- on "Card 1" and 29 more: Accepted.', '- on "Totals": The total is wrong', "- … 2 more, with your next prompt"]);
  assert.deepEqual(await prompt(), ['- on "Card 31" and 29 more: Accepted.', '- on "Names": Good, but shorter next time']);
  assert.deepEqual([repeated(await digest()).length, repeated(await digest()).length, repeated(await digest()).length], [2, 2, 0]);
  assert.match(await start(), /## Recent feedback from the person\n- on "Names": Good, but shorter next time\n- on "Card 60" and 29 more: Accepted\.\n- on "Totals"/);
});

test("a caller that only reads gets the newest notes each time, and is promised no others", async () => {
  const { add, note, project } = await setup("reader");
  const c = await add("Login");
  for (const n of [1, 2, 3, 4, 5, 6, 7]) await note(c.id, "Note " + n);
  for (const sessionId of ["a-session-of-a-reader", null]) for (let i = 0; i < 2; i++) {
    const digest = await promptDigest(project.id, { sessionId, seenBy: null });
    assert.deepEqual(told(digest!), ['- on "Login": Note 6', '- on "Login": Note 7'], String(sessionId));
  }
});

test("sending back a card that is gone, or to a lane that is gone, says so and stores nothing", async () => {
  const { store, lanes, add } = await setup("gone");
  const deleted = await add("Deleted", "UAT"), c = await add("Here", "UAT");
  await store.deleteCard(deleted.id);
  for (const [id, lane, says] of [[deleted.id, lanes["Working on it"], /card not found/], [c.id, "no-such-lane", /That lane no longer exists/]] as const) {
    const res = await sendBack(id, lane, "Please change this");
    assert.equal(res.status, 404);
    assert.match((await res.json()).error, says);
  }
  const feedback = await feedbackRoute.POST(request("POST", "/api/cards/x/feedback", { note: "Just a word" }), at(deleted.id));
  assert.equal(feedback.status, 404, "a word on a deleted card is not saved either, so the panel keeps it");
  assert.deepEqual((await store.listCardMoves(c.id)).map((m) => m.kind), ["create"]);
});

test("a prompt while a note is being stored does not make the note count as told", async () => {
  const { add, note, prompt } = await setup("during");
  const c = await add("Login");
  await prompt();
  let between = false;
  await replaced(MemoryRows.prototype, "write", (real) => async function (this: InstanceType<typeof MemoryRows>, ops) {
    if (!between && JSON.stringify(ops).includes("Written slowly")) { between = true; await prompt(); }
    return real.call(this, ops);
  }, () => note(c.id, "Written slowly"));
  assert.ok(between);
  assert.match((await prompt()).join(), /Written slowly/);
});

test("sending a card back tells the reason once and leaves room for another note", async () => {
  const { store, lanes, add, note, prompt } = await setup("rework");
  const first = await add("First"), second = await add("Second", "UAT");
  await note(first.id, "Look here");
  assert.equal((await sendBack(second.id, lanes["Working on it"], "Send this one back")).status, 201);
  assert.deepEqual((await store.listCardMoves(second.id)).filter((m) => m.note).map((m) => [m.kind, m.note]), [["move", "Send this one back"]]);
  assert.deepEqual(await prompt(), ['- on "First": Look here', '- on "Second": Send this one back']);
});

test("a comment on accepting a card is kept when the card is already in that lane", async () => {
  const { store, lanes, add, prompt } = await setup("accept");
  const c = await add("Login", "Done");
  assert.equal((await accept(c.id, lanes.Done, "Good, but rename the button")).status, 200);
  assert.deepEqual((await store.listCardMoves(c.id)).map((m) => m.kind), ["feedback", "create"], "nothing moved, so it is not a move");
  assert.match((await prompt()).join(), /rename the button/);
});

test("a note that could not be counted is still told, or was never stored", async () => {
  const { store, add, note, prompt } = await setup("count");
  const c = await add("Login");
  await prompt();
  const fails = (turn: number) => (real: typeof MemoryRows.prototype.bump) => {
    let n = 0;
    return async function (this: InstanceType<typeof MemoryRows>, name: string) { return ++n === turn ? down() : real.call(this, name); };
  };
  await replaced(MemoryRows.prototype, "bump", fails(1), () => assert.rejects(note(c.id, "First try")));
  assert.equal((await store.listCardMoves(c.id)).some((m) => m.note === "First try"), false, "the person is told that it failed, and it did");
  await replaced(MemoryRows.prototype, "bump", fails(2), () => note(c.id, "Second try"));
  assert.match((await prompt()).join(), /Second try/);
});

test("a note that nobody counted is told after a while", async (t) => {
  const { store, add, prompt } = await setup("uncounted");
  const c = await add("Login");
  await prompt();
  // An older release of the dashboard, or a restored database, writes the note and does not count it.
  await replaced(MemoryRows.prototype, "bump", () => async () => 1, () => store.addCardFeedback({ cardId: c.id, note: "From the old release", by: "you" }));
  assert.deepEqual(await prompt(), []);
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 20 * 60_000 });
  assert.match((await prompt()).join(), /From the old release/);
});
