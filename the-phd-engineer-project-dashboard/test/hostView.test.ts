/*
  The rules of the Machine screen, as pure functions (src/lib/host/view.ts), and who is offered
  the screen in the navigation (src/components/shell/navVisible.ts).

  No browser is used: every rule the screen follows is a function here.
*/
import assert from "node:assert/strict";
import test from "node:test";
import {
  DANGER_AT, POLL_MS, START, WARN_AT, arrive, claudeRows, duration, historySpan, isHostAnswer, keepsAsking, levelOf, levelWord,
  loadLevel, networkPorts, refusalFor, share, sparkPoints, systemName, worst, type ViewState,
} from "../src/lib/host/view";
import type { HostAnswer, HostPoint, HostPort, HostSnapshot } from "../src/lib/host/types";
import { navVisible } from "../src/components/shell/navVisible";

const snapshot = (over: Partial<HostSnapshot> = {}): HostSnapshot => ({
  at: "2026-12-16T10:00:00.000Z",
  machine: { hostname: "mini", platform: "darwin", release: "24.1.0", arch: "arm64", cores: 8, uptimeSec: 90_000 },
  cpu: { load: [1.2, 1.0, 0.8], percent: 12 },
  memory: { totalBytes: 16e9, usedBytes: 8e9, availableBytes: 8e9 },
  disks: [], programs: [], programCount: 0, ports: [], claude: [], history: [], unavailable: [],
  ...over,
});
const answer = (over: Partial<HostSnapshot> = {}): HostAnswer => ({ available: true, snapshot: snapshot(over), sessions: {} });

test("a share is a whole percentage from 0 to 100, and nothing when there is nothing to divide by", () => {
  assert.equal(share(8e9, 16e9), 50);
  assert.equal(share(1, 3), 33);
  assert.equal(share(0, 10), 0);
  assert.equal(share(20, 10), 100, "more than the whole is shown as full, not as 200%");
  assert.equal(share(-5, 10), 0);
  assert.equal(share(5, 0), null);
  assert.equal(share(5, -1), null);
  assert.equal(share(Number.NaN, 10), null);
  assert.equal(share(5, Number.POSITIVE_INFINITY), null);
});

test("a figure is high from 75 and very high from 90; one that could not be read is not an alarm", () => {
  assert.equal(WARN_AT, 75); assert.equal(DANGER_AT, 90);
  assert.equal(levelOf(74), "ok");
  assert.equal(levelOf(75), "warn");
  assert.equal(levelOf(89), "warn");
  assert.equal(levelOf(90), "danger");
  assert.equal(levelOf(100), "danger");
  assert.equal(levelOf(null), "ok");
  assert.equal(levelOf(Number.NaN), "ok");
  assert.equal(levelWord("ok"), null);
  assert.equal(levelWord("warn"), "High");
  assert.equal(levelWord("danger"), "Very high");
});

test("the load is judged per core: the same load is idle on a large machine and a queue on a small one", () => {
  assert.equal(loadLevel(6, 16), "ok");
  assert.equal(loadLevel(6, 4), "warn");
  assert.equal(loadLevel(4, 4), "warn", "one waiting program per core is full");
  assert.equal(loadLevel(3.9, 4), "ok");
  assert.equal(loadLevel(8, 4), "danger", "two per core is behind");
  assert.equal(loadLevel(7.9, 4), "warn");
  assert.equal(loadLevel(1, 0), "ok", "no core count is no verdict");
  assert.equal(loadLevel(Number.NaN, 4), "ok");
  // The processor is called busy when either of its two figures says so.
  assert.equal(worst("ok", "ok"), "ok");
  assert.equal(worst("ok", "warn"), "warn");
  assert.equal(worst("warn", "ok"), "warn");
  assert.equal(worst("warn", "danger"), "danger");
  assert.equal(worst("danger", "ok"), "danger");
});

test("a length of time is said in at most two units", () => {
  assert.equal(duration(0), "0 s");
  assert.equal(duration(45), "45 s");
  assert.equal(duration(59.9), "59 s");
  assert.equal(duration(60), "1 min");
  assert.equal(duration(12 * 60 + 30), "12 min");
  assert.equal(duration(3600), "1 h");
  assert.equal(duration(5 * 3600 + 12 * 60), "5 h 12 min");
  assert.equal(duration(24 * 3600), "1 d");
  assert.equal(duration(3 * 86400 + 4 * 3600 + 59 * 60), "3 d 4 h");
  assert.equal(duration(null), "an unknown time");
  assert.equal(duration(-5), "an unknown time");
  assert.equal(duration(Number.NaN), "an unknown time");
});

