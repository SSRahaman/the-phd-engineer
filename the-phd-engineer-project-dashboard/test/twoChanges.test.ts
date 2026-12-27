import { mock, test } from "node:test";
import assert from "node:assert/strict";
import { BACKENDS, dashboard } from "./claudeCalls";
import type { Principal } from "../src/lib/auth/principal";

/*
  Two people, or two commands on one computer, change the same document in the same moment. Both changes have to
  be there afterwards (#card1566). On the memory store and on Firestore's rules.

  >>> WHY no two real requests at once: which one is faster changes from run to run. Here the other change happens
  exactly where it hurts, between the read and the write of the first one.
*/
const { getDocStore, getObjectStore } = await import("../src/lib/store");
const { CLAUDE_SESSIONS, DEVICES, SETTINGS, claudeParts } = await import("../src/lib/store/collections");
const { getDevice, linkDevicePath, patchDevice, registerDevice, removeDevice } = await import("../src/lib/devices");
const { getFileSettings, saveFileSettings } = await import("../src/lib/attachments");
const { applySync, forgetSession, listTurns, rawTranscript } = await import("../src/lib/claude/sync");
const { localPrincipal } = await import("../src/lib/auth/principal");

/** `other` happens while `change` is under way: `change` has read what is stored, and its first write to `coll` waits for it. */
async function meanwhile<T>(coll: string, other: () => Promise<unknown>, change: () => Promise<T>): Promise<T> {
  const docs = await getDocStore();
  let happened = false;
  const held = (["set", "create", "patch"] as const).map((method) => {
    const real = (docs[method] as (...a: unknown[]) => Promise<unknown>).bind(docs);
    return mock.method(docs, method, (async (...a: unknown[]) => {
      if (a[0] === coll && !happened) { happened = true; await other(); }
      return real(...a);
    }) as never);
  });
  try { return await change(); }
  finally { held.forEach((m) => m.mock.restore()); assert.ok(happened, `nothing was written to ${coll}`); }
}

const MAC = "dev-made-up-mac";
const person = (name: string) => ({ kind: "token", userId: "u_" + name, name, email: null, role: "member", scopes: ["read", "write"], tokenId: "tok_" + name, deviceId: null }) as unknown as Principal;
const report = (more = {}, who = localPrincipal()) => registerDevice({ id: MAC, name: "Studio", agentVersion: "0.3.6", ...more }, who);
const paths = async () => (await getDevice(MAC))?.paths;

for (const backend of BACKENDS) {
  test(`${backend}: a folder that is linked while the computer reports itself stays linked`, async () => {
    const { project } = await dashboard(backend);
    await report({ agentVersion: "0.3.5" });
    await meanwhile(DEVICES, () => linkDevicePath(MAC, project.id, "/work/atlas"), () => report());
    assert.deepEqual([await paths(), (await getDevice(MAC))?.agentVersion], [{ [project.id]: "/work/atlas" }, "0.3.6"]);
  });

  test(`${backend}: two folders linked in the same moment are both linked, and one is taken off while another is added`, async () => {
    await dashboard(backend);
    // As the release before this one stored a computer.
    await (await getDocStore()).set(DEVICES, MAC, { name: "Studio", hostname: null, platform: null, userId: null, tokenId: null, agentVersion: "0.3.5", createdAt: "2026-12-01T00:00:00.000Z", lastSeenAt: "2026-12-01T00:00:00.000Z", paths: {} });
    await meanwhile(DEVICES, () => linkDevicePath(MAC, "one", "/work/one"), () => linkDevicePath(MAC, "two", "/work/two"));
    assert.deepEqual(await paths(), { one: "/work/one", two: "/work/two" });
    await meanwhile(DEVICES, () => linkDevicePath(MAC, "one", null), () => linkDevicePath(MAC, "three", "/work/three"));
    assert.deepEqual(await paths(), { two: "/work/two", three: "/work/three" });
    await meanwhile(DEVICES, () => patchDevice(MAC, { paths: { two: "/moved/two" } }), () => linkDevicePath(MAC, "four", "/work/four"));
    assert.deepEqual(await paths(), { two: "/moved/two", four: "/work/four" });
  });

  test(`${backend}: twelve sessions report one computer at once and link a folder each, and none is refused`, async () => {
    await dashboard(backend);
    const all = Array.from({ length: 12 }, (_, i) => String(i));
    assert.deepEqual((await Promise.all(all.map(() => report()))).filter((answer) => "error" in answer), []);
    await Promise.all(all.map((i) => linkDevicePath(MAC, i, `/work/${i}`)));
    assert.equal(Object.keys((await paths())!).length, 12);
  });

  test(`${backend}: a computer that is removed while it reports itself stays removed`, async () => {
    await dashboard(backend);
    await report();
    const answer = await meanwhile(DEVICES, () => removeDevice(MAC), () => report());
    assert.deepEqual(["error" in answer && answer.status, await getDevice(MAC)], [404, null]);
    assert.ok(!("error" in (await report())), "asked again, it is a new computer");
  });

  test(`${backend}: the first person to register a computer keeps it, also in the same moment`, async () => {
    await dashboard(backend);
    const late = await meanwhile(DEVICES, () => report({}, person("ann")), () => report({}, person("ben")));
    assert.deepEqual(["error" in late && late.status, (await getDevice(MAC))?.userId], [403, "u_ann"]);
  });

  test(`${backend}: two people change one of the two numbers of the file settings each`, async () => {
    await dashboard(backend);
    for (const [bin, unused] of [[90, 7], [60, 14]]) {
      const saved = await meanwhile(SETTINGS, () => saveFileSettings({ binRetentionDays: bin }), () => saveFileSettings({ attachmentRetentionDays: unused }));
      assert.deepEqual([saved, await getFileSettings()], Array(2).fill({ attachmentRetentionDays: unused, binRetentionDays: bin }));
    }
  });

  test(`${backend}: a conversation that is removed while its next piece arrives does not come back as half a copy`, async () => {
    const { project } = await dashboard(backend);
    const session = `made-up-session-${backend}`, docs = await getDocStore();
    const piece = (text: string) => JSON.stringify({ type: "user", timestamp: "2026-12-01T10:00:00Z", message: { role: "user", content: text } }) + "\n";
    const send = (offset: number, chunk: string) => applySync({ deviceId: MAC, sessionId: session, projectId: project.id, offset, chunk }, localPrincipal());
    const [one, two, three] = ["one", "two", "three"].map(piece);
    await report();
    assert.ok((await send(0, one)).ok);
    const stored = async () => [
      !!await docs.get(CLAUDE_SESSIONS, session), (await docs.query(claudeParts(session))).length,
      (await listTurns(session)).length, (await getObjectStore().list(`claude/sessions/${session}/`)).length,
    ];
    assert.deepEqual(await stored(), [true, 1, 1, 1]);
    // Removed when the piece is stored and only the session is left to change, and removed before the piece is noted down.
    for (const coll of [CLAUDE_SESSIONS, claudeParts(session)]) {
      const answer = await meanwhile(coll, () => forgetSession(session), () => send(one.length, two));
      assert.deepEqual(answer, { ok: false, status: 409, expectedOffset: 0 }, "as if it had been removed a moment earlier: the computer begins again");
      assert.deepEqual(await stored(), [false, 0, 0, 0], "nothing of the piece is left");
      assert.ok((await send(0, one)).ok);
    }
    assert.ok((await send(one.length, two)).ok && (await send((one + two).length, three)).ok);
    assert.equal(await rawTranscript(session), one + two + three);
  });
}
