import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { publish, type LiveArea } from "../live";
import { getDocStore, getStore } from "../store";
import { MCP_CALLS } from "../store/collections";
import type { AddedKind } from "../store/types";
import { ToolError, toolText, type McpDeps, type ToolAnswer } from "./rpc";

/**
 * A call that adds something counts once, however often it arrives (#card1408).
 *
 * >>> WHY: an answer can get lost on the way. Claude reads that the dashboard cannot be reached, sends the
 * call again, and the board had two cards. The copies can reach two servers at the same moment, so a
 * document in the database says who is first: only one `create` of an id succeeds.
 *
 * What the same call gets when it comes again:
 *
 *   the first one has answered      its answer, and a sentence that says so
 *   the first one was refused       a real attempt
 *   the first one broke off         a real attempt. A copy that was waiting for it: its answer, that it may be stored or not
 *   the first one is still running  its answer, or after WAIT_MS that it is still being carried out
 *   it never finished               once: that it may be stored or not, and where to look. Then a real attempt
 *   what it added is deleted        a real attempt
 *   COUNTS_ONCE_MS are over         a real attempt
 *
 * >>> RULE: for a tool that ADDS and for no other (`McpTool.adds`). "Set A, set B, set A" must end with A,
 * and there the third call is the same as the first.
 */

/** Checked here and not left to `expireAt`: Firestore deletes an expired document hours or days later. */
export const COUNTS_ONCE_MS = 10 * 60_000;
/** How long a repeat waits for the first call. An adding call takes seconds, also on a server that has just started. */
export const WAIT_MS = 20_000;
/** A call that runs longer than this has lost its server. `phd mcp` stops waiting for an answer after the same time. */
export const LOST_MS = 2 * 60_000;

interface Call {
  /** The run that holds this call. Only it may write its result, and of two runs that want it one gets it (`DocStore.patch`). */
  revision: string;
  /** "free": it was refused, and nothing is stored. "broke": it broke off or was given up, and nobody knows. */
  state: "running" | "done" | "free" | "broke";
  /** When that run began. */
  at: string;
  text: string | null;
  made: { kind: AddedKind; id: string } | null;
  expireAt: string;
}

/** The same value written the same way, whatever the order of its fields. */
const inOrder = (v: unknown): unknown =>
  Array.isArray(v) ? v.map(inOrder)
    : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, inOrder(x)]))
      : v;
const callId = (signIn: string, tool: string, args: unknown): string =>
  createHash("sha256").update(JSON.stringify([signIn, tool, inOrder(args)])).digest("hex");

/** phd_card_feedback answers `{ ok, feedback }`, every other adding tool with the thing it added. */
function madeId(result: unknown): string | null {
  const made = (result as { feedback?: unknown } | null)?.feedback ?? result;
  const id = (made as { id?: unknown } | null)?.id;
  return typeof id === "string" ? id : null;
}

/** What changes for the dashboard's readers when a thing of each kind is added (lib/live.ts). */
const AREA_OF: Record<AddedKind, LiveArea> = {
  project: "projects", board: "boards", card: "cards", feedback: "cards", log: "log", sop: "sop", memory: "memory",
  roadmap: "roadmap", doc: "docs", folder: "assets", drive: "drive", connection: "projects",
};

function ago(ms: number): string {
  const s = Math.round(ms / 1000);
  return s < 2 ? "a moment ago" : s < 120 ? `${s} seconds ago` : `${Math.round(s / 60)} minutes ago`;
}

/** The service for one sign-in: another person or another computer that sends the same words means its own thing. */
export function onceFor(signIn: string): NonNullable<McpDeps["once"]> {
  return async function once(tool, args): Promise<ToolAnswer> {
    const docs = await getDocStore();
    const id = callId(signIn, tool.name, args), me = randomUUID(), arrived = Date.now();
    const { kind, look } = tool.adds!;
    const held = (): Call => {
      const now = Date.now();
      return { revision: me, state: "running", at: new Date(now).toISOString(), text: null, made: null, expireAt: new Date(now + COUNTS_ONCE_MS).toISOString() };
    };

    // A call that broke may have stored its thing all the same, and only a write that worked says so. Claude is
    // sent to look, and every server answers a search from what it holds until it hears of a change.
    const mayBeThere = () => publish({ area: AREA_OF[kind], action: "create", projectId: null, entityId: null, by: null });

    const carryOut = async (): Promise<ToolAnswer> => {
      try {
        const result = await tool.run(args), text = toolText(result), made = madeId(result);
        // It is added by now. This answer goes out, also when the result cannot be kept for a repeat.
        await docs.patch(MCP_CALLS, id, { state: "done", text, made: made && { kind, id: made } }, me)
          .catch((e) => console.error(`[mcp] the result of ${tool.name} was not kept:`, e));
        return { text };
      } catch (e) {
        const refused = e instanceof ToolError;
        await docs.patch(MCP_CALLS, id, { state: refused ? "free" : "broke" }, me).catch(() => {});
        if (!refused) mayBeThere();
        throw e;
      }
    };

    if (await docs.create(MCP_CALLS, id, { ...held() })) return carryOut();
    let waitedFor = "";
    for (let pause = 100; ; pause = Math.min(pause * 2, 3000)) {
      const first = await docs.get<Call>(MCP_CALLS, id);
      if (!first) { // swept, because its time was over
        if (await docs.create(MCP_CALLS, id, { ...held() })) return carryOut();
        continue;
      }
      // >>> WHY: when the answer to a write gets lost, the database's own client sends it again. It then reads
      // that the document is there, or has changed. It is this run that is first, and it would wait for itself.
      if (first.revision === me) return carryOut();
      // Nobody can have looked while this copy was waiting, so it adds nothing either.
      if (first.state === "broke" && first.revision === waitedFor) throw new Error("the call it waited for broke off");
      const age = Math.max(0, Date.now() - Date.parse(first.at));
      const over = age >= COUNTS_ONCE_MS || first.state === "free" || first.state === "broke"
        || (first.state === "done" && first.made !== null && !(await (await getStore()).isThere(first.made.kind, first.made.id)));
      if (over) {
        if (await docs.patch(MCP_CALLS, id, { ...held() }, first.revision)) return carryOut();
        continue; // another copy of this call was quicker
      }
      if (first.state === "done") return { text: first.text ?? "", note: `This is the result of the first call, ${ago(age)}. Nothing was added again.` };
      if (age >= LOST_MS) {
        // Under the same revision: if that run is alive after all, it can still write its result.
        await docs.patch(MCP_CALLS, id, { state: "broke" }, first.revision);
        mayBeThere();
        throw new ToolError(`The first ${tool.name} call, ${ago(age)}, was never finished: the server that had it has probably stopped. It may have been carried out or not. Look with ${look}. If it is not there, send the same call again, and it will be carried out.`);
      }
      if (Date.now() - arrived >= WAIT_MS) {
        throw new ToolError(`The first ${tool.name} call, ${ago(age)}, is still being carried out. This one added nothing. Send the same call again in a minute to get the result, or look with ${look}.`);
      }
      waitedFor = first.revision;
      await new Promise((r) => setTimeout(r, pause));
    }
  };
}
