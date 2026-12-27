import { after, test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

/*
  The lists that are kept as one object of the store: product notes, products somebody added, the descriptions of features,
  the saved texts of a prompt (#card1655). Claude saves several of them at the same moment, and a disk or a bucket can fail
  to answer. What `change` does on each storage is in objects.test.ts and s3Objects.test.ts.
*/
const dir = mkdtempSync(path.join(tmpdir(), "phd-json-object-"));
Object.assign(process.env, { PHD_DB_BACKEND: "memory", PHD_OBJECTS_BACKEND: "fs", PHD_DATA_DIR: dir, PHD_MODE: "local" });
delete process.env.PHD_AUTH;
const { getStore, resetStores } = await import("../src/lib/store");
const { addCustom, getDoc, listCustom, listResources, removeCustom, saveDoc } = await import("../src/lib/resources");
const { getFeatureDocs, saveFeatureDocs } = await import("../src/lib/featuresView");
const { getTemplate, saveTemplate } = await import("../src/lib/promptTemplate");
const { GCP_ICONS } = await import("../src/lib/icons/gcpIcons");
const { contextSnapshot, projectContext } = await import("../src/lib/projectContext");
const { contextForModel } = await import("../src/lib/contextForModel");
const { buildBriefing } = await import("../src/lib/briefing");
after(() => { resetStores(); rmSync(dir, { recursive: true, force: true }); });

const documented = async () => (await listResources()).filter((r) => r.hasDoc).map((r) => r.code).sort();
const project = await (await getStore()).createProject({ name: "Shop", slug: "shop" });

test("what is saved at the same moment is all there afterwards", async () => {
  const codes = GCP_ICONS.slice(0, 8).map((g) => g.code).sort();
  await Promise.all(codes.map((code) => saveDoc(code, `Notes on ${code}`)));
  assert.deepEqual(await documented(), codes);
  await Promise.all([saveDoc(codes[0], ""), saveDoc(codes[1], "")]);
  assert.deepEqual(await documented(), codes.slice(2), "cleared at the same moment");

  await Promise.all(["Queue One", "Queue Two", "Queue Three"].map((name) => addCustom(name)));
  assert.deepEqual((await listCustom()).map((c) => c.name).sort(), ["Queue One", "Queue Three", "Queue Two"]);
  const twice = await Promise.allSettled([addCustom("Queue Four"), addCustom("Queue Four")]);
  assert.deepEqual(twice.map((r) => r.status).sort(), ["fulfilled", "rejected"]);
  await Promise.all([removeCustom("gcp:queue_one"), removeCustom("gcp:queue_two")]);
  assert.deepEqual((await listCustom()).map((c) => c.name).sort(), ["Queue Four", "Queue Three"]);

  await Promise.all(["login", "search", "billing"].map((tag) => saveFeatureDocs(project.id, { [tag]: { purpose: `About ${tag}` } })));
  assert.deepEqual(Object.keys(await getFeatureDocs(project.id)).sort(), ["billing", "login", "search"]);

  await Promise.all([saveTemplate(project.id, { before: "Our rules" }), saveTemplate(project.id, { after: "Our ending" })]);
  const { beforeSaved, afterSaved } = await getTemplate(project.id);
  assert.deepEqual([beforeSaved, afterSaved], ["Our rules", "Our ending"]);
});

test("what cannot be read is an error, and is there again afterwards", { skip: process.getuid?.() === 0 ? "root may read everything" : false }, async () => {
  const stored = await documented(), files = ["gcp-docs", "feature-docs", "prompt-templates"].map((f) => path.join(dir, "objects", f));
  for (const f of files) chmodSync(f, 0o000);
  try {
    const code = GCP_ICONS[3].code;
    for (const read of [() => listResources(), () => getDoc(code), () => getFeatureDocs(project.id), () => getTemplate(project.id)]) await assert.rejects(read, /EACCES/);
    for (const save of [() => saveFeatureDocs(project.id, { late: { purpose: "x" } }), () => saveTemplate(project.id, { before: "x" }), () => removeCustom("gcp:queue_four")]) await assert.rejects(save, /EACCES/);
  } finally { for (const f of files) chmodSync(f, 0o700); }
  assert.deepEqual(await documented(), stored);
  assert.deepEqual(Object.keys(await getFeatureDocs(project.id)).sort(), ["billing", "login", "search"]);
  assert.equal((await getTemplate(project.id)).beforeSaved, "Our rules");
});

test("Claude hears that the project's own prompt could not be read, and no computer gets a copy without it (#card1655)", { skip: process.getuid?.() === 0 ? "root may read everything" : false }, async () => {
  const told = async () => [JSON.stringify(contextForModel((await projectContext(project.id, null, { list: true }))!)), (await buildBriefing(project.id))!.markdown];
  for (const text of await told()) { assert.match(text, /Our rules/); assert.doesNotMatch(text, /could not be read/); }
  const folder = path.join(dir, "objects", "prompt-templates");
  chmodSync(folder, 0o000);
  try {
    for (const text of await told()) assert.match(text, /prompt could not be read[^"]*phd_work_prompt/);
    await assert.rejects(contextSnapshot(project.id), /prompt could not be read/);
  } finally { chmodSync(folder, 0o700); }
  assert.match(JSON.stringify(await contextSnapshot(project.id)), /Our rules/);
});
