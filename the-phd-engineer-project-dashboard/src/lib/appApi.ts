import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { askFor, changesOf, type Change, type ApiArg, type ApiDocType, type ApiEntry, type ApiField, type ApiFunction, type AppApi, type ConnectedApp } from "./appApiText";
import { connectedRefs, type ConnectedRef } from "./connections";
import { isoOrNull, notAfterNow, type FacetStamp } from "./deviceData";
import { fmtRelative } from "./fmt";
import { hasFramework } from "./frameworks";
import { isCoreApp } from "./frappeApps";
import { tell } from "./live";
import { cut, oneLine } from "./search/text";
import { looksSecret } from "./skills/content";
import { getDocStore, getStore } from "./store";
import { projectFacets } from "./store/collections";
import { changeDoc } from "./store/docs";
import type { Project } from "./store/types";

/**
 * What the own apps of a Frappe project offer: their functions and their DocTypes (#card1670). `phd` reads them on the computer
 * that has the code (`lib/index/frappeApi.mjs` there) and sends one list for each app.
 *
 * Beside the other reports of a project (`projectFacets/<projectId>`), so all of it goes into the Bin and into a backup with them:
 *  - `appApis`: which lists there are, with their numbers, and who sent each when. A page or a call reads this and one list.
 *  - `api.<id>`: one list. It is never changed: another one takes its place, and `appApis` names it from then on.
 *  - `apiNews`, in a project that is CONNECTED to such an app: the last changes, for the brief of its next session.
 *
 * >>> WHY one list for each branch: two people work on two branches of an app. Compared with each other, their lists would tell
 * everybody who builds on the app that functions come and go, all day.
 * >>> RULE: nothing in here is trusted. It is the text of a repository, sent by a token that may write. Names must look like names,
 * all other text is one line and cut, and a text in a default is taken out again: somebody may have put a key there.
 */

/** The same numbers as in the agent (`API_LIMITS` in its lib/index/frappeApi.mjs). One choice more: the last one is "…" when phd cut them. */
const MAX = { functions: 300, docTypes: 200, fields: 80, args: 40, choices: 41, commits: 50 };
/**
 * Lists that are kept: for the branches of one app, and for a whole project. The oldest go first.
 * >>> WHY ten: with four, a week of feature branches took the place of the main branch. Its next list was a first one then, and
 * nobody heard what the merges had changed.
 */
const MAX_BRANCHES = 10, MAX_LISTS = 60;
/** A document stays under 500 KB (`store/docs.ts`). Counted in bytes: a letter of Bengali takes three. */
const MAX_LIST_BYTES = 450_000;
const LISTS = "appApis", NEWS = "apiNews";
const MAX_NEWS = 10, NEWS_DAYS = 30;
/** So long a list stays that has something another computer cannot have yet. */
const HOLD_MS = 86_400_000;

const rec = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const count = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.min(Math.floor(v), 1_000_000) : 0);
const text = (v: unknown, max: number): string => { const s = typeof v === "string" ? oneLine(v, max) : ""; return looksSecret(s) ? "…" : s; };
/** Only what looks like a name in Python or in Frappe. Without a space at its ends, a sign of Markdown or a second line. */
const named = (v: unknown, form: RegExp): string => (typeof v === "string" && form.test(v) ? v : "");
const APP = /^[a-z][a-z0-9_]{0,99}$/i, ADDRESS = /^[\p{L}_][\p{L}\p{N}_]*(?:\.[\p{L}_][\p{L}\p{N}_]*){1,30}$/u, ARG = /^(?:\*\*)?[\p{L}_][\p{L}\p{N}_]{0,99}$/u;
const DOCTYPE = /^[\p{L}][\p{L}\p{N}_ .&()/-]{0,139}$/u, FIELD = /^[A-Za-z_]\w{0,139}$/, METHOD = /^[A-Za-z_][\w.]{0,59}$/, HASH = /^[0-9a-f]{7,64}$/;

