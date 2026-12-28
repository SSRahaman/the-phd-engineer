import { after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { standInForFirestore, type FirestoreStandIn } from "./firestoreStandIn";

/*
  A dashboard that Claude calls through the real `/api/mcp`, on the memory store or on Firestore's rows.
  Import this before anything from `src`: it sets the environment first.
*/
const dir = mkdtempSync(path.join(tmpdir(), "phd-calls-"));
process.env.PHD_OBJECTS_BACKEND = "fs";
process.env.PHD_DATA_DIR = dir;
process.env.PHD_SECRET = "test-secret-for-claude-calls";
process.env.PHD_MODE = "local";
process.env.PHD_DB_BACKEND = "memory";
delete process.env.PHD_AUTH;
delete process.env.PHD_PUBLIC_URL;

const { getStore, resetStores } = await import("../src/lib/store");
const { resetConfigCache } = await import("../src/lib/config");
const { mintToken } = await import("../src/lib/auth/tokens");
const { POST } = await import("../src/app/api/mcp/route");

/** Where the server keeps its stores. A test that plays several servers hands out its own. */
export const held = globalThis as unknown as { __phdStores?: unknown };
after(() => { delete held.__phdStores; resetStores(); rmSync(dir, { recursive: true, force: true }); });

export const BACKENDS = ["memory", "firestore"] as const;
/** An empty dashboard on this backend, with one project and Claude signed in. */
export async function dashboard(backend: (typeof BACKENDS)[number]) {
  delete held.__phdStores;
  resetStores();
  process.env.PHD_DB_BACKEND = backend;
  let db: FirestoreStandIn | null = null;
  if (backend === "firestore") db = standInForFirestore();
  else resetConfigCache();
  const store = await getStore();
  const project = await store.createProject({ name: "Atlas", slug: "atlas" });
  const board = (await store.listBoards(project.id))[0].id;
  /** The titles on the board. */
  const cards = async () => (await store.getBoard(board))!.cards.map((c) => c.title);
  return { db, store, project, board, cards, claude: await signIn("claude") };
}

/** One signed-in caller. */
export async function signIn(name: string) {
  return callerWith((await mintToken({ kind: "api", name, userId: null, scopes: ["write"] })).raw);
}

/** Whoever has this token. `text` is the result, `said` what stands beside it, `data` the result read as JSON; null when it is no JSON (words, or a long answer that was cut). */
export function callerWith(raw: string) {
  return async (tool: string, args: Record<string, unknown>) => {
    const res = await POST(new Request("http://127.0.0.1:4400/api/mcp", {
      method: "POST", headers: { "content-type": "application/json", authorization: "Bearer " + raw },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: tool, arguments: args } }),
    }));
    const { isError, content } = (await res.json()).result as { isError?: boolean; content: { text: string }[] };
    const [text, said = ""] = content.map((c) => c.text);
    return { failed: isError === true, text, said, data: isError ? null : read(text) };
  };
}

function read(text: string) { try { return JSON.parse(text); } catch { return null; } }

type Route = (req: Request, ctx: { params: Promise<{ id: string; code: string }> }) => Promise<Response>;
/** What a person at the dashboard does: a save from its own page, through the route that page calls. Refused = the test stops, unless it asks for that status. */
export async function person(route: Route, id: string, body: Record<string, unknown>, status = 200) {
  const res = await route(new Request("http://127.0.0.1:4400/api/x/" + id, {
    method: "PATCH", headers: { "content-type": "application/json", "sec-fetch-site": "same-origin" }, body: JSON.stringify(body),
  }), { params: Promise.resolve({ id, code: id }) });
  const data = await res.json();
  assert.equal(res.status, status, JSON.stringify(data));
  return data;
}