test("the system is named in the words people use", () => {
  assert.equal(systemName("darwin"), "macOS");
  assert.equal(systemName("linux"), "Linux");
  assert.equal(systemName("freebsd"), "freebsd");
});

test("a small chart: evenly spaced, the top value at the top edge, unreadable values left out", () => {
  // 0, 50 and 100 percent in a box 100 wide and 20 high, with 100 at the top.
  assert.equal(sparkPoints([0, 50, 100], 100, 20, 100), "0,20 50,10 100,0");
  // A percentage is drawn against 100 even when every value is small: 10% is near the bottom.
  assert.equal(sparkPoints([10, 10], 100, 20, 100), "0,18 100,18");
  // Without a top, the largest value is the top.
  assert.equal(sparkPoints([1, 2, 4], 100, 20), "0,15 50,10 100,0");
  // A line of zeros sits on the bottom edge and does not divide by zero.
  assert.equal(sparkPoints([0, 0, 0], 100, 20), "0,20 50,20 100,20");
  // The first point of the history has no processor figure: it is left out, the others keep their place.
  assert.equal(sparkPoints([null, 50, 100], 100, 20, 100), "50,10 100,0");
  // A value above the top raises the top instead of leaving the box.
  assert.equal(sparkPoints([50, 200], 100, 20, 100), "0,15 100,0");
  // A negative value is drawn as zero.
  assert.equal(sparkPoints([-5, 10], 100, 20, 10), "0,20 100,0");
  // Fewer than two readable values is no line.
  assert.equal(sparkPoints([], 100, 20), "");
  assert.equal(sparkPoints([5], 100, 20), "");
  assert.equal(sparkPoints([null, 5, null], 100, 20), "");
});

test("the history's span is the time between its first and last point", () => {
  const p = (at: number): HostPoint => ({ at, load: 1, cpu: 1, mem: 1, claude: 0 });
  assert.equal(historySpan([]), null);
  assert.equal(historySpan([p(0)]), null);
  assert.equal(historySpan([p(1_000_000), p(1_000_000 + 30 * 60_000)]), "30 min");
  assert.equal(historySpan([p(0), p(30_000), p(2 * 3600_000)]), "2 h");
});

test("only ports another device can reach are counted as open to the network", () => {
  const port = (n: number, reach: HostPort["reach"]): HostPort => ({ port: n, reach, pid: n, name: "x", label: null });
  const open = networkPorts([port(3000, "machine"), port(8000, "network"), port(5432, "machine"), port(22, "network")]);
  assert.deepEqual(open.map((p) => p.port), [8000, 22]);
  assert.deepEqual(networkPorts([port(3000, "machine")]), []);
});

test("each Claude program gets the session linked to its own process id, or none", () => {
  const claude = [
    { pid: 101, cpu: 3, rssBytes: 1, elapsedSec: 10, folder: "~/frappe-bench" },
    { pid: 202, cpu: 0, rssBytes: 1, elapsedSec: 20, folder: "~/other" },
  ];
  const link = { id: "s1", title: "Fix the invoice report", status: "active" as const, lastActivityAt: "2026-12-16T09:59:00.000Z" };
  const rows = claudeRows({ claude }, { "101": link });
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0].session, link);
  assert.equal(rows[0].folder, "~/frappe-bench");
  assert.equal(rows[1].session, null);
  // A process id is looked up as an own key only: one called like a built-in property finds nothing.
  const odd = claudeRows({ claude: [{ pid: 0, cpu: 0, rssBytes: 0, elapsedSec: null, folder: null }] }, Object.create({ "0": link }) as Record<string, typeof link>);
  assert.equal(odd[0].session, null);
});

test("a body that is not the route's answer is not drawn as a machine", () => {
  assert.equal(isHostAnswer(answer()), true);
  assert.equal(isHostAnswer({ available: false, reason: "sign-in", message: "Turn it on." }), true);
  assert.equal(isHostAnswer({ available: false, reason: "platform", message: "Not here." }), true);
  // What a tunnel or a sign-in wall can send back with a 200:
  assert.equal(isHostAnswer(null), false);
  assert.equal(isHostAnswer("<html>"), false);
  assert.equal(isHostAnswer([]), false);
  assert.equal(isHostAnswer({}), false);
  assert.equal(isHostAnswer({ error: "bad gateway" }), false);
  assert.equal(isHostAnswer({ available: true }), false);
  assert.equal(isHostAnswer({ available: true, snapshot: {}, sessions: {} }), false);
  assert.equal(isHostAnswer({ available: true, snapshot: snapshot(), sessions: null }), false);
  assert.equal(isHostAnswer({ available: true, snapshot: { ...snapshot(), ports: "none" }, sessions: {} }), false);
  assert.equal(isHostAnswer({ available: false, reason: "other", message: "x" }), false);
  assert.equal(isHostAnswer({ available: false, reason: "sign-in" }), false);
  assert.equal(isHostAnswer({ available: "yes", snapshot: snapshot(), sessions: {} }), false);
});

