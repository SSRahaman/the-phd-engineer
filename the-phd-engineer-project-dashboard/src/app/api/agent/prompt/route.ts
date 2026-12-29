import { caller, fail, json, personOf, readJson, withBody } from "@/lib/api";
import { askedIn, NOTHING_ASKED } from "@/lib/asked";
import { getStore } from "@/lib/store";
import { briefedAs, promptDigest } from "@/lib/agentBriefing";
import { touchDevice } from "@/lib/devices";
import { claimSession } from "@/lib/claude/sync";
import { storable } from "@/lib/search/text";

/** An entry of the log holds this many characters of a question. `phd` knows the number too (`LOGGED` in its lib/hooks.mjs). */
const LOGGED = 2000;

/**
 * The person just sent Claude Code a prompt. `{ projectId, sessionId, prompt, deviceId?, app? }`
 *   - the request is logged in the project's log, in their own words (actor "you") — so what was
 *     asked is on record even if the model never logs it. Of the project's whole prompt it is the
 *     request in it (lib/asked.ts); the session id is first held for the
 *     asking person, because the log shows it to every reader before the session is synced;
 *   - the reply carries the SOP `digest` to re-inject, including anything the person wrote on a
 *     card since this session's last prompt.
 * `app` is the bench app the session is in, so the digest carries the steps that app adds and names its
 * memory. Null: the project app counts, in the folder of the bench or where the project is that one app.
 * Up to 0.3.6 an agent leaves it out there, and before 0.3.3 in any app. Without it no app is named (#card1658).
 * `/name words` is logged like any other question: it starts a skill or a command of the project, with the request behind its name.
 * Claude Code's own commands (`/compact`, `/model`) never get here. It does not call the hook for them (tried with 2.1.357, #card1799).
 */
export async function POST(req: Request) {
  const p = await caller(req);
  if (p instanceof Response) return p;
  return withBody(async () => {
    const body = await readJson<{ projectId?: unknown; sessionId?: unknown; prompt?: unknown; deviceId?: unknown; app?: unknown }>(req, "any");
    const projectId = typeof body.projectId === "string" ? body.projectId : "";
    const sessionId = typeof body.sessionId === "string" && /^[A-Za-z0-9._-]{8,120}$/.test(body.sessionId) ? body.sessionId : null;
    const app = body.app === null || (typeof body.app === "string" && /^[a-z][a-z0-9_]*$/i.test(body.app)) ? body.app : undefined;
    if (typeof body.deviceId === "string") touchDevice(body.deviceId);
    const digest = await promptDigest(projectId, { app, sessionId, reader: p, seenBy: briefedAs(p) });
    if (digest === null) return fail("no such project", 404);
    // >>> Before the log entry below shows the session id to every reader: from here on only the
    // asking person's devices may send this session first (lib/claude/sync.ts, `claimSession`).
    // >>> RULE: if the hold cannot be written (a store hiccup), the log entry goes WITHOUT the id —
    // never the id without the hold — and the hook still gets its digest: the SOP reminder must
    // not fail because of the bookkeeping around it. The next prompt tries the hold again.
    // It is said in the server's log: without that, a hold that failed every time went unseen (#card2000).
    const held = sessionId ? await claimSession(sessionId, p).then(() => true, (e) => { console.error("[prompt] a session id could not be held:", (e as Error).message); return false; }) : false;
    const prompt = (typeof body.prompt === "string" ? body.prompt : "").trim();
    if (prompt) {
      const words = (askedIn(prompt, LOGGED) || NOTHING_ASKED).trim(), text = `${storable(words, LOGGED)}${words.length > LOGGED ? "…" : ""}`;
      await (await getStore()).addLog({ projectId, actor: "you", personId: personOf(req), action: `Asked Claude: ${text}`, sessionId: held ? sessionId : null }).catch(() => {});
    }
    return json({ ok: true, digest });
  });
}