/** `"sk_live_1"` → `"…"`, `""` stays. The agent did this already; a text that did not come from it is taken out here. */
const defaultOf = (v: unknown): string => cut(text(typeof v === "string" ? v.slice(0, 2000).replace(/(["'])(?:\\[^]|(?!\1)[^\\])*(?:\1|\\?$)/g, (t) => (t === '""' || t === "''" ? '""' : '"…"')) : v, 200), 60);

const argOf = (v: unknown): ApiArg | null => {
  const a = rec(v), name = named(a.name, ARG), type = text(a.type, 120);
  return name ? { name, ...(type && { type }), ...(typeof a.default === "string" && { default: defaultOf(a.default) }) } : null;
};
const functionOf = (v: unknown): ApiFunction | null => {
  const f = rec(v), name = cut(named(f.name, ADDRESS), 300);
  return name ? {
    name, args: arr(f.args).slice(0, MAX.args).map(argOf).filter((a) => a !== null), guest: f.guest === true,
    methods: arr(f.methods).slice(0, 8).map((m) => named(m, METHOD)).filter(Boolean),
    about: text(f.about, 200) || null, file: text(f.file, 300), line: count(f.line),
  } : null;
};
const fieldOf = (v: unknown): ApiField | null => {
  const f = rec(v), name = named(f.name, FIELD), to = named(f.to, DOCTYPE), choices = arr(f.choices).slice(0, MAX.choices).map((c) => text(c, 60)).filter(Boolean);
  return name ? { name, type: text(f.type, 60), ...(to && { to }), ...(choices.length && { choices }), ...(f.required === true && { required: true as const }) } : null;
};
const docTypeOf = (v: unknown): ApiDocType | null => {
  const d = rec(v), name = named(d.name, DOCTYPE);
  return name ? {
    name, module: text(d.module, 100) || null, single: d.single === true, table: d.table === true,
    fields: arr(d.fields).slice(0, MAX.fields).map(fieldOf).filter((f) => f !== null), more: count(d.more),
  } : null;
};
/** Room for `n` of them: first those that `matter`, then the others. They keep their order. */
function roomFor<T>(all: T[], n: number, matter: (x: T) => boolean): T[] {
  const some = new Set([...all.filter(matter), ...all.filter((x) => !matter(x))].slice(0, n));
  return all.filter((x) => some.has(x));
}
/** Each name once, in the order of the names: two lists are compared by it. */
const inOrder = <T extends { name: string }>(list: (T | null)[]): T[] =>
  [...new Map(list.filter((x) => x !== null).map((x) => [x.name, x])).values()].sort((a, b) => (a.name < b.name ? -1 : 1));

type List = Pick<AppApi, "app" | "branch" | "functions" | "docTypes" | "left">;

/** Shorter until it fits: the last fields of the longest DocTypes first. What goes is counted, so the page and Claude say it. */
function fitted(list: List): List {
  let out = list;
  const fits = () => Buffer.byteLength(JSON.stringify(out)) <= MAX_LIST_BYTES;
  for (const most of [40, 20, 8, 0]) {
    if (fits()) return out;
    out = { ...out, docTypes: list.docTypes.map((d) => ({ ...d, fields: d.fields.slice(0, most), more: d.more + Math.max(0, d.fields.length - most) })) };
  }
  while (!fits()) {
    const n = Math.floor(out.functions.length / 2);
    out = { ...out, functions: out.functions.slice(0, n), left: { ...out.left, functions: out.left.functions + out.functions.length - n } };
  }
  return out;
}

/** What a computer sent, cleaned. Null when it names no app, or one that is Frappe's own. */
export function cleanAppApi(data: unknown): (List & Pick<Listed, "commitAt" | "folder"> & { commits: string[] }) | null {
  const d = rec(data), app = named(d.app, APP), left = rec(d.left);
  if (!app || isCoreApp(app)) return null;
  const list = fitted({
    app, branch: text(d.branch, 250) || null,
    functions: inOrder(arr(d.functions).slice(0, MAX.functions).map(functionOf)), docTypes: inOrder(arr(d.docTypes).slice(0, MAX.docTypes).map(docTypeOf)),
    left: { functions: count(left.functions), docTypes: count(left.docTypes) },
  });
  return { ...list, commitAt: notAfterNow(isoOrNull(d.commitAt)), commits: arr(d.commits).slice(0, MAX.commits).map((c) => named(c, HASH)).filter(Boolean), folder: named(d.folder, HASH) || null };
}

/** `id`: where the list is. `hash`: of what is in it. `commit`: the last one on the computer that sent it. `folder`: which copy of the app it read there. */
type Listed = ApiEntry & { id: string; hash: string; commit: string | null; folder: string | null };
interface Lists { lists: Listed[]; revision?: string }

const same = (a: { app: string; branch: string | null }) => (b: { app: string; branch: string | null }) => a.app === b.app && a.branch === b.branch;

/**
 * Store what an app offers now, and tell the projects that are connected to it what is new, what changed and what is gone.
 * → the entry that stays, when this list is not taken, or null.
 *
 * >>> RULE: the first list of an app, and of a branch, is no change.
 * >>> RULE: a list from ANOTHER computer takes something away only when that computer has the last commit of this one, and more
 * (`pulled`). Else it has not run `git pull`, or the work here is not committed yet, and the others would hear that functions are
 * gone which are all there. From an older commit it is not taken at all. A newer one is, a day after the last news from here
 * (`HOLD_MS`): the work can have stayed on a computer that nobody uses any more.
 * >>> WHY the folder counts as well: with two copies of an app on one computer, each answer of Claude in one of them told the
 * others that a function is gone, and each answer in the other one that it is new.
 */
export async function saveAppApi(project: Project, sent: NonNullable<ReturnType<typeof cleanAppApi>>, by: Omit<FacetStamp, "at">): Promise<ApiEntry | null> {
  const docs = await getDocStore(), coll = projectFacets(project.id), { commitAt, commits, folder, ...list } = sent;
  const hash = createHash("sha256").update(JSON.stringify(list)).digest("hex"), id = `api.${randomUUID()}`, of = same(list);
  const entry: Listed = {
    app: list.app, branch: list.branch, functions: list.functions.length, docTypes: list.docTypes.length, left: list.left,
    commitAt, deviceId: by.deviceId, deviceName: by.deviceName, at: new Date().toISOString(), id, hash, commit: commits[0] ?? null, folder,
  };
  const pulled = (l: Listed) => (l.deviceId === by.deviceId && l.folder === folder) || !l.commit || !commits.length || commits.slice(1).includes(l.commit);
  const older = (l: Listed) => !pulled(l) && !!commitAt && !!l.commitAt && commitAt < l.commitAt;
  // The same list again, as after most answers: only who sent it last, and from which commit.
  const row = await changeDoc<Lists>(docs, coll, LISTS, (now) => {
    const l = now?.lists.find(of);
    return now && l?.hash === hash && !older(l) ? { lists: [{ ...entry, id: l.id }, ...now.lists.filter((x) => x !== l)] } : null;
  });
  const there = row?.lists.find(of) ?? null;
  if (there?.hash === hash) return null;
  if (there && older(there)) return there;
  const was = there && await docs.get<List>(coll, there.id), changes = was ? changesOf(was, list) : [];
  if (there && !pulled(there) && changes.some((c) => c.breaks) && Date.now() - Date.parse(there.at) < HOLD_MS) return there;

  await docs.set(coll, id, { ...list });      // before anything names it
  let dropped: Listed[] | null = null;
  await changeDoc<Lists>(docs, coll, LISTS, (now) => {
    const lists = now?.lists ?? [], rest = lists.filter((l) => !of(l));
    if ((lists.find(of)?.id ?? null) !== (there?.id ?? null)) { dropped = null; return null; }
    const ofApp = rest.filter((l) => l.app === list.app).slice(0, MAX_BRANCHES - 1);
    const all = [entry, ...rest.filter((l) => l.app !== list.app || ofApp.includes(l))];
    // The newest list of every app: one that nobody works on must not go for the branches of the others.
    const kept = roomFor(all, MAX_LISTS, (l) => all.find((x) => x.app === l.app) === l);
    dropped = lists.filter((l) => !kept.some((k) => k.id === l.id));
    return { lists: kept };
  });
  // Another computer was faster: this list is compared with the one that is there now.
  if (!dropped) { await docs.delete(coll, id); return saveAppApi(project, sent, by); }
  await Promise.all((dropped as Listed[]).map((l) => docs.delete(coll, l.id)));
  await tellConnected(project, list, changes);
  return null;
}

/** An app got a project of its own, and its lists are in that one from now on. Nobody hears that something is gone: nothing is. */
export async function dropAppApi(project: Project, app: string): Promise<void> {
  const docs = await getDocStore(), coll = projectFacets(project.id);
  let dropped: Listed[] = [];
  await changeDoc<Lists>(docs, coll, LISTS, (now) => {
    dropped = (now?.lists ?? []).filter((l) => l.app === app);
    return now && dropped.length ? { lists: now.lists.filter((l) => l.app !== app) } : null;
  });
  await Promise.all(dropped.map((l) => docs.delete(coll, l.id)));
}

/** Those of `refs` that build on `app`. A bench is in a group with one of its apps, and its other apps are nobody's business there. */
export function buildsOn(project: Project, app: string | null, refs: ConnectedRef[]): ConnectedRef[] {
  const inGroup = project.groupAppRef ?? project.frappeApp;
  return refs.filter((r) => r.projectId !== project.id && (r.source === "app" || !app || !inGroup || inGroup === app));
}

/** `breaks`: an app that calls the old form no longer works. */
export interface ApiNews { at: string; from: string; name: string; ref: string; app: string; branch: string | null; changes: string[]; count: number; breaks: boolean }
/** The last change, and before all others those that break something: small ones that came later must not hide them. */
const mostNeeded = (all: ApiNews[], n: number) => roomFor(all, n, (x) => x === all[0] || x.breaks);
/** How many changes the entry in the log names. The first ones are those that break an app which calls the old form. */
const NAMED = 8;
const code = (s: string) => `\`${s.replaceAll("`", "'")}\``;

/** One entry in the log of each connected project, however many changes there are, and the same for its next session. */
async function tellConnected(project: Project, list: List, changes: Change[]): Promise<void> {
  if (!changes.length) return;
  const store = await getStore(), docs = await getDocStore();
  const to = new Set(buildsOn(project, list.app, await connectedRefs(project, list.app)).map((r) => r.projectId));
  const named = changes.slice(0, NAMED).map((c) => c.text), more = changes.length - NAMED, branch = list.branch ? ` on branch ${code(list.branch)}` : "";
  const action = `**${oneLine(project.name, 80)}** (#${project.ref}) changed what its app ${code(list.app)} offers${branch}:\n\n${named.map((c) => `- ${c}`).join("\n")}${more > 0 ? `\n- and ${more} more` : ""}\n\nThe whole list is in that project under **Code → Frappe**.`;
  const news: ApiNews = { at: new Date().toISOString(), from: project.id, name: oneLine(project.name, 80), ref: project.ref, app: list.app, branch: list.branch, changes: named, count: changes.length, breaks: changes.some((c) => c.breaks) };
  for (const projectId of to) {
    await store.addLog({ projectId, actor: "phd", action });
    await changeDoc<{ items: ApiNews[]; revision?: string }>(docs, projectFacets(projectId), NEWS, (row) => ({ items: mostNeeded([news, ...(row?.items ?? [])], MAX_NEWS) }));
    tell({ by: "phd", text: `${project.name} changed what ${list.app} offers`, area: "log", projectId });
  }
}

/** The connections of a project, and what changed lately in the Frappe apps among them. One read more, and only where there is such an app. */
export async function withNews(projectId: string, refs: ConnectedRef[]): Promise<{ refs: ConnectedRef[]; news: ApiNews[] }> {
  if (!refs.some((r) => hasFramework(r.framework, "frappe"))) return { refs, news: [] };
  const row = await (await getDocStore()).get<{ items: ApiNews[] }>(projectFacets(projectId), NEWS).catch(() => null);
  const since = new Date(Date.now() - NEWS_DAYS * 86_400_000).toISOString();
  return { refs, news: (row?.items ?? []).filter((n) => n.at > since && refs.some((r) => r.projectId === n.from)) };
}

/** How many Frappe apps and how many changes a brief names. */
const BRIEF_APPS = 3, BRIEF_NEWS = 3, NEWS_CHARS = 420;

/**
 * What a session start says about the Frappe apps on either side of a connection.
 * >>> RULE: both sides hear their half. A phone keeps an old version of an app for weeks, so the app of the bench may only grow;
 * and what is in an app on a phone, or in a page, can be read by everybody who has it.
 */
export function appsForBrief(project: Project, app: string | null, { refs, news }: Awaited<ReturnType<typeof withNews>>): string[] {
  const there = refs.filter((r) => r.projectId !== project.id && hasFramework(r.framework, "frappe")).slice(0, BRIEF_APPS);
  const here = hasFramework(project.framework, "frappe") && buildsOn(project, app, refs).length > 0;
  const what = (n: ApiNews) => { const s = n.changes.join("; "); return s.length > NEWS_CHARS ? `${cut(s, NEWS_CHARS).replace(/[^;]*$/, "")} …` : s; };
  return [
    ...(there.length ? [
      `Functions and DocTypes there: ${there.map((r) => askFor(r)).join(" or ")}. Read what is there before you call it. Never put an API secret into code that runs on a phone or in a browser: anybody can read it there.`,
      ...mostNeeded(news, BRIEF_NEWS).map((n) => `- ${fmtRelative(n.at)}, ${n.app} (#${n.ref})${n.branch ? ` on branch ${n.branch}` : ""} changed: ${what(n)}${n.count > n.changes.length ? ` and ${n.count - n.changes.length} more` : ""}`),
      ...(news.length > BRIEF_NEWS ? ["- … more — phd_list_log"] : []),
    ] : []),
    ...(here ? [`Others build on ${app ?? project.frappeApp ?? "the Frappe code of this project"}, and a phone keeps an old version of an app for weeks. In whitelisted functions and in DocTypes: add, do not rename or remove. When something must go, tell the person first, and name who uses it.`] : []),
  ];
}

/** An entry without what only the store needs. */
const told = (l: Listed): ApiEntry => ({ app: l.app, branch: l.branch, commitAt: l.commitAt, functions: l.functions, docTypes: l.docTypes, left: l.left, deviceId: l.deviceId, deviceName: l.deviceName, at: l.at });

export interface AppApiAnswer {
  /** Every list there is, the newest first. */
  lists: ApiEntry[];
  /** The one that was asked for: of this app and branch, or else the newest of the app. Without an app, the one shown first. */
  api: AppApi | null;
}

export async function readAppApi(project: Project, ask: { app?: string | null; branch?: string | null } = {}): Promise<AppApiAnswer> {
  const docs = await getDocStore(), coll = projectFacets(project.id);
  const listed = (await docs.get<Lists>(coll, LISTS))?.lists ?? [], app = ask.app?.trim().toLowerCase();
  // >>> WHY the numbers count: the project app of a bench can be one that offers nothing yet, and its page and its Claude would
  // then hear "no function" while the app beside it has fifty.
  const own = (of: Listed[]) => of.find((l) => l.app === project.frappeApp) ?? of[0];
  const first = own(listed.filter((l) => l.functions + l.docTypes > 0)) ?? own(listed), name = app || first?.app.toLowerCase();
  const one = listed.find((l) => l.app.toLowerCase() === name && (!ask.branch || l.branch === ask.branch));
  const list = one && await docs.get<List>(coll, one.id);
  return { lists: listed.map(told), api: one && list ? { ...told(one), functions: list.functions, docTypes: list.docTypes } : null };
}

/** The Frappe apps this project is connected to, for somebody who asks for the list of the phone app itself. */
export async function connectedApps(project: Project): Promise<ConnectedApp[]> {
  const refs = await connectedRefs(project).catch(() => []);
  return refs.filter((r) => r.projectId !== project.id && hasFramework(r.framework, "frappe")).slice(0, 8).map((r) => ({ name: oneLine(r.name, 80), ref: r.ref, app: r.app }));
}
