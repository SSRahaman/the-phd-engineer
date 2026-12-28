import { after, test } from "node:test";
import assert from "node:assert/strict";

/*
  Which project names are free, through the real route handler (#card1610).

  >>> WHY: beside its name a project keeps a short form of it, and that is unique too. It kept a-z and 0-9 only. So every
  name in Bengali or Arabic letters had the short form "project", and the second one was refused: "already exists".
*/

process.env.PHD_DB_BACKEND = "memory";
process.env.PHD_SECRET = "test-secret-for-project-names";
process.env.PHD_MODE = "hosted";
process.env.PHD_PUBLIC_URL = "https://phd.example.com";

const { signPrincipal, PRINCIPAL_HEADER } = await import("../src/lib/auth/principal");
const { getStore, resetStores } = await import("../src/lib/store");
const projects = await import("../src/app/api/projects/route");
const project = await import("../src/app/api/projects/[id]/route");
after(() => resetStores());

const ME = signPrincipal({ kind: "token", userId: "u_me", name: "me", email: null, role: "member", scopes: ["read", "write"], tokenId: "t_me", deviceId: null });
const headers = { [PRINCIPAL_HEADER]: ME, "content-type": "application/json" };
async function create(name: string) {
  const res = await projects.POST(new Request("https://phd.example.com/api/projects", { method: "POST", headers, body: JSON.stringify({ name }) }));
  return { status: res.status, ...(await res.json()) } as { status: number; id: string; name?: string; slug?: string; error?: string };
}
const rename = (id: string, name: string) => project.PATCH(new Request(`https://phd.example.com/api/projects/${id}`, { method: "PATCH", headers, body: JSON.stringify({ name }) }), { params: Promise.resolve({ id }) });

test("two different names are two projects, whatever letters they are written in", async () => {
  const long = "A product with a very long name that goes on for more than sixty letters";
  for (const name of ["আমার পণ্য", "আমার দোকান", "আমার পণ্য মোবাইল অ্যাপ", "متجري", "店铺", "My product মোবাইল", "My product", "🚀", "🎯", "project", `${long} backend`, `${long} website`]) {
    const made = await create(name);
    assert.equal(made.status, 201, `${name}: ${made.error}`);
    assert.equal(made.name, name);
  }
});

test("a name that differs only in capital letters, signs or the way an accent is stored is taken", async () => {
  assert.equal((await create("Café backend")).slug, "café-backend");
  for (const name of ["café Backend", "Café backend!", "Cafe\u0301 backend"]) assert.equal((await create(name)).status, 409, name);
});

test("a name is taken by the project that has it now, not by one that had it before it was renamed", async () => {
  const first = await create("backend");
  assert.equal((await rename(first.id, "Shop backend")).status, 200);
  const second = await create("backend");
  assert.deepEqual([second.status, second.name, second.slug], [201, "backend", "backend-2"], second.error);
  for (const name of ["backend", "Backend!", "shop backend"]) assert.equal((await create(name)).status, 409, name);
  assert.equal((await rename(second.id, "Shop site")).status, 200);
  assert.equal((await create("backend")).slug, "backend-3");
  assert.equal((await create("backend 2")).slug, "backend-2-2", "a short form that another project got is no name");
});

test("a project that lost its name through an older script stops nobody from adding one (#card1720)", async () => {
  const store = await getStore(), lost = await create("Lost");
  await store.updateProject(lost.id, { name: null } as never);
  assert.equal((await store.getProject(lost.id))?.name, null);
  const made = await create("Found");
  assert.equal(made.status, 201, made.error);
  assert.equal((await rename(lost.id, "Lost again")).status, 200, "and it can get a name again");
});
