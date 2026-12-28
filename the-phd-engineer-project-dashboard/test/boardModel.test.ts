import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { actorName, cardMatches, dropMove, fullIndex, LANE_STEP, laneCards, placeOver, placeText, withCardMoved, type BoardData } from "../src/components/board/model";
import type { CardInfo } from "../src/lib/store/types";

/*
  Which cards a lane draws, and where a dropped card lands among the ones it does not draw. The board
  itself is rendered for real with esbuild and react-dom/server: what is on it before anyone presses anything.
*/
const root = path.resolve(import.meta.dirname, "..");
const { render, isCurrent } = await (async () => {
  const { build } = await import("esbuild");
  const out = await build({
    stdin: {
      contents: `
        import { createElement } from "react";
        import { renderToStaticMarkup } from "react-dom/server";
        import { StandaloneBoard } from "@/components/board/BoardView";
        export { isCurrent } from "@/components/PageText";
        export const render = (initial) => renderToStaticMarkup(createElement(StandaloneBoard, { initial, back: { href: "/boards", label: "Boards" } }));`,
      resolveDir: root, loader: "tsx", sourcefile: "board-ui.tsx",
    },
    bundle: true, write: false, format: "cjs", platform: "node", jsx: "automatic", logLevel: "silent",
    define: { "process.env.NODE_ENV": '"production"' },
    plugins: [{ name: "stubs", setup(b) {
      b.onResolve({ filter: /^next\/navigation$/ }, () => ({ path: "navigation", namespace: "stub" }));
      b.onLoad({ filter: /.*/, namespace: "stub" }, () => ({ contents: `module.exports = { useSearchParams: () => new URLSearchParams(""), useRouter: () => ({}), usePathname: () => "/boards/b" };`, loader: "js" }));
    } }],
  });
  const dir = mkdtempSync(path.join(os.tmpdir(), "phd-board-"));
  try {
    writeFileSync(path.join(dir, "ui.cjs"), out.outputFiles[0].text);
    return createRequire(import.meta.url)(path.join(dir, "ui.cjs")) as { render(board: BoardData): string } & Pick<typeof import("../src/components/PageText"), "isCurrent">;
  } finally { rmSync(dir, { recursive: true, force: true }); }
})();

const card = (n: number, columnId = "uat"): CardInfo => ({
  id: "c" + n, ref: "card" + n, columnId, appRef: null, title: "Card " + n, tags: [], priority: null, kind: "task",
  position: n, createdAt: "2026-12-01T00:00:00.000Z", updatedAt: "2026-12-01T00:00:00.000Z",
});
const lane = Array.from({ length: 60 }, (_, i) => card(i));
const drawn = lane.slice(0, LANE_STEP);
const board: BoardData = {
  id: "b", projectId: "p", title: "Board", createdAt: "", updatedAt: "",
  columns: [{ id: "todo", boardId: "b", title: "To do", position: 0, color: null, kind: null }, { id: "uat", boardId: "b", title: "UAT", position: 1, color: null, kind: "uat" }],
  cards: [...lane, card(99, "todo")],
};
const order = (b: BoardData) => laneCards(b, "uat").map((c) => c.id);

test("a lane draws its first 50 cards, counts them all and offers the rest", () => {
  assert.equal(LANE_STEP, 50, "the text of the button and the guide say 50");
  const html = render(board);
  assert.match(html, /Card 49</);
  assert.doesNotMatch(html, /Card 50</);
  assert.match(html, />Show 10 more</);
  assert.match(html, /aria-label="UAT, 60 cards"/);
  assert.match(html, /aria-label="To do, 1 card"/);
  assert.match(html, />1 open card</, "a card in UAT is not open work");
  assert.doesNotMatch(render({ ...board, cards: board.cards.slice(10) }), /Show \d+ more/, "50 cards need no button");
});

test("a card takes the place of the card under it, and under the last one the place after it", () => {
  const shown = lane.slice(0, 3), over = (id: string, below = false) => ({ id, laneId: "uat", below });
  assert.equal(placeOver(shown, over("c1"), "c0"), 1, "down in its own lane: c1 moves up");
  assert.equal(placeOver(shown, over("c0"), "c2"), 0, "up in its own lane");
  assert.equal(placeOver(shown, over("c2", true), "c0"), 2, "below the last card of its own lane");
  assert.equal(placeOver(shown, over("c1"), "c1"), 1, "over its own place");
  assert.equal(placeOver(shown, over("c1"), "c99"), 1, "from another lane, before c1");
  assert.equal(placeOver(shown, over("c2"), "c99"), 2);
  assert.equal(placeOver(shown, over("c2", true), "c99"), 3, "a quick hand let go in the free space under the last card");
  assert.equal(placeOver([], over("uat"), "c99"), 0, "a lane that shows no card");
});

test("a card dropped after the last drawn card lands there, not at the end of the lane", () => {
  assert.equal(fullIndex(lane, drawn, 50, "c99"), 50);
  assert.equal(fullIndex(lane, drawn, 3, "c99"), 3);
  assert.equal(fullIndex(lane, drawn, 0, "c99"), 0);
  assert.equal(fullIndex(lane, drawn, 49, "c0"), 49, "a card of the lane itself is not counted");
  assert.equal(fullIndex(lane, [], 0, "c99"), 60, "a lane whose cards are all filtered out");
});

