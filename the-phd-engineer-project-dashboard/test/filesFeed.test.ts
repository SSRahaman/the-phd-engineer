import { test } from "node:test";
import assert from "node:assert/strict";
import { filesFeed, type Ask } from "../src/components/files/filesFeed";
import { RETURN_GAP_MS } from "../src/lib/liveConnection";
import { isUnused, type FileInfoList, type FilePlaces, type ListedFile } from "../src/lib/fileList";

/*
  When the Files page asks, and what it says while it does not know (#card1368). The list comes first and
  where the files are used comes later, so between the two there is a time in which "not used" would be a guess.
*/

const file = (id: string, projectId: string | null = "p1"): ListedFile => ({ id, kind: "attachment", name: id, contentType: "image/png", size: 1, projectId, url: "/api/uploads/" + id, source: "paste", uploadedBy: "you", createdAt: "2026-01-01T00:00:00.000Z", sessionId: null });
const asset = (id: string): ListedFile => ({ ...file(id), kind: "asset" });
const listOf = (...files: ListedFile[]): FileInfoList => ({ files, projects: [{ id: "p1", name: "Shop", brandColor: null }], retentionDays: 30 });
const usedIn = (ids: string[], added = 0): FilePlaces => ({ places: Object.fromEntries(ids.map((id) => [id, [{ type: "card" as const, id: "c1", label: "#card1 Login", projectId: "p1" }]])), titles: {}, added });

/** A server that answers when the test says so. */
function server() {
  const lists: Array<(l: FileInfoList | null) => void> = [], searches: Array<{ pasted: boolean; end(p: FilePlaces | null): void }> = [];
  const ask: Ask = { list: () => new Promise((done) => lists.push(done)), places: (pasted) => new Promise((end) => searches.push({ pasted, end })) };
  const feed = filesFeed(ask);
  const settle = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)); };
  const says = () => Object.fromEntries((feed.state().files ?? []).map((f) => [f.id, f.usedIn === undefined ? "not known" : isUnused(f) ? "not used" : "used"]));
  return {
    feed, lists, searches, says,
    async list(...files: ListedFile[]) { lists.shift()!(listOf(...files)); await settle(); },
    async found(...ids: string[]) { searches.shift()!.end(usedIn(ids)); await settle(); },
    async answer(p: FilePlaces | null) { searches.shift()!.end(p); await settle(); },
  };
}

test("the names are there while the search runs, and nothing is called unused before it has ended", async () => {
  const s = server();
  s.feed.open();
  assert.equal(s.searches.length, 0, "the list goes first: the search would slow it down");
  await s.list(file("a"), file("b"), asset("logo"));
  assert.deepEqual(s.says(), { a: "not known", b: "not known", logo: "used" }, "an asset is never judged");
  assert.equal(s.feed.state().looking, true);
  await s.found("a");
  assert.deepEqual(s.says(), { a: "used", b: "not used", logo: "used" });
  assert.equal(s.feed.state().looking, false);
  assert.equal(s.lists.length + s.searches.length, 0, "nothing more is asked");
});

test("a search speaks only for the files that were in the list when it was asked for", async () => {
  const s = server();
  s.feed.open();
  await s.list(file("a"));
  void s.feed.read();                      // someone added a file meanwhile
  await s.list(file("a"), file("new"));
  assert.equal(s.searches.length, 1, "one search at a time");
  await s.found("a");
  assert.deepEqual(s.says(), { a: "used", new: "not known" }, "its text may have been saved behind the search's back");
  assert.equal(s.feed.state().looking, true, "it is looked up now");
  await s.found("a");
  assert.deepEqual(s.says(), { a: "used", new: "not used" });
});

test("a file that left the list and came back is looked up again", async () => {
  // A picture from Claude Code has its id from its content: deleted and pasted once more, it is the same id in a new text.
  const s = server();
  s.feed.open();
  await s.list(file("a"), file("b"), file("c"));
  void s.feed.read(); await s.list(file("a"), file("c"));
  void s.feed.read(); await s.list(file("a"), file("b"), file("c"));
  await s.found();
  assert.deepEqual(s.says(), { a: "not used", b: "not known", c: "not used" }, "it was away while the search ran");
  await s.found();
  void s.feed.read(); await s.list(file("a"), file("b"));
  void s.feed.read(); await s.list(file("a"), file("b"), file("c"));
  assert.deepEqual(s.says(), { a: "not used", b: "not used", c: "not known" }, "it was away after the search");
  assert.equal(s.searches.length, 1);
});

