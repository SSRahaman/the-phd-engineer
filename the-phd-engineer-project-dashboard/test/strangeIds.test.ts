/**
 * An address can name anything: `/api/projects/__x__`, or an id with a `/` in it. Nothing is stored under such a name, so every
 * route that reads answers "not found". On Firestore it answered with an error of the server (#card1675).
 */
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import path from "node:path";
delete process.env.PHD_TEST_DB_BACKEND; // it goes through two databases itself
process.env.PHD_MODE = "local";
delete process.env.PHD_AUTH;
const { standInForFirestore } = await import("./firestoreStandIn");
const { getStore, resetStores } = await import("../src/lib/store");

const API = path.resolve(import.meta.dirname, "../src/app/api"), STRANGE = ["a/b", ".", "..", "__x__", "x".repeat(1_600)];
type Get = (req: Request, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;
const routes: Array<{ name: string; get: Get }> = [];
for (const file of (readdirSync(API, { recursive: true }) as string[]).sort()) {
  if (!/\[id\].*route\.ts$/.test(file)) continue;
  const { GET } = await import(path.join(API, file)) as { GET?: Get };
  if (GET) routes.push({ name: path.dirname(file), get: GET });
}
after(() => resetStores());

/** What every route answers to every strange id: `{ "projects/[id] a/b": 404 }`. The page asks: a stranger gets a 401 before anything is read. */
async function answers(backend: "memory" | "firestore"): Promise<Record<string, number | string>> {
  process.env.PHD_DB_BACKEND = backend;
  resetStores();
  if (backend === "firestore") standInForFirestore();
  await (await getStore()).createProject({ name: "Atlas", slug: "atlas" });
  const out: Record<string, number | string> = {};
  for (const { name, get } of routes) for (const id of STRANGE) {
    const url = `http://localhost:4300/api/${name.replace("[id]", encodeURIComponent(id)).replace(/\[\w+\]/g, "x")}`;
    out[`${name} ${id.slice(0, 5)}`] = await get(new Request(url, { headers: { "sec-fetch-site": "same-origin" } }), { params: Promise.resolve({ id, name: "rust", docId: "x", deviceId: "x", file: "x" }) }).then((r) => r.status, (e: Error) => `threw: ${e.message.slice(0, 80)}`);
  }
  return out;
}

test("an id that cannot exist is not found, on Firestore as in memory", async () => {
  const memory = await answers("memory"), firestore = await answers("firestore");
  assert.ok(routes.length > 30, `${routes.length} routes`);
  assert.deepEqual(firestore, memory);
  const wrong = Object.entries(memory).filter(([, status]) => typeof status !== "number" || status >= 500);
  assert.deepEqual(wrong, [], "no route answers with an error of the server");
});
