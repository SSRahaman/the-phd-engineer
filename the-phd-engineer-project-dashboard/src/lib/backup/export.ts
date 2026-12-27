import "server-only";
import { createHash } from "node:crypto";
import type { DocData, DocRow, DocStore } from "../store/docs";
import { isSafeDocKey } from "../store/docs";
import { cleanObjectKey } from "../store/objectKey";
import { isRetiredTable } from "../store/rawRows";
import { pkOf, type Row } from "../store/rows";
import { SETTINGS } from "../store/collections";
import type { DataStore, ObjectListing, ObjectStore } from "../store/types";
import { withoutSecrets } from "../repoUrl";
import { COMPLETE, FORMAT, INDEX, PART, README, SUMMARY, WITHHELD_MARK, type Complete, type IndexLine, type Part, type Summary } from "./format";
import { COLLECTION_PLAN, FOLDER_PLAN, isCheckResult, TABLE_PLAN, WITHHELD, type Owner } from "./plan";
import { TAR_END, tarHeader, tarPadding } from "./tar";

/*
  Writes the whole workspace as one archive while it is read (#card1351). The layout is in format.ts,
  what is in it in plan.ts, the page and the route in README.md.

  >>> RULE: nothing here holds a whole list or a whole file. The smallest server has 512 MB, and a workspace
  has no limit. Rows come page by page, large files as streams, and the next page is read only after the
  browser has taken what was written before.
  >>> RULE: whatever cannot be read throws. The download then breaks off without `meta/complete.json`, and the
  file says of itself that it is not whole. A backup that leaves something out without a word is worse than none.
*/

export interface BackupFrom {
  store: DataStore;
  docs: DocStore;
  objects: ObjectStore;
  /** The dashboard's public address, to tell two backups apart. */
  dashboard: string;
}

/** The size of a file is written in front of it, so a data file is collected first, and closed at this size. */
const DATA_FILE = 8 * 1024 * 1024;
/** Larger files are passed on as they arrive. */
const STREAM_FROM = 8 * 1024 * 1024;
/**
 * Small files that are read before their turn: how many, and how many bytes of them together.
 * >>> WHY: one read takes about 30 ms on Cloud Storage and a request may last an hour. One after the other
 * that would be the end of a workspace with 100,000 files.
 */
const AHEAD = 16, AHEAD_BYTES = 16 * 1024 * 1024;
/** Rows a page. Small where one row can be many megabytes: a deleted project in the bin holds all its pages. */
const PAGE: Record<string, number> = { trash: 1, projects: 2, gitSnapshots: 10, claudeFiles: 50, project_docs: 50, project_notes: 50, project_cheatsheets: 50 };
const DEFAULT_PAGE = 200, LISTING = 1000;
/** Why something that is in no plan stays out. More than this many files and folders are not worth a line each. */
const UNKNOWN = "this version of the dashboard does not know it", MAX_STRANGERS = 50;

interface WholeTables { rawTables(): Promise<string[]>; rawReadAfter(table: string, after: string | null, limit: number): Promise<Row[]> }

/** A whole list, page by page. Each page starts after the last key of the one before: lib/files.ts says why not by offset. */
export async function* pages<T>(limit: number, key: (item: T) => unknown, read: (after: string | null, limit: number) => Promise<T[]>): AsyncGenerator<T[]> {
  for (let after: string | null = null; ; ) {
    const page: T[] = await read(after, limit);
    if (page.length) yield page;
    if (page.length < limit) return;
    const last = key(page[page.length - 1]);
    if (typeof last !== "string" || !last || last === after) throw new Error("A list could not be read page by page (a row without a key).");
    after = last;
  }
}

const REPO_COLUMNS = ["repo_url", "github_url", "gitlab_url"];
/**
 * Tokens in repository addresses, from before the app refused them (`withoutSecrets`). In the bin the project
 * is text inside a row. It is changed as text: read as JSON, a project with 1,300 pages takes too much memory.
 */
