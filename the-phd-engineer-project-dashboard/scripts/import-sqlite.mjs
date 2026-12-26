#!/usr/bin/env node
/*
  Bring a workspace from the dashboard's local era — one SQLite file and a folder of files —
  into the database and file storage this dashboard uses now (Firestore and Cloud Storage).

      # sign in once so the script can reach your project (this opens a browser):
      gcloud auth application-default login

      PHD_GCP_PROJECT=my-project PHD_GCS_BUCKET=my-project-phd-files \
        npm run import-sqlite -- --db ./data/phd.db --objects ./data/objects

  Add --dry-run to see what would be copied without writing anything.

  What comes across: projects, boards, lanes and cards, SOP, memory, log, roadmap, docs, notes,
  cheatsheets, assets, the Drive, abbreviations and the bin — and every file they refer to.
  Old tasks and issues become cards on the project's board (issue → bug).

  What does not, on purpose:
    · API keys            — make new tokens under Access. A key minted for a dashboard that only
                            answered on 127.0.0.1 should not start working on the public internet.
    · git credentials     — they are encrypted with the old installation's secret and cannot be
                            read with the new one. Add them again under Settings.
    · mind-maps           — the feature is gone.
    · caches and backups  — rebuilt or no longer used.

  >>> RULE: the old workspace is only ever READ. The database is opened read-only and no file
  in the old folder is touched.
  >>> SAFE TO RUN AGAIN: rows are written by their id (the same row lands on itself) and a file
  that is already in the bucket with the same size is skipped. An interrupted import is simply
  re-run.
  >>> It refuses to write into a workspace that already has projects unless you pass --merge:
  two workspaces number their cards independently, so merging can make two cards share a ref.
*/
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const SKIP_TABLES = { api_keys: "API keys (make new tokens under Access)", forge_credentials: "git credentials (add them again under Settings)" };
const SKIP_PREFIXES = ["index-cache/", "backups/", "db-creds/", "exports/"];
const PAGE = 200;

const TYPES = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", svg: "image/svg+xml",
  pdf: "application/pdf", json: "application/json", md: "text/markdown", txt: "text/plain", jsonl: "application/x-ndjson",
  html: "text/html", csv: "text/csv", zip: "application/zip",
};
const typeOf = (key) => TYPES[key.split(".").pop().toLowerCase()] ?? "application/octet-stream";

function* walk(dir, base = dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(full, base);
    else if (entry.isFile()) yield { full, key: path.relative(base, full).split(path.sep).join("/") };
  }
}

/**
 * @param {{ db: string, objects?: string | null, dryRun?: boolean, merge?: boolean, log?: (line: string) => void }} opts
 * @returns {Promise<{ tables: Record<string, number>, skippedTables: string[], objects: { copied: number, bytes: number, already: number, skipped: number }, attachments: number, cardsFromItems: number }>}
 */