test("a refusal says why in the screen's words: not signed in, or not an admin", () => {
  assert.match(refusalFor(401).title, /Sign in/);
  assert.match(refusalFor(403).title, /admin/);
  assert.notEqual(refusalFor(401).title, refusalFor(403).title);
});

test("an answer replaces what was on screen and clears an earlier failure or refusal", () => {
  const first = arrive(START, { kind: "answer", answer: answer() });
  assert.equal(first.failed, false); assert.equal(first.refusal, null); assert.ok(first.answer?.available);
  const afterRefusal = arrive(arrive(first, { kind: "refused", status: 401 }), { kind: "answer", answer: answer() });
  assert.equal(afterRefusal.refusal, null); assert.ok(afterRefusal.answer);
  const afterFailure = arrive(arrive(first, { kind: "failed" }), { kind: "answer", answer: answer({ programCount: 7 }) });
  assert.equal(afterFailure.failed, false);
  assert.equal(afterFailure.answer?.available && afterFailure.answer.snapshot.programCount, 7);
});

test("a failed request keeps the last reading on screen and says it is old", () => {
  const shown = arrive(START, { kind: "answer", answer: answer({ programCount: 42 }) });
  const after = arrive(shown, { kind: "failed" });
  assert.equal(after.failed, true);
  assert.equal(after.answer, shown.answer, "the same reading, untouched");
  assert.equal(after.refusal, null);
  // A failure before anything arrived leaves nothing to show, and says so.
  const cold = arrive(START, { kind: "failed" });
  assert.equal(cold.answer, null); assert.equal(cold.failed, true);
});

test("a refusal clears the reading: a signed-out phone must not keep showing the machine", () => {
  const shown = arrive(START, { kind: "answer", answer: answer({ programCount: 42 }) });
  for (const status of [401, 403]) {
    const after = arrive(shown, { kind: "refused", status });
    assert.equal(after.answer, null, `the reading is gone after a ${status}`);
    assert.ok(after.refusal);
    assert.equal(after.failed, false);
    // A request that fails afterwards does not bring the old reading back.
    assert.equal(arrive(after, { kind: "failed" }).answer, null);
  }
});

test("the timer stops after a refusal and after 'no machine view here', and runs otherwise", () => {
  assert.equal(POLL_MS, 5000);
  assert.equal(keepsAsking(START), true, "before the first answer");
  assert.equal(keepsAsking(arrive(START, { kind: "answer", answer: answer() })), true);
  assert.equal(keepsAsking(arrive(START, { kind: "failed" })), true, "a failed request is tried again");
  assert.equal(keepsAsking(arrive(START, { kind: "refused", status: 403 })), false);
  assert.equal(keepsAsking(arrive(START, { kind: "refused", status: 401 })), false);
  const none: ViewState = arrive(START, { kind: "answer", answer: { available: false, reason: "sign-in", message: "Turn it on." } });
  assert.equal(keepsAsking(none), false);
});

test("the Machine entry is offered only where the server has a machine view; Access only with sign-in", () => {
  const machine = { machineOnly: true };
  const access = { authOnly: true };
  const plain = {};
  assert.equal(navVisible(machine, { authRequired: true, machine: true }), true);
  assert.equal(navVisible(machine, { authRequired: true, machine: false }), false, "signed in, but on Cloud Run");
  assert.equal(navVisible(machine, { authRequired: false, machine: false }), false, "no sign-in: the entry would lead to a refusal");
  assert.equal(navVisible(access, { authRequired: true, machine: false }), true);
  assert.equal(navVisible(access, { authRequired: false, machine: false }), false);
  assert.equal(navVisible(plain, { authRequired: false, machine: false }), true);
  assert.equal(navVisible({ authOnly: true, machineOnly: true }, { authRequired: true, machine: false }), false, "both conditions must hold");
  assert.equal(navVisible({ authOnly: true, machineOnly: true }, { authRequired: false, machine: true }), false);
});