function cleanAddresses(table: string, row: Row): Row {
  if (table === "projects") return { ...row, ...Object.fromEntries(REPO_COLUMNS.filter((c) => row[c]).map((c) => [c, withoutSecrets(String(row[c]))])) };
  if (table !== "trash" || typeof row.snapshot !== "string") return row;
  return { ...row, snapshot: row.snapshot.replace(/"(repo_url|github_url|gitlab_url)":("(?:[^"\\]|\\.)*")/g, (_m, col: string, value: string) => `"${col}":${JSON.stringify(withoutSecrets(JSON.parse(value)))}`) };
}

function withhold<T extends Record<string, unknown>>(item: T, fields: readonly string[] | undefined): T {
  if (!fields) return item;
  return { ...item, ...Object.fromEntries(fields.filter((f) => item[f] !== undefined && item[f] !== null).map((f) => [f, WITHHELD_MARK])) };
}
const secretsOf = (kind: "table" | "collection", name: string) => WITHHELD.find((w) => w[kind] === name)?.fields;

/** The bytes of the archive, in order. Its last bytes come only when everything was read. */
export async function* backupArchive({ store, docs, objects, dashboard }: BackupFrom): AsyncGenerator<Buffer> {
  const began = new Date();
  const index: string[] = [];
  const summary: Summary = { ended: "", rows: {}, docs: {}, files: {}, missing: [], leftOut: [] };

  /** One file. Its line in the index is what was really sent, so a file that changes under our hands is noticed. */
  async function* file(path: string, about: Pick<IndexLine, "kind" | "source" | "count">, size: number, body: Iterable<Buffer> | AsyncIterable<Buffer>, at = began): AsyncGenerator<Buffer, IndexLine> {
    yield tarHeader(path, size, at);
    const hash = createHash("sha256");
    let bytes = 0;
    for await (const chunk of body) {
      hash.update(chunk);
      bytes += chunk.length;
      if (chunk.length) yield chunk;
    }
    if (bytes !== size) throw new Error(`${path} changed while it was read. Download the backup again.`);
    if (size % 512) yield tarPadding(size);
    const line: IndexLine = { path, ...about, bytes, sha256: hash.digest("hex") };
    index.push(JSON.stringify(line));
    return line;
  }
  const json = (path: string, value: object) => text(path, `${JSON.stringify(value, null, 2)}\n`);
  const text = (path: string, value: string) => { const b = Buffer.from(value); return file(path, { kind: "meta", source: "meta" }, b.length, [b]); };

  /** Rows or documents, one a line, in as many data files as they need. */
  async function* lines(kind: "rows" | "docs", source: string, folder: string, list: AsyncIterable<object[]>): AsyncGenerator<Buffer> {
    let held: Buffer[] = [], size = 0, part = 0;
    const close = async function* () {
      const count = held.length, bytes = size, body = [count === 1 ? held[0] : Buffer.concat(held)];
      held = []; size = 0;
      yield* file(`data/${kind}/${folder}/${String(++part).padStart(6, "0")}.ndjson`, { kind, source, count }, bytes, body);
      summary[kind][source] += count;
    };
    summary[kind][source] ??= 0;
    for await (const page of list) for (const item of page) {
      const line = Buffer.from(`${JSON.stringify(item)}\n`);
      held.push(line);
      size += line.length;
      if (size >= DATA_FILE) yield* close();
    }
    if (held.length) yield* close();
  }

  const part: Part = {
    format: FORMAT, part: 1, began: began.toISOString(), dashboard,
    plan: { tables: TABLE_PLAN, collections: COLLECTION_PLAN, folders: FOLDER_PLAN, withheld: WITHHELD },
  };
  yield* json(PART, part);
  yield* text(README, readme(part));

  /* 1. the tables */
  const whole = store as DataStore & Partial<WholeTables>;
  if (typeof whole.rawTables !== "function" || typeof whole.rawReadAfter !== "function") throw new Error("This database cannot be read table by table.");
  const { rawTables, rawReadAfter } = whole as WholeTables;
  for (const table of await rawTables.call(whole)) {
    if (!(table in TABLE_PLAN)) summary.leftOut.push({ what: `the table ${table}`, why: isRetiredTable(table) ? "its feature was removed" : UNKNOWN });
  }
  const owners: Record<Owner, Set<string>> = { project: new Set(), session: new Set(), computer: new Set(), skill: new Set() };
  /** The files that the rows of the Drive name, by storage name, until they are in the archive. */
  const inDrive = new Map<string, string>();
  // >>> RULE: the counters last. A card made while this runs takes the next number, and after a restore no
  // number may be given out a second time.
  const tables = Object.keys(TABLE_PLAN).filter((t) => t !== "counters").concat("counters") as (keyof typeof TABLE_PLAN)[];
  for (const table of tables) {
    if ("out" in TABLE_PLAN[table]) continue;
    const secrets = secretsOf("table", table);
    const list = async function* () {
      for await (const page of pages<Row>(PAGE[table] ?? DEFAULT_PAGE, (r) => r[pkOf(table)], (after, limit) => rawReadAfter.call(whole, table, after, limit))) {
        for (const r of page) {
          // What computers sent about a project in the bin comes back with it.
          if (table === "projects") owners.project.add(String(r.id));
          else if (table === "trash" && r.kind === "project") owners.project.add(String(r.entity_id));
          else if (table === "drive_nodes" && r.object_key) inDrive.set(String(r.object_key), String(r.id));
        }
        yield page.map((r) => withhold(cleanAddresses(table, r), secrets));
      }
    };
    yield* lines("rows", table, table, list());
  }

  /* 2. the documents */
  for (const name of (await docs.names?.()) ?? []) if (!(name in COLLECTION_PLAN)) summary.leftOut.push({ what: `the collection ${name}`, why: UNKNOWN });
  const owner: Record<string, Owner> = { claudeSessions: "session", devices: "computer", skills: "skill" };
  // The ones in parts come after the ones in one piece, which say what the parts are called.
  for (const [name, choice] of Object.entries(COLLECTION_PLAN).sort(([, a], [, b]) => Number("per" in a) - Number("per" in b))) {
    if ("out" in choice) continue;
    const secrets = secretsOf("collection", name);
    const list = async function* (coll: string) {
      for await (const page of pages<DocRow>(PAGE[name] ?? DEFAULT_PAGE, (d) => d.id, (after, limit) => docs.query(coll, after === null ? { limit } : { afterId: after, limit }))) {
        const kept: { id: string; d: DocData }[] = [];
        for (const { id, ...d } of page) {
          if (name === SETTINGS && isCheckResult(id)) continue;
          if (owner[name]) owners[owner[name]].add(id);
          kept.push({ id, d: withhold(d, secrets) });
        }
        yield kept;
      }
    };
    if (!choice.per) { yield* lines("docs", name, name, list(name)); continue; }
    summary.docs[name] = 0;
    // An id that cannot name a part of a collection never had one: the store refuses to write it.
    for (const id of owners[choice.per]) if (isSafeDocKey(id)) yield* lines("docs", name, `${name}/${id}`, list(`${name}/${id}`));
  }

  /* 3. the files */
  /** Why this file cannot travel under its own name, or null. The app never makes such a name; a person in the bucket can. */
  const oddName = (key: string) => { try { return cleanObjectKey(key) === key ? null : "its name cannot be used on every computer"; } catch { return "it has no name"; } };
  /** A listed file that is gone was deleted meanwhile. One that is there and gives no bytes is a failure. */
  const gone = async (key: string) => {
    if (await objects.stat(key)) throw new Error(`The file ${key} could not be read.`);
    if (!inDrive.has(key)) summary.missing.push(key);
  };
  /** What a file of the Drive holds now. It can be edited again between the two reads. */
  const inDriveNow = async (id: string) => {
    for (let tries = 3; ; tries--) {
      const key = (await store.getDriveNode(id))?.objectKey, body = key ? await objects.get(key) : null;
      if (body || !key || !tries) return body;
    }
  };
  for (const [folder, choice] of Object.entries(FOLDER_PLAN)) {
    if ("out" in choice) continue;
    const total = (summary.files[folder] = { count: 0, bytes: 0 });
    for await (const { listed, bytes } of readAhead(objects, folder, (key) => { const why = oddName(key); if (why) summary.leftOut.push({ what: `the file ${key}`, why }); return !why; })) {
      const about = { kind: "object" as const, source: folder };
      const at = new Date(listed.updatedAt);
      let line: IndexLine;
      if (bytes) {
        const body = await bytes;
        if (!body) { await gone(listed.key); continue; }
        line = yield* file(`objects/${listed.key}`, about, body.length, [body], at);
      } else {
        const now = await objects.stat(listed.key), body = now && (await objects.openRead(listed.key));
        if (!body) { await gone(listed.key); continue; }
        line = yield* file(`objects/${listed.key}`, about, now.size, body, at);
      }
      inDrive.delete(listed.key);
      total.count++;
      total.bytes += line.bytes;
    }
    // >>> RULE: an edit stores the words of a Drive file under a new storage name and takes the older one away (ADR-023). The row
    // that is written above names the older one, so the words of now travel under it. Without them the file could not be opened after a restore.
    if (folder === "drive/") for (const [key, id] of inDrive) {
      if (oddName(key)) continue;
      const body = await inDriveNow(id);
      if (!body) { summary.missing.push(key); continue; }
      total.bytes += (yield* file(`objects/${key}`, { kind: "object", source: folder }, body.length, [body])).bytes;
      total.count++;
    }
  }
  summary.leftOut.push(...(await strangers(objects)));

  /* 4. the end */
  summary.ended = new Date().toISOString();
  yield* json(SUMMARY, summary);
  const files = index.length;
  const list = function* () { for (let i = 0; i < files; i += 1000) yield Buffer.from(`${index.slice(i, i + 1000).join("\n")}\n`); };
  let size = 0;
  for (const chunk of list()) size += chunk.length;
  const { bytes, sha256 } = yield* file(INDEX, { kind: "meta", source: "meta" }, size, list());
  const complete: Complete = { format: FORMAT, complete: true, index: { path: INDEX, files, bytes, sha256 } };
  yield* text(COMPLETE, `${JSON.stringify(complete)}\n`);
  yield TAR_END;
}

/** The files of a folder in key order. Small ones are read before their turn; `bytes` is null for one to be streamed. */
async function* readAhead(objects: ObjectStore, folder: string, wanted: (key: string) => boolean): AsyncGenerator<{ listed: ObjectListing; bytes: Promise<Buffer | null> | null }> {
  const listing = (async function* () { for await (const page of pages<ObjectListing>(LISTING, (o) => o.key, (after, limit) => objects.listAfter(folder, after, limit))) yield* page; })();
  const waiting: { listed: ObjectListing; bytes: Promise<Buffer | null> | null }[] = [];
  let held = 0;
  const cost = (o: ObjectListing) => (o.size < STREAM_FROM ? o.size : 0);
  for (let next = await listing.next(); waiting.length || !next.done; ) {
    while (!next.done && waiting.length < AHEAD && (!waiting.length || held + cost(next.value) <= AHEAD_BYTES)) {
      const listed = next.value;
      if (wanted(listed.key)) {
        const bytes = listed.size < STREAM_FROM ? objects.get(listed.key) : null;
        bytes?.catch(() => {});   // it is thrown when its turn comes
        held += cost(listed);
        waiting.push({ listed, bytes });
      }
      next = await listing.next();
    }
    const first = waiting.shift();
    if (!first) continue;
    yield first;
    held -= cost(first.listed);
  }
}

/**
 * What lies in the file store outside the folders of the plan. It is not copied: nobody knows what it is, and
 * the dashboard's local era kept database passwords in such a folder. It is named, so that it is not missed.
 * One key is asked for at a time, and each folder found is jumped over.
 */
async function strangers(objects: ObjectStore): Promise<Summary["leftOut"]> {
  const found: Summary["leftOut"] = [], folders = Object.keys(FOLDER_PLAN);
  /** The place in the order right behind a folder: "0" is the letter after "/". */
  const behind = (folder: string) => `${folder.slice(0, -1)}0`;
  try {
    for (let after: string | null = null; found.length < MAX_STRANGERS; ) {
      const [next]: ObjectListing[] = await objects.listAfter("", after, 1);
      if (!next) break;
      const known = folders.find((f) => next.key.startsWith(f));
      if (known) { after = behind(known); continue; }
      const parts = next.key.split("/");
      const depth = parts.findIndex((_, i) => !folders.some((f) => f.startsWith(`${parts.slice(0, i + 1).join("/")}/`)));
      const isFolder = depth < parts.length - 1;
      const what = parts.slice(0, depth + 1).join("/");
      found.push({ what: isFolder ? `the folder ${what}/ of the file store` : `the file ${next.key}`, why: UNKNOWN });
      after = isFolder ? behind(`${what}/`) : next.key;
    }
  } catch (e) {
    // The folders of the plan were all read, or the backup would have ended before. This is only the look beside them.
    found.push({ what: "the rest of the file store", why: `it could not be looked through: ${(e as Error).message.split("\n")[0]}` });
  }
  return found;
}

/** For the person who opens the file with a double-click. */
function readme({ began, dashboard }: Part): string {
  const all = [TABLE_PLAN, COLLECTION_PLAN, FOLDER_PLAN].flatMap((p) => Object.values(p) as ({ in: string } | { out: string })[]);
  const list = (texts: string[]) => [...new Set(texts)].map((t) => `  - ${t}`).join("\n");
  return `A backup of the PhD Engineer dashboard at ${dashboard}
Started on ${began.slice(0, 10)} at ${began.slice(11, 16)} UTC. meta/summary.json says when it ended and how much of each thing it holds.

KEEP IT SAFE
Anyone who has this file can read everything in it: projects, notes, Claude sessions and files.
Passwords, git tokens and other sign-ins that the dashboard keeps are not in it. Where one was, the data
says ${JSON.stringify(WITHHELD_MARK)}. They are in the credentials file, which you download beside
this one in Settings, Backup, and lock with a passphrase.

IS IT WHOLE?
Do not unpack it to find out. In the folder the-phd-engineer-project-dashboard, run

  npm run backup:check -- THE-DOWNLOADED-FILE

A file that was cut off has no meta/complete.json.

WHERE THINGS ARE
  data/rows/         the tables of the database, one line for each row
  data/docs/         people, computers, Claude sessions, skills and settings, one line for each
  objects/           the files, under the names the dashboard gave them
  meta/index.ndjson  the size and the SHA-256 of every file in here

WHAT IS IN IT
${list(all.flatMap((c) => ("in" in c ? [c.in] : [])))}

WHAT IS NOT IN IT, AND WHY
${list(all.flatMap((c) => ("out" in c ? [c.out] : [])))}
`;
}
