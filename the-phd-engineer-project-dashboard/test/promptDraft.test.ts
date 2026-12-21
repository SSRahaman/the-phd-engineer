import { test } from "node:test";
import assert from "node:assert/strict";

Object.assign(process.env, { PHD_MODE: "local", PHD_AUTH: "required", PHD_DB_BACKEND: "memory", PHD_SECRET: "prompt-test-only" });
const { getStore } = await import("../src/lib/store");
const { GET, PUT } = await import("../src/app/api/projects/[id]/template/draft/route");
const { signPrincipal, PRINCIPAL_HEADER, localPrincipal } = await import("../src/lib/auth/principal");

test("a request survives reopening, stays private, and stale writes cannot undo a clear", async () => {
  const store = await getStore();
  const project = await store.createProject({ name: "Example", slug: "draft" });
  const other = await store.createProject({ name: "Another", slug: "another" });
  function request(body?: unknown, userId = "alice", app = "", id = project.id, owner = userId) {
    const signed = signPrincipal({ ...localPrincipal(), kind: userId === "api" ? "token" : "user", userId });
    const req = new Request("https://example.test/api/projects/" + id + "/template/draft?app=" + app, {
      method: body ? "PUT" : "GET", body: body ? JSON.stringify(body) : undefined,
      headers: { [PRINCIPAL_HEADER]: signed, "x-phd-draft-owner": owner, "content-type": "application/json" },
    });
    return (body ? PUT : GET)(req, { params: Promise.resolve({ id }) });
  }
  const empty = { text: "", revision: null };
  const first = { text: "Please update the guide\n", revision: null };
  const saved = await (await request(first)).json();
  assert.equal(saved.text, first.text);
  assert.ok(saved.revision);
  assert.deepEqual(await (await request()).json(), saved);
  assert.deepEqual(await (await request(first)).json(), saved);
  assert.deepEqual(await (await request(undefined, "bob")).json(), empty);
  assert.deepEqual(await (await request(undefined, "alice", "app")).json(), empty);
  assert.deepEqual(await (await request(undefined, "alice", "", other.id)).json(), empty);
  assert.equal((await request(undefined, "api")).status, 403);
  assert.equal((await request(first, "bob", "", project.id, "alice")).status, 403);
  assert.equal((await request(first, "alice", "", "absent")).status, 404);
  assert.equal((await request({ ...first, unexpected: true })).status, 400);
  assert.equal((await request({ text: "", revision: saved.revision })).status, 200);
  const conflict = await request({ ...saved, text: "another copy" });
  assert.equal(conflict.status, 409);
  assert.equal((await conflict.json()).text, "");
  assert.equal((await request()).headers.get("cache-control"), "private, no-store");
});
