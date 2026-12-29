import { afterEach, beforeEach, mock, test } from "node:test";
import assert from "node:assert/strict";

/*
  The request of the Prompt tab as the page saves it (lib/promptDraft.ts), against the real route.
  The browser's storage and the way to the server are stand-ins. test/promptDraft.test.ts holds the route alone.
*/

Object.assign(process.env, { PHD_MODE: "local", PHD_AUTH: "required", PHD_DB_BACKEND: "memory", PHD_SECRET: "prompt-page-test-only" });
const disk = new Map<string, string>();
Object.assign(globalThis, {
  window: { addEventListener() {}, removeEventListener() {} },
  localStorage: { get length() { return disk.size; }, key: (i: number) => [...disk.keys()][i] ?? null, getItem: (k: string) => disk.get(k) ?? null, setItem: (k: string, v: string) => void disk.set(k, v), removeItem: (k: string) => void disk.delete(k) },
});
const { getStore } = await import("../src/lib/store");
const { GET, PUT } = await import("../src/app/api/projects/[id]/template/draft/route");
const { signPrincipal, PRINCIPAL_HEADER, localPrincipal } = await import("../src/lib/auth/principal");
const { keepDraft, draftOf } = await import("../src/lib/drafts");
const { openPromptDraft } = await import("../src/lib/promptDraft");
type View = Parameters<Parameters<typeof openPromptDraft>[2]>[0];

const project = await (await getStore()).createProject({ name: "Example", slug: "page" });
let signedIn: string | null, connected: boolean, asked: string[], count = 0, url = "", underWay = 0;
/**
 * Everything under way has been answered, and the page has done what an answer makes it do.
 * >>> WHY counted: a real database on a busy computer takes longer than any fixed number of turns.
 */
const settle = async () => { for (let quiet = 0; quiet < 60; quiet = underWay ? 0 : quiet + 1) await new Promise((r) => setImmediate(r)); };
const wait = async (ms: number) => { mock.timers.tick(ms); await settle(); };

beforeEach(() => {
  disk.clear(); signedIn = "ada"; connected = true; asked = [];
  url = `/api/projects/${project.id}/template/draft?app=app${++count}`;
  mock.timers.enable({ apis: ["setTimeout"] });
  mock.method(globalThis, "fetch", async (to: string, init: RequestInit = {}) => {
    asked.push(init.method ?? "GET");
    if (!connected) throw new TypeError("no connection");
    if (!signedIn) return Response.json({ error: "unauthorized" }, { status: 401 });
    const headers = { ...(init.headers as Record<string, string>), [PRINCIPAL_HEADER]: signPrincipal({ ...localPrincipal(), kind: "user", userId: signedIn }) };
    underWay++;
    try { return await (init.method === "PUT" ? PUT : GET)(new Request("https://example.test" + to, { method: init.method, body: init.body, headers }), { params: Promise.resolve({ id: project.id }) }); }
    finally { underWay--; }
  });
});
afterEach(() => { mock.timers.reset(); mock.restoreAll(); });

/** The Prompt tab of this person, opened. `now` is what it shows. */
async function openTab(owner: string) {
  let now!: View;
  const request = openPromptDraft(url, owner, (view) => { now = view; });
  await settle();
  return { ...request, now: () => now, type: async (text: string) => { request.edit(text); await wait(400); } };
}
const stored = () => [...disk.keys()].filter((k) => k.includes(url));

test("the browser keeps the request until the dashboard has it", async () => {
  const tab = await openTab("ada");
  tab.edit("half a sentence");
  assert.equal(stored().length, 1);
  await wait(400);
  assert.equal(tab.now().status, "Saved to dashboard");
  assert.deepEqual(stored(), []);
  tab.close();
  assert.equal((await openTab("ada")).now().text, "half a sentence");
});

