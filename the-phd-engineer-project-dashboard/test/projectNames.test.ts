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
const { resetStores } = await import("../src/lib/store");
const projects = await import("../src/app/api/projects/route");
after(() => resetStores());

const ME = signPrincipal({ kind: "token", userId: "u_me", name: "me", email: null, role: "member", scopes: ["read", "write"], tokenId: "t_me", deviceId: null });
const headers = { [PRINCIPAL_HEADER]: ME, "content-type": "application/json" };
async function create(name: string) {
  const res = await projects.POST(new Request("https://phd.example.com/api/projects", { method: "POST", headers, body: JSON.stringify({ name }) }));
  return { status: res.status, ...(await res.json()) } as { status: number; name?: string; slug?: string; error?: string };
}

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