const found = lane.filter((c) => cardMatches(c, { kind: "all", app: "", query: "card 5" })); // 5, 50…59

test("with a filter on, a card lands right after the visible card above it", () => {
  assert.deepEqual(found.map((c) => c.id).slice(0, 2), ["c5", "c50"]);
  assert.equal(fullIndex(lane, found, 1, "c99"), 6, "between c5 and c50 are 44 cards that the person cannot see");
  assert.equal(fullIndex(lane, found, 0, "c99"), 5, "at the top: right before the first visible one");
  assert.equal(fullIndex(lane, found, 11, "c99"), 60);
});

test("a card that is put back in its place is not moved, whatever is hidden around it", () => {
  assert.equal(dropMove(board, found, "c5", "uat", 0), null, "it went behind the 44 hidden cards after it");
  assert.equal(dropMove(board, found, "c50", "uat", 1), null);
  assert.equal(dropMove(board, lane, "c50", "uat", 50), null);
  assert.deepEqual(dropMove(board, found, "c50", "uat", 0), { cardId: "c50", laneId: "uat", at: 5 });
  assert.deepEqual(dropMove(board, found, "c5", "uat", 1), { cardId: "c5", laneId: "uat", at: 50 }, "after c50, which moves up by one");
  assert.deepEqual(dropMove(board, found, "c99", "uat", 1), { cardId: "c99", laneId: "uat", at: 6 }, "the same place in another lane is a move");
});

test("the last place is sent as the end: as a number the server reads the whole lane to find it", () => {
  assert.deepEqual(dropMove(board, lane, "c7", "uat", 59), { cardId: "c7", laneId: "uat", at: "end" });
  assert.deepEqual(dropMove(board, [], "c7", "todo", 0), { cardId: "c7", laneId: "todo", at: "end" }, "no card of the lane passes the filter");
  assert.deepEqual(dropMove(board, lane, "c99", "uat", 50), { cardId: "c99", laneId: "uat", at: 50 }, "after the last drawn card of a longer lane");
});

test("a place is named among the cards that are shown, the one in the hand among them", () => {
  assert.equal(placeText(lane.slice(0, 8), "c2", 2, "To do"), "Place 3 of 8 in To do.");
  assert.equal(placeText(lane.slice(0, 8), "c99", 8, "To do"), "Place 9 of 9 in To do.", "it comes from another lane, which it does not lie in yet");
  assert.equal(placeText([], "c99", 0, "Testing"), "Place 1 of 1 in Testing.");
  assert.equal(placeText(found, "c50", 1, "UAT"), "Place 2 of 11 in UAT.", "with a search on: 11 of the 60 cards are shown");
});

test("the screen shows a moved card in its new lane and place at once", () => {
  const after = withCardMoved(board, "c99", "uat", 50);
  assert.equal(order(after)[50], "c99");
  assert.equal(order(after).length, 61);
  assert.equal(laneCards(after, "todo").length, 0);
  assert.equal(after.cards.length, board.cards.length);
});

test("a text saved here is the newest one until the list names a later version", () => {
  const opened = { listed: "2026-12-01T10:00:00.000Z", updatedAt: "2026-12-01T10:00:00.000Z" };
  const saved = { listed: "2026-12-01T10:05:00.000Z", updatedAt: "2026-12-01T10:05:00.000Z" };
  assert.equal(isCurrent(undefined, opened.listed), false);
  assert.equal(isCurrent(opened, "2026-12-01T10:00:00.000Z"), true);
  assert.equal(isCurrent(opened, "2026-12-01T10:05:00.000Z"), false, "someone changed the card: ask for its text");
  assert.equal(isCurrent(saved, "2026-12-01T10:00:00.000Z"), true, "the board has not been read since the save");
  assert.equal(isCurrent({ listed: "2026-12-01T10:05:00.000Z", updatedAt: "2026-12-01T10:04:59.900Z" }, "2026-12-01T10:05:00.000Z"), true, "asked for once, whatever the clock of the server that saved it said");
});

test("a page says Claude and You, never the word the server keeps for them", () => {
  assert.deepEqual(["ai", "claude", "you", "Mia Member"].map((by) => actorName(by, undefined)), ["Claude", "Claude", "You", "Mia Member"]);
  // With more than one person in the workspace, "you" is somebody else when the answer names them (#card1676).
  assert.deepEqual([actorName("you", "Mia Member"), actorName("you", null), actorName("you", null, "a person"), actorName("ai", null)], ["Mia Member", "A person", "a person", "Claude"]);
  // Memory showed "ai" below each entry of Claude. The author of a commit or a pull request is a name already.
  const files = readdirSync(path.join(root, "src"), { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".tsx") && !f.endsWith("GitTab.tsx"));
  assert.deepEqual(files.filter((f) => /\{\w+\.(?:author|by|actor|deletedBy)\}/.test(readFileSync(path.join(root, "src", f), "utf8"))), []);
});

test("a long app name or tag breaks inside its card, as in every list", () => {
  const styles = readFileSync(path.join(root, "src/app/globals.css"), "utf8");
  for (const line of ["row-meta", "card-meta"]) assert.match(styles, new RegExp(`^\\.${line} \\{[^}]*overflow-wrap: anywhere`, "m"), line);
  // On a phone a long name lay over the word Feedback in the history of a card (#card1676).
  assert.match(styles, /^\.history-head \{[^}]*flex-wrap: wrap/m);
});