test("a tab left while its save is on the way does not call its own words another device's draft later", async () => {
  const tab = await openTab("ada");
  tab.edit("written and left");
  tab.close();
  await settle();
  assert.deepEqual(stored(), []);
  const elsewhere = await openTab("ada");
  await elsewhere.type("written and left, and gone on with");
  elsewhere.close();
  const back = await openTab("ada");
  assert.deepEqual([back.now().text, back.now().conflict], ["written and left, and gone on with", undefined]);
});

test("a lost line is tried again until it is back", async () => {
  const tab = await openTab("ada");
  connected = false;
  await tab.type("written on a train");
  assert.equal(tab.now().status, "Saved in this browser only.");
  await wait(10_000);
  assert.deepEqual(asked, ["GET", "PUT", "PUT"]);
  connected = true;
  await wait(10_000);
  assert.equal(tab.now().status, "Saved to dashboard");
});

test("a refusal is not a lost line: the page says what to do and does not ask again by itself", async () => {
  for (const now of ["bob", null]) {
    const tab = await openTab("ada");
    signedIn = now; asked = [];
    await tab.type(`words of ada, ${now}`);
    assert.equal(tab.now().status, "Reload after signing in.");
    await wait(60_000);
    assert.deepEqual(asked, ["PUT"]);
    assert.equal(tab.now().text, `words of ada, ${now}`);
    tab.close();
    // Signed in again, the words are there and go to the dashboard.
    signedIn = "ada";
    const again = await openTab("ada");
    assert.deepEqual([again.now().text, again.now().status], [`words of ada, ${now}`, "Saved to dashboard"]);
    again.close();
  }
});

test("the project was deleted: the page says so and what to do, and does not ask again by itself (#card1576)", async () => {
  const { fetch } = globalThis, tab = await openTab("ada");
  globalThis.fetch = (async (_url: string, init?: RequestInit) => { asked.push(init?.method ?? "GET"); return Response.json({ error: "Project not found." }, { status: 404 }); }) as typeof fetch;
  asked = [];
  try {
    await tab.type("a long request");
    assert.equal(tab.now().status, "This project was deleted. Copy your text before leaving.");
    await wait(60_000);
    assert.deepEqual([asked, tab.now().text], [["PUT"], "a long request"]);
  } finally { globalThis.fetch = fetch; tab.close(); }
  keepDraft("ada", url, null);
});

test("words kept while the tab did not know who was signed in come back to the signed-in person, once", async () => {
  keepDraft("local", url, { text: "words from before", revision: null });
  let tab = await openTab("ada");
  assert.deepEqual([tab.now().text, tab.now().status], ["words from before", "Saved to dashboard"]);
  assert.deepEqual(stored(), []);
  await tab.type("");
  tab.close();
  tab = await openTab("ada");
  assert.equal(tab.now().text, "");
});

test("words from before do not replace a newer text on the dashboard", async () => {
  let tab = await openTab("ada");
  await tab.type("written later");
  tab.close();
  keepDraft("local", url, { text: "words from before", revision: null });
  tab = await openTab("ada");
  assert.equal(tab.now().text, "words from before");
  assert.equal(tab.now().conflict?.text, "written later");
  tab.resolve(false);
  assert.deepEqual([tab.now().text, tab.now().conflict, stored()], ["written later", undefined, []]);
});

test("words from before wait while this person has unsaved words of their own, and blank ones are cleared away", async () => {
  keepDraft("local", url, { text: "words from before", revision: null });
  keepDraft("ada", url, { text: "my own", revision: null });
  const tab = await openTab("ada");
  assert.equal(tab.now().text, "my own");
  assert.equal(draftOf<{ text: string }>("local", url)?.value.text, "words from before");
  tab.close();
  keepDraft("local", url, { text: "  \n", revision: null });
  assert.equal((await openTab("ada")).now().text, "my own");
  assert.deepEqual(stored(), []);
});

test("words from before are not shown while nobody is signed in", async () => {
  keepDraft("local", url, { text: "words from before", revision: null });
  signedIn = null;
  const tab = await openTab("");
  assert.equal(tab.now().text, "");
  assert.equal(stored().length, 1);
});