test("a change to the list alone does not search again, and what was known stays while another search runs", async () => {
  const s = server();
  s.feed.open();
  await s.list(file("a"), file("b"), file("c"));
  await s.found("a");
  void s.feed.read();                      // c was deleted
  await s.list(file("a"), file("b"));
  assert.equal(s.searches.length, 0);
  assert.deepEqual(s.says(), { a: "used", b: "not used" });
  void s.feed.read(true);                  // what the page says is out of date
  await s.list(file("a"), file("b"));
  assert.deepEqual(s.says(), { a: "used", b: "not used" });
  void s.feed.read(true); void s.feed.read(true);
  assert.equal(s.searches.length, 1);
  s.lists.shift(); await s.list(file("a"), file("b"));
  await s.found("a", "b");
  assert.deepEqual(s.says(), { a: "used", b: "used" });
  assert.equal(s.searches.length, 1, "asked twice while it ran, searched once more");
  await s.found("a", "b");
  assert.equal(s.searches.length, 0);
});

test("coming back reads the list, and searches again at most every 30 seconds", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  const s = server();
  s.feed.open();
  await s.list(file("a"));
  void s.feed.back();                      // with live updates on, the first connection says "read again" at once
  await s.list(file("a"));
  await s.found("a");
  assert.equal(s.searches.length, 0, "opening the page costs one search, not two");
  t.mock.timers.tick(RETURN_GAP_MS - 1);
  void s.feed.back();
  await s.list(file("a"));
  assert.equal(s.searches.length, 0);
  t.mock.timers.tick(1);
  void s.feed.back();
  await s.list(file("a"));
  assert.equal(s.searches.length, 1);
});

test("a search that fails leaves the list, says so and can be tried again", async () => {
  const s = server();
  s.feed.open();
  await s.list(file("a"));
  await s.answer(null);
  assert.deepEqual([s.says(), s.feed.state().looking, s.feed.state().lookFailed], [{ a: "not known" }, false, true]);
  assert.equal(s.searches.length, 0, "it is not repeated by itself");
  void s.feed.retry();
  assert.deepEqual([s.feed.state().looking, s.feed.state().lookFailed], [true, false]);
  await s.found();
  assert.deepEqual(s.says(), { a: "not used" });
});

test("a list that fails is said once and does not take away what is shown; a slow older one never wins", async () => {
  const s = server();
  s.feed.open();
  s.lists.shift()!(null); await new Promise((r) => setImmediate(r));
  assert.deepEqual([s.feed.state().files, s.feed.state().listFailed], [null, true]);
  void s.feed.read();
  assert.equal(s.feed.state().listFailed, false, "loading again");
  await s.list(file("a"));
  assert.equal(s.searches.length, 1, "the search that was owed since the page opened");
  await s.found();
  void s.feed.read(); void s.feed.read();
  const [older, newer] = s.lists.splice(0);
  newer(listOf(file("a"), file("b"))); older(listOf(file("a"))); await new Promise((r) => setImmediate(r));
  assert.deepEqual(Object.keys(s.says()), ["a", "b"]);
  await s.found();
  void s.feed.read(); s.lists.shift()!(null); await new Promise((r) => setImmediate(r));
  assert.deepEqual(s.says(), { a: "not used", b: "not used" });
});

test("without a pasted file nothing is said to be looked up; files that turn up are listed and looked up", async () => {
  const s = server();
  s.feed.open();
  await s.list(asset("logo"));
  assert.equal(s.searches[0].pasted, false);
  assert.equal(s.feed.state().looking, false);
  await s.answer(usedIn([], 2));
  await s.list(asset("logo"), file("old1"), file("old2"));
  assert.deepEqual([s.says(), s.searches[0].pasted], [{ logo: "used", old1: "not known", old2: "not known" }, true]);
  await s.found("old1");
  assert.deepEqual(s.says(), { logo: "used", old1: "used", old2: "not used" });
});

test("a paste that is filed nowhere is under its project as soon as that is known", async () => {
  const s = server();
  s.feed.open();
  await s.list(file("a", null));
  await s.found("a");
  assert.deepEqual(s.feed.state().files!.map((f) => [f.projectId, f.projectName]), [["p1", "Shop"]]);
});

test("after the reader has left nothing more is asked", async () => {
  const s = server();
  const leave = s.feed.open();
  leave();
  await s.list(file("a"));
  assert.equal(s.searches.length, 0);
  const again = s.feed.open();             // React opens twice in development
  await s.list(file("a"));
  void s.feed.read(true);
  again();
  await s.found();
  assert.equal(s.searches.length, 0);
});
