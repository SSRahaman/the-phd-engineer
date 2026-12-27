import { after, test } from "node:test";
import assert from "node:assert/strict";
import { FRAMEWORKS, frameworkLabel, frameworkIds, frameworkInput, hasFramework } from "../src/lib/frameworks";

process.env.PHD_DB_BACKEND = "memory";
process.env.PHD_MODE = "local";
delete process.env.PHD_AUTH;
const { getStore, resetStores } = await import("../src/lib/store");
const projects = await import("../src/app/api/projects/route");
const one = await import("../src/app/api/projects/[id]/route");
const request = (method: string, body: unknown) => new Request("http://localhost/api/projects", {
  method, headers: { "sec-fetch-site": "same-origin", "content-type": "application/json" },
  body: JSON.stringify(body),
});
after(() => resetStores());

test("Built on supports existing values, exact matches, arrays, duplicate removal and clearing", () => {
  assert.equal(frameworkLabel("frappe"), "Frappe");
  assert.equal(frameworkLabel("frappe,python,react-native"), "Frappe, Python, React Native");
  assert.equal(frameworkLabel("custom"), "custom");
  assert.equal(frameworkLabel("nextjs,react,typescript,vue"), "Next.js, React, TypeScript, Vue", "a value the form does not offer has its name too");
  assert.equal(hasFramework("react-native", "react"), false);
  assert.equal(frameworkInput(["react", "react", " python "]), "react,python");
  assert.equal(frameworkInput(["react", {}]), undefined);
  assert.equal(frameworkInput([]), null);
  assert.deepEqual(frameworkIds(null), []);
});

test("save all technologies, keep Frappe and Rust features, edit and clear through the project routes", async () => {
  const all = FRAMEWORKS.map(f => f.value);
  const response = await projects.POST(request("POST", { name: "Combined project", framework: all.join(","), benchPath: "/bench", frappeApp: "shop" }));
  assert.equal(response.status, 201);
  const project = await response.json();
  assert.deepEqual(project.frameworks, all);
  assert.equal(project.benchPath, "/bench");
  assert.equal(project.frappeApp, "shop");
  const store = await getStore();
  const steps = await store.listSop(project.id);
  assert.equal(steps.filter(s => s.text.includes("cargo fmt")).length, 1);
  const ctx = { params: Promise.resolve({ id: project.id }) };
  const edit = async (body: unknown) => one.PATCH(request("PATCH", body), ctx);
  const changed = await edit({ frameworks: ["python", "frappe"], frappeApp: "newshop" });
  assert.equal(changed.status, 200);
  const saved = await (await one.GET(request("POST", {}), ctx)).json();
  assert.equal(saved.framework, "python,frappe");
  assert.equal(saved.rootPath, "/bench/apps/newshop");
  assert.equal((await edit({frameworks: [false]})).status, 400);
  assert.equal((await edit({ framework: "" })).status, 200);
  assert.equal((await store.getProject(project.id))?.framework, null);
  assert.equal((await store.listSop(project.id)).length, steps.length);
});
