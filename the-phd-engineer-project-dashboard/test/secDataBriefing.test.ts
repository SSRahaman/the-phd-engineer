import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

/*
  Which card feedback a Claude Code session has already been shown — the human→AI channel.

  >>> WHY: the brief is a GET that a read-only token may call (and `phd_briefing` is a read tool),
  yet it RECORDED that the session had seen the feedback. A read-only caller who knew a session id
  (they are listed to readers) could make a person's "stop, this is wrong" skip the next prompt of
  the live session it was meant for. Marking is now a write: only a write-scope caller records,
  and only in its own copy of the state.
*/

const dir = mkdtempSync(path.join(tmpdir(), "phd-secdata-brief-"));
process.env.PHD_DB_BACKEND = "memory";
process.env.PHD_OBJECTS_BACKEND = "fs";
process.env.PHD_DATA_DIR = dir;
process.env.PHD_SECRET = "test-secret-for-secdata-brief";
process.env.PHD_AUTH = "required";
delete process.env.PHD_MODE;
delete process.env.PHD_GCS_BUCKET;
delete process.env.PHD_PUBLIC_URL;

const { getStore, getDocStore, resetStores } = await import("../src/lib/store");
const { AGENT_STATE } = await import("../src/lib/store/collections");
const { signPrincipal, PRINCIPAL_HEADER } = await import("../src/lib/auth/principal");
const briefing = await import("../src/app/api/agent/briefing/route");
const prompt = await import("../src/app/api/agent/prompt/route");
const mcpRoute = await import("../src/app/api/mcp/route");
import type { Principal } from "../src/lib/auth/principal";

after(() => { resetStores(); rmSync(dir, { recursive: true, force: true }); });

const P = (name: string, scopes: Principal["scopes"], userId: string): Principal => ({ kind: "token", userId, name, email: null, role: "member", scopes, tokenId: `tok_${name}`, deviceId: null });
const READER = P("reader", ["read"], "u_member");
const HOOK = P("owner-laptop", ["read", "write"], "u_owner");
const OTHER_WRITER = P("member-writer", ["read", "write"], "u_member");
const H = (p: Principal) => ({ [PRINCIPAL_HEADER]: signPrincipal(p), "content-type": "application/json", host: "127.0.0.1:4400" });

let projectId = "";
let cardId = "";
const S1 = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
const S2 = "aaaaaaaa-bbbb-cccc-dddd-ffffffffffff";

const getBrief = async (p: Principal, session: string, event = "prompt") =>
  (await (await briefing.GET(new Request(`http://127.0.0.1:4400/api/agent/briefing?project=${projectId}&session=${session}&event=${event}`, { headers: H(p) }))).json()) as { digest: string; text: string };
const hookPrompt = async (session: string) =>
  (await (await prompt.POST(new Request("http://127.0.0.1:4400/api/agent/prompt", { method: "POST", headers: H(HOOK), body: JSON.stringify({ projectId, sessionId: session, prompt: "go on" }) }))).json()) as { digest: string };
const stateCount = async () => (await (await getDocStore()).query(AGENT_STATE, { limit: 100 })).length;

test("setup: a person leaves feedback on a card", async () => {
  const store = await getStore();
  const project = await store.createProject({ name: "Shop", slug: "shop" });
  projectId = project.id;
  const board = await store.createBoard({ projectId, title: "B" });
  const col = await store.createColumn({ boardId: board.id, title: "UAT" });
  cardId = (await store.createCard({ columnId: col.id, title: "Login page" })).id;
  await store.addCardFeedback({ cardId, note: "STOP, this is wrong — the button submits twice", by: "you" });
});

test("a read-only caller is shown the brief but records nothing", async () => {
  const b = await getBrief(READER, S1);
  assert.match(b.digest, /STOP, this is wrong/, "the reader still sees it");
  assert.equal(await stateCount(), 0, "no seen-state was written by a read-scope call");
  // The session's own hook then gets the feedback as NEW — it used to be dropped here.
  const hook = await hookPrompt(S1);
  assert.match(hook.digest, /New from the person/);
  assert.match(hook.digest, /STOP, this is wrong/);
  // ... as new only once: the hook's own copy is now marked.
  assert.doesNotMatch((await hookPrompt(S1)).digest, /New from the person/);
});

test("the read-only MCP tool phd_briefing does not mark feedback as delivered either", async () => {
  const rpc = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "phd_briefing", arguments: { projectId, sessionId: S2 } } };
  const before = await stateCount();
  const res = await mcpRoute.POST(new Request("http://127.0.0.1:4400/api/mcp", { method: "POST", headers: H(READER), body: JSON.stringify(rpc) }));
  assert.equal(res.status, 200);
  const out = (await res.json()) as { result: { isError?: boolean; content: { text: string }[] } };
  assert.notEqual(out.result.isError, true, out.result.content[0].text);
  assert.match(out.result.content[0].text, /STOP, this is wrong/);
  assert.equal(await stateCount(), before);
  assert.match((await hookPrompt(S2)).digest, /New from the person/);
});

test("another write caller asking with the same session id moves only its own copy", async () => {
  await (await getStore()).addCardFeedback({ cardId, note: "Also: the error text is cut off", by: "you" });
  const theirs = await getBrief(OTHER_WRITER, S1);
  assert.match(theirs.digest, /error text is cut off/);
  assert.doesNotMatch((await getBrief(OTHER_WRITER, S1)).digest, /New from the person/, "it is recorded for that caller");
  const hook = await hookPrompt(S1);
  assert.match(hook.digest, /New from the person/, "the session's own hook still gets the new feedback");
  assert.match(hook.digest, /error text is cut off/);
});

test("the digest has the steps of the app the prompt was typed in, and a name that is not an app adds none", async () => {
  const store = await getStore();
  await store.addSopStep({ projectId, text: "Read before you touch code" });
  await store.addSopStep({ projectId, appRef: "sales_app", text: "Check the invoice totals" });
  const digest = async (app?: unknown) => ((await (await prompt.POST(new Request("http://127.0.0.1:4400/api/agent/prompt", { method: "POST", headers: H(HOOK), body: JSON.stringify({ projectId, sessionId: S1, prompt: "go on", app }) }))).json()) as { digest: string }).digest;
  assert.match(await digest("sales_app"), /1\. Read before you touch code\n2\. Check the invoice totals/);
  for (const other of [undefined, "../sales_app", 7]) {
    const d = await digest(other);
    assert.match(d, /Read before you touch code/);
    assert.doesNotMatch(d, /invoice totals/);
  }
  // the project app's memory is named in the bench folder itself, which a newer phd says with null (#card1658)
  await store.updateProject(projectId, { framework: "frappe", frappeApp: "sales_app" });
  const memory = async (app?: unknown) => /Keep app memory in `(apps\/[^`]+)`/.exec(await digest(app))?.[1];
  assert.equal(await memory(null), "apps/sales_app/.claude");
  assert.equal(await memory("hr_tools"), "apps/hr_tools/.claude");
  // up to 0.3.6 it says nothing there, and before 0.3.3 nothing in an app either. A folder with a dash is no app name.
  for (const unknown of [undefined, "hr-tools"]) assert.equal(await memory(unknown), "apps/<app>/.claude", "nobody knows which app it is");
});
