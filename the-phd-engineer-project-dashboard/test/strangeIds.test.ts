/**
 * An address can name anything: `/api/projects/__x__`, or an id with a `/` in it. Nothing is stored under such a name, so
 * whoever asks for it or deletes it hears "not found", or that there was nothing to do. On Firestore it was an error of the server
 * when a page asked (#card1675), and for some things also when somebody deleted them (#card1720).
 */
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import path from "node:path";
delete process.env.PHD_TEST_DB_BACKEND; // it goes through two databases itself
Object.assign(process.env, { PHD_MODE: "local", PHD_AUTH: "required", PHD_SECRET: "test-secret-for-strange-ids" });
const { standInForFirestore } = await import("./firestoreStandIn");
const { getStore, resetStores } = await import("../src/lib/store");
const { resetConfigCache } = await import("../src/lib/config");
const { createUser, scopesForRole } = await import("../src/lib/auth/users");
const { PRINCIPAL_HEADER, localPrincipal, signPrincipal } = await import("../src/lib/auth/principal");
const { getFrappeFacet, getIndexStamp, getRustFacet } = await import("../src/lib/deviceData");
const { findSkill } = await import("../src/lib/skills/service");

const API = path.resolve(import.meta.dirname, "../src/app/api"), STRANGE = ["a/b", ".", "..", "__x__", "%zz", "x".repeat(1_600)];
/** One body that every route takes: each reads the fields it knows. So it gets as far as looking for the id. */
const BODY = JSON.stringify({
  title: "A", name: "A", text: "A", content: "A", note: "A", action: "A", before: "A", markdown: "A", path: "plans", library: "react", role: "client", status: "done", seq: 1, shown: true, tags: ["a"],
  scope: "module", key: "a", assetId: "a", palette: [], docs: { a: {} }, app: "shop", connectedId: "a", deviceId: "laptop-0001", forgeCredentialId: null, disabled: false,
});
type Handler = (req: Request, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;
const routes: { name: string; method: string; params: string[]; run: Handler }[] = [];
for (const file of (readdirSync(API, { recursive: true }) as string[]).sort()) {
  const params = [...file.matchAll(/\[(\w+)\]/g)].map((m) => m[1]);
  if (!params.length || !file.endsWith("route.ts")) continue;
  const made = await import(path.join(API, file)) as Record<string, Handler | undefined>;
  for (const method of ["GET", "POST", "PUT", "PATCH", "DELETE"]) if (made[method]) routes.push({ name: path.dirname(file), method, params, run: made[method] });
}
after(() => resetStores());

/** What every route answers an owner to every strange id: `{ "GET projects/[id], id a/b": 404 }`. */
async function answers(backend: "memory" | "firestore"): Promise<Record<string, number | string>> {
  process.env.PHD_DB_BACKEND = backend;
  await resetStores();
  resetConfigCache();
  if (backend === "firestore") standInForFirestore();
  await (await getStore()).createProject({ name: "Atlas", slug: "atlas" });
  const user = await createUser({ email: "owner@example.com", name: "Owner", role: "owner" });
  const headers = { "content-type": "application/json", [PRINCIPAL_HEADER]: signPrincipal({ ...localPrincipal(), kind: "user", userId: user!.id, email: user!.email, scopes: scopesForRole("owner") }) };
  const out: Record<string, number | string> = {};
  for (const { name, method, params, run } of routes) for (const strange of params) for (const id of STRANGE) {
    const given = Object.fromEntries(params.map((p) => [p, p === strange ? id : name.includes("/facets/") ? "rust" : "x"]));
    const url = `https://phd.example.com/api/${name.replace(/\[(\w+)\]/g, (_, p: string) => encodeURIComponent(given[p]))}`;
    const req = new Request(url, { method, headers, ...(method !== "GET" && { body: BODY }) });
    out[`${method} ${name}, ${strange} ${id.slice(0, 5)}`] = await run(req, { params: Promise.resolve(given) }).then((r) => r.status, (e: Error) => `threw: ${e.message.slice(0, 80)}`);
  }
  return out;
}

test("an id that cannot exist is not found, on Firestore as in memory", async () => {
  const memory = await answers("memory"), firestore = await answers("firestore");
  assert.ok(routes.length > 100, `${routes.length} methods`);
  const wrong = Object.entries({ ...memory, ...firestore }).filter(([, status]) => typeof status !== "number" || status >= 500);
  assert.deepEqual(wrong, [], "no route answers with an error of the server");
  assert.deepEqual(firestore, memory);
});

/* The page of a project reads these together, before it knows whether there is such a project. One that failed made it a page
   "Something went wrong" with 500 (#card1720). The other pages with an id in their address read one thing first. */
test("the page of a project or a skill is not found under an address that cannot exist", async () => {
  for (const backend of ["memory", "firestore"] as const) {
    process.env.PHD_DB_BACKEND = backend;
    await resetStores();
    if (backend === "firestore") standInForFirestore();
    const store = await getStore();
    for (const id of [...STRANGE, "%25zz", "a%2Fb"]) {
      assert.deepEqual(await Promise.all([store.getProject(id), store.listBoards(id), getIndexStamp(id), getRustFacet(id), getFrappeFacet(id)]), [null, [], null, null, null], `${backend}, ${id.slice(0, 5)}`);
    }
    for (const name of [...STRANGE, "Field-Notes", "none", "uploads", "the-phd-engineer", ""]) assert.equal(await findSkill(name, undefined, { canWrite: true, canPublish: true }), null, `${backend}, ${name.slice(0, 12)}`);
  }
});
