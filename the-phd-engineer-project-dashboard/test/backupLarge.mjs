/*
  A workspace of about 1 GB that is made up while it is read, sent through the download and the check in one
  small process. test/backupDownload.test.ts starts it with less memory than the workspace has.
  Prints {"workspaceMB","fileMB","memoryMB"}: what was read, the size of the packed file, the most memory held.
*/
const { checkBackup } = await import("../src/lib/backup/check");
const { downloadBackup } = await import("../src/lib/backup/download");

const words = "the board, the cards, the notes and what was said about them. ".repeat(80), MB = 1024 * 1024;
const at = new Date(0).toISOString(), id = (i) => String(i).padStart(6, "0");
/** `count` items in key order, a page at a time, as a store hands them out. */
const list = (count, make) => (after, limit) => {
  const from = after === null ? 0 : Number(/\d+$/.exec(after)[0]) + 1;
  return Array.from({ length: Math.max(0, Math.min(limit, count - from)) }, (_, i) => make(id(from + i)));
};
const cards = list(60_000, (n) => ({ id: n, title: `Card ${n}`, body: words }));
const sessions = list(40, (n) => ({ id: n, title: `Session ${n}` }));
const turns = list(1500, (n) => ({ id: n, role: "user", text: words }));
const files = list(300, (n) => ({ key: `drive/${n}`, size: Number(n) % 50 ? MB : 40 * MB, updatedAt: at }));
const block = Buffer.alloc(MB, words);

const from = {
  dashboard: "http://localhost",
  store: { rawTables: async () => ["cards"], rawReadAfter: async (table, after, limit) => (table === "cards" ? cards(after, limit) : []) },
  docs: { query: async (coll, q) => (coll === "claudeSessions" ? sessions : coll.startsWith("claudeTurns/") ? turns : () => [])(q.afterId ?? null, q.limit) },
  objects: {
    listAfter: async (prefix, after, limit) => (prefix === "drive/" ? files(after, limit) : []),
    get: async () => Buffer.from(block),
    stat: async () => ({ size: 40 * MB, updatedAt: at }),
    openRead: async () => (async function* () { for (let i = 0; i < 40; i++) yield block; })(),
  },
};

let packed = 0, ended = null;
const stream = downloadBackup(from, (end) => { ended = end; });
const found = await checkBackup((async function* () { for await (const c of stream) { packed += c.length; yield c; } })());
if (!ended?.ok || found.rows.cards !== 60_000 || found.docs.claudeTurns !== 60_000 || found.files["drive/"].count !== 300) throw new Error("the backup is not whole");
const workspace = (found.rows.cards + found.docs.claudeTurns) * words.length + found.files["drive/"].bytes;
console.log(JSON.stringify({ workspaceMB: Math.round(workspace / MB), fileMB: Math.round(packed / MB), memoryMB: Math.round(process.resourceUsage().maxRSS / 1024) }));
