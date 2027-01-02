/**
 * The name and the star that a person gave a conversation: `~/.config/phd/sessions.json`.
 *
 * >>> WHY a file of its own: `state.json` is a cache that may be deleted at any time. A name is somebody's work. And most conversations here are
 * of folders without a project: the dashboard never gets those, so this file is the only place for their names.
 *
 * For a conversation that the dashboard has, both hold the same. A change that was made here waits in `send` until the dashboard has it: until the
 * connection is back, or until the conversation itself went there.
 *
 * >>> RULE: who changed it last wins, for the name and for the star by itself. `seen` is what the dashboard said last. Is it still so, then nobody
 * changed it there, and what waits here counts. Otherwise the time decides (`updatedAt` of the dashboard's own mark).
 */
import { readJsonFile, writeJsonFile } from "./config.mjs";
import { waitLockSync } from "./lock.mjs";
import { Fail } from "./log.mjs";
import { lockDir, marksFile } from "./paths.mjs";
import path from "node:path";

/** The dashboard takes no longer one (`PATCH /api/claude/sessions/<id>`). */
export const MAX_NAME = 120;
const FIELDS = ["name", "starred"];
const EMPTY = { name: null, starred: false };
const plain = (o) => (o && typeof o === "object" && !Array.isArray(o) ? o : {});

/** `{ <session id>: { name, starred, at, send?, seen?, given? } }` */
export const readMarks = (env = process.env) => plain(plain(readJsonFile(marksFile(env))).sessions);
/** The mark of one conversation, also when it has none. */
export const markOf = (marks, id) => ({ ...EMPTY, ...plain(marks[id]) });

/** Read, change, write, under a short lock. `fn` gets all marks. One without a name, without a star and with nothing to send is not kept. */
function update(env, fn) {
  const lock = waitLockSync(path.join(lockDir(env), "sessions.lock"));
  try {
    const marks = readMarks(env), before = JSON.stringify(marks), result = fn(marks);
    for (const [id, m] of Object.entries(marks)) if (!m.name && !m.starred && !m.send) delete marks[id];
    if (JSON.stringify(marks) !== before) writeJsonFile(marksFile(env), { version: 1, sessions: marks }, 0o600);
    return result;
  } finally { lock?.release(); }
}

/** A name as a person types it: one line. Too long is refused, never cut. "" takes the name away. */
export function asName(text) {
  const name = String(text ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").trim();
  if (name.length > MAX_NAME) throw new Fail(`This name has ${name.length} characters, and at most ${MAX_NAME} fit. Nothing was changed.`);
  return name || null;
}

/** A person gave it here. `given`: what Claude Code calls it at that moment (`learnGiven`). */
export function setMark(env, id, patch, given) {
  return update(env, (marks) => {
    const m = markOf(marks, id), send = { ...plain(m.send) };
    for (const f of FIELDS) if (f in patch && patch[f] !== m[f]) { m[f] = patch[f]; send[f] = true; }
    // a name that was taken away again before anybody else saw it is no news
    for (const f of FIELDS) if (!m.seen && m[f] === EMPTY[f]) delete send[f];
    delete m.send;
    marks[id] = { ...m, at: new Date().toISOString(), ...(given !== undefined && { given }), ...(Object.keys(send).length && { send }) };
    return marks[id];
  });
}

/** What the dashboard says about some conversations: `[{ id, name, starred, markedAt? }]`. What waits here is kept as the RULE above says. */
export function learnMarks(env, rows) {
  const known = rows.filter((r) => r && typeof r.id === "string" && "starred" in r);      // an old dashboard says nothing about stars in a list
  if (!known.length) return;
  update(env, (marks) => {
    for (const r of known) {
      const there = { name: typeof r.name === "string" && r.name ? r.name : null, starred: r.starred === true }, m = markOf(marks, r.id), send = { ...plain(m.send) };
      for (const f of FIELDS) {
        const changedThere = there[f] !== (m.seen ? m.seen[f] : EMPTY[f]);
        if (send[f] && (!changedThere || !r.markedAt || m.at > r.markedAt)) continue;
        delete send[f]; m[f] = there[f];
      }
      delete m.send;
      marks[r.id] = { ...m, seen: there, ...(Object.keys(send).length && { send }) };
    }
  });
}

/**
 * A name from `/rename` in Claude Code counts as given here, when it came after the one that phd has.
 * >>> WHY the first look only notes it: a conversation has such a name from before, and nobody knows which of the two is newer.
 * `sessions`: from `localSessions`.
 */
export function learnGiven(env, sessions) {
  const marks = readMarks(env), renamed = (s) => marks[s.id]?.name && s.given && s.given !== marks[s.id].given;
  if (!sessions.some(renamed)) return marks;
  return update(env, (all) => {
    for (const s of sessions.filter(renamed)) {
      const m = all[s.id];
      if (!m) continue;
      if (m.given !== undefined && s.given !== m.name && s.given.length <= MAX_NAME) Object.assign(m, { name: s.given, at: new Date().toISOString(), send: { ...plain(m.send), name: true } });
      m.given = s.given;
    }
    return all;
  });
}

/**
 * Send what waits, for the conversations in `ids` that the dashboard has. → how many it has now.
 * Costs no request when nothing waits. One that it does not have stays here and waits.
 */
export async function sendMarks({ api, env = process.env, ids, timeoutMs = 8_000 }) {
  let sent = 0;
  for (const id of ids) {
    if (!readMarks(env)[id]?.send) continue;
    const at = `/api/claude/sessions/${encodeURIComponent(id)}`;
    try { learnMarks(env, [(await api.get(at, { query: { turns: 1 }, timeoutMs })).session]); } catch (e) { if (e.status === 404) continue; throw e; }
    const m = readMarks(env)[id], fields = FIELDS.filter((f) => m?.send?.[f]);
    if (!fields.length) continue;
    await api.patch(at, Object.fromEntries(fields.map((f) => [f, m[f]])), { timeoutMs, repeat: true });
    update(env, (marks) => {
      const now = marks[id];
      if (!now) return;
      now.seen = { ...EMPTY, ...now.seen };
      // changed again while it was on its way: that waits
      for (const f of fields) { now.seen[f] = m[f]; if (now[f] === m[f] && now.send) delete now.send[f]; }
      if (now.send && !Object.keys(now.send).length) delete now.send;
    });
    sent++;
  }
  return sent;
}