export async function importWorkspace(opts) {
  const log = opts.log ?? (() => {});
  const { DatabaseSync } = await import("node:sqlite");
  const { getStore, getObjectStore } = await import("../src/lib/store/index.ts");
  const { TABLES } = await import("../src/lib/store/rows.ts");
  const { isRetiredTable, withoutRetiredColumns } = await import("../src/lib/store/rawRows.ts");
  const { BUCKET_LAYOUT } = await import("../src/lib/store/bucketLayout.ts");
  const { reconcileAttachments } = await import("../src/lib/attachments.ts");

  if (!existsSync(opts.db)) throw new Error(`No database at ${opts.db}`);
  const db = new DatabaseSync(opts.db, { readOnly: true });
  const store = await getStore();
  const result = { tables: {}, skippedTables: [], objects: { copied: 0, bytes: 0, already: 0, skipped: 0 }, attachments: 0, cardsFromItems: 0 };

  try {
    const have = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => String(r.name)));
    if (!have.has("projects")) throw new Error(`${opts.db} is not a PhD Engineer workspace (it has no "projects" table).`);

    if (!opts.dryRun && !opts.merge && (await store.rawCount("projects")) > 0) {
      throw new Error("This workspace already has projects. Import into an empty one, or pass --merge if you are sure (two workspaces number their cards independently).");
    }

    for (const name of [...have].sort()) {
      if (SKIP_TABLES[name]) { result.skippedTables.push(SKIP_TABLES[name]); continue; }
      if (isRetiredTable(name)) { result.skippedTables.push(`${name} (the feature was removed)`); continue; }
    }
    for (const table of TABLES) {
      if (!have.has(table) || SKIP_TABLES[table]) continue;
      const read = db.prepare(`SELECT * FROM "${table}" LIMIT ? OFFSET ?`);
      let n = 0;
      for (let offset = 0; ; offset += PAGE) {
        const rows = read.all(PAGE, offset).map((r) => withoutRetiredColumns(table, { ...r }));
        if (!rows.length) break;
        if (!opts.dryRun) await store.rawWrite(table, rows);
        n += rows.length;
      }
      result.tables[table] = n;
      log(`  ${String(n).padStart(6)}  ${table}`);
    }

    if (!opts.dryRun) {
      // Old tasks and issues → cards; cards and groups brought up to today's shape.
      const copied = await store.rawCount("cards");
      await store.afterImport();
      result.cardsFromItems = Math.max(0, (await store.rawCount("cards")) - copied);
    } else {
      result.cardsFromItems = result.tables.project_items ?? 0;
    }
  } finally {
    db.close();
  }

  if (opts.objects) {
    if (!existsSync(opts.objects) || !statSync(opts.objects).isDirectory()) throw new Error(`No folder at ${opts.objects}`);
    const target = getObjectStore();
    const wanted = BUCKET_LAYOUT.map((f) => f.prefix).filter((p) => !SKIP_PREFIXES.includes(p));
    // What is already there, by size — so a second run copies only what is missing.
    const present = new Map();
    if (!opts.dryRun) for (const prefix of wanted) for (const o of await target.list(prefix, 100_000)) present.set(o.key, o.size);
    for (const { full, key } of walk(opts.objects)) {
      if (key.endsWith("/.keep") || key === ".keep" || !wanted.some((p) => key.startsWith(p))) { result.objects.skipped++; continue; }
      const size = statSync(full).size;
      if (present.get(key) === size) { result.objects.already++; continue; }
      if (!opts.dryRun) await target.put(key, readFileSync(full), typeOf(key));
      result.objects.copied++;
      result.objects.bytes += size;
    }
    log(`  ${String(result.objects.copied).padStart(6)}  files copied (${(result.objects.bytes / 1e6).toFixed(1)} MB), ${result.objects.already} already there, ${result.objects.skipped} not needed`);
    // Files pasted into prompts and notes get their record, so they show up under Files.
    if (!opts.dryRun) result.attachments = (await reconcileAttachments(true)).added;
  }
  return result;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  const flag = (name) => process.argv.includes(`--${name}`);
  const value = (name) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : null; };
  const dbPath = value("db");
  if (!dbPath || flag("help")) {
    console.log("Usage: npm run import-sqlite -- --db <path/to/phd.db> [--objects <path/to/objects>] [--dry-run] [--merge]\n\nThe target is the database and bucket the environment points at: Firestore (PHD_GCP_PROJECT, PHD_GCS_BUCKET, …), or on a machine of your own PHD_DB_BACKEND=sqlite or PHD_DB_BACKEND=postgres (with PHD_DATABASE_URL). Stop the dashboard while importing.");
    process.exit(dbPath ? 0 : 2);
  }
  const { publicConfig } = await import("../src/lib/config.ts");
  const cfg = publicConfig();
  const dry = flag("dry-run");
  console.log(`${dry ? "Dry run — nothing is written.\n" : ""}From  ${path.resolve(dbPath)}${value("objects") ? `\n      ${path.resolve(value("objects"))}` : ""}`);
  // The PostgreSQL address is a secret: only the schema is named.
  const { loadConfig } = await import("../src/lib/config.ts");
  const where = cfg.db.backend === "postgres" ? ` (schema ${loadConfig().db.schema})` : cfg.db.emulator ? " (emulator)" : "";
  console.log(`To    ${cfg.db.backend}${where} · files: ${cfg.objects.backend}\n`);
  if (cfg.db.backend === "memory") console.log("Note: PHD_DB_BACKEND=memory keeps nothing after this process ends. Set PHD_GCP_PROJECT to import into Firestore, or PHD_DB_BACKEND=sqlite or postgres to import into a database on a machine of your own.\n");
  try {
    const r = await importWorkspace({ db: dbPath, objects: value("objects"), dryRun: dry, merge: flag("merge"), log: (l) => console.log(l) });
    if (r.cardsFromItems) console.log(`\n${r.cardsFromItems} old tasks and issues ${dry ? "would become" : "became"} cards.`);
    if (r.attachments) console.log(`${r.attachments} pasted files listed under Files.`);
    if (r.skippedTables.length) console.log(`\nNot brought across:\n${r.skippedTables.map((s) => `  · ${s}`).join("\n")}`);
    console.log(dry ? "\nNothing was written. Run again without --dry-run to import." : "\nDone. Open the dashboard: everything is there.");
    process.exit(0);
  } catch (e) {
    console.error(`\nStopped: ${e instanceof Error ? e.message : e}`);
    process.exit(1);
  }
}
