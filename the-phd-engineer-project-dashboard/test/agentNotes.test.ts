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
const promptRoute = await import("../src/app/api/agent/prompt/route");
const briefRoute = await import("../src/app/api/agent/briefing/route");
const cardRoute = await import("../src/app/api/cards/[id]/route");
const feedbackRoute = await import("../src/app/api/cards/[id]/feedback/route");
after(() => resetStores());

const headers = { "content-type": "application/json", "sec-fetch-site": "same-origin" };
const request = (method: string, path: string, body?: unknown, signal?: AbortSignal) =>
  new Request("http://localhost" + path, { method, headers, body: body ? JSON.stringify(body) : undefined, signal });
const at = (id: string) => ({ params: Promise.resolve({ id }) });

/** A project with its lanes, a way to add cards and notes, and one session's hook at each prompt. */
async function setup(slug: string, session = "notes-session-" + slug) {
  const store = await getStore(), p = await store.createProject({ name: slug, slug });
  const lanes = Object.fromEntries((await store.listColumns((await store.listBoards(p.id))[0].id)).map((c) => [c.title, c.id]));
  const add = (title: string, lane = "To do") => store.createCard({ columnId: lanes[lane], title });
  const note = (cardId: string, text: string) => store.addCardFeedback({ cardId, note: text, by: "you" });
  const post = (signal?: AbortSignal) => promptRoute.POST(request("POST", "/api/agent/prompt", { projectId: p.id, sessionId: session, prompt: "go" }, signal));
  const prompt = async () => { const res = await post(); assert.ok(res.ok, String(res.status)); return told((await res.json()).digest); };
  const start = async () => told((await (await briefRoute.GET(request("GET", `/api/agent/briefing?project=${p.id}&session=${session}&event=start`))).json()).text);
  return { store, project: p, lanes, add, note, post, prompt, start };
}
/** The lines that name what the person wrote. */
const told = (text: string): string[] => (text.split(/New from the person[^\n]*\n/)[1] ?? "").split("\n\n")[0].split("\n").filter(Boolean);

/** One method of a class fails, or does something first, for as long as `during` runs. */
async function replaced<T extends object, K extends keyof T>(of: T, method: K, by: (real: T[K]) => T[K], during: () => Promise<unknown>) {
  const real = of[method];
  of[method] = by(real);
  try { await during(); } finally { of[method] = real; }
}
const down = async (): Promise<never> => { throw new Error("the database is down"); };

test("a note is told once", async () => {
  const { add, note, prompt } = await setup("once");
  const c = await add("Login");
  await note(c.id, "The total is wrong");
  assert.deepEqual(await prompt(), ['- on "Login": The total is wrong']);
  assert.deepEqual(await prompt(), []);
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

test("a prompt that the computer stopped waiting for has not told the note", async () => {
  const { add, note, post, prompt } = await setup("gone");
  await note((await add("Login")).id, "Read me");
  const gone = new AbortController();
  gone.abort();
  await post(gone.signal);
  assert.match((await prompt()).join(), /Read me/);
});

test("a session that works in two projects is told the notes of both", async () => {
  const a = await setup("alpha", "one-session"), b = await setup("beta", "one-session");
  await b.note((await b.add("Beta card")).id, "Beta needs work");
  assert.deepEqual(await a.prompt(), []);
  assert.match((await b.prompt()).join(), /Beta needs work/);
});

test("more notes than one prompt shows come with the next ones, the oldest first", async () => {
  const { add, note, prompt } = await setup("many");
  for (const n of [1, 2, 3, 4, 5]) await note((await add("Card " + n)).id, "Note " + n);
  const seen = [await prompt(), await prompt(), await prompt(), await prompt()];
  const numbers = seen.map((lines) => lines.flatMap((l) => l.match(/: Note (\d)/)?.[1] ?? []).join(""));
  assert.deepEqual(numbers, ["12", "34", "5", ""]);
  assert.match(seen[0].at(-1)!, /3 more/, "Claude knows that there are more");
  assert.ok(!seen[2].join().includes("more"));
});

test("sending a card back tells the reason once and leaves room for another note", async () => {
  const { store, lanes, add, note, prompt } = await setup("rework");
  const first = await add("First"), second = await add("Second", "UAT");
  await note(first.id, "Look here");
  const res = await feedbackRoute.POST(request("POST", "/api/cards/x/feedback", { note: "Send this one back", rework: true, toColumnId: lanes["Working on it"] }), at(second.id));
  assert.equal(res.status, 201);
  assert.deepEqual((await store.listCardMoves(second.id)).filter((m) => m.note).map((m) => [m.kind, m.note]), [["move", "Send this one back"]]);
  assert.deepEqual(await prompt(), ['- on "First": Look here', '- on "Second": Send this one back']);
});

test("a comment on accepting a card is kept when the card is already in that lane", async () => {
  const { store, lanes, add, prompt } = await setup("accept");
  const c = await add("Login", "Done");
  const res = await cardRoute.PATCH(request("PATCH", "/api/cards/x", { toColumnId: lanes.Done, toPosition: "end", note: "Good, but rename the button" }), at(c.id));
  assert.equal(res.status, 200);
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
