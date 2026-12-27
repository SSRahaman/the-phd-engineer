import { RETURN_GAP_MS } from "@/lib/liveConnection";
import { withPlaces, type FileInfoList, type FilePlaces, type ListedFile, type ShownFile, type UsedIn } from "@/lib/fileList";

/*
  What the Files page knows, and when it asks the server. The list comes at once. Where each file is used
  needs a search through everything ever written and comes in a second answer (#card1368). Each of the two
  can be late, can fail, and can be asked for again without the other.

  >>> RULE: a search that has ended speaks only for the files that were in the list when it was asked for.
  A file that came in later may stand in a text the search had already passed. It is "not known yet", and
  never "not used": that word lets a person delete a file for good.
  >>> RULE: one search at a time, and only when it is needed: the reader opens the page or comes back to it
  after a while, a file has not been looked up, or the page has learned that what it shows is out of date.
  It reads every row of the workspace.

  >>> WHY this is not inside the component: these rules can only be tested without React (test/filesFeed.test.ts).
*/

export interface FilesState {
  /** null until the list has come */
  files: readonly ShownFile[] | null;
  projects: FileInfoList["projects"];
  retentionDays: number;
  listFailed: boolean;
  /** Where the files are used is being looked up. What the search before found stays meanwhile. */
  looking: boolean;
  lookFailed: boolean;
}

/** How the two answers are asked for. null: it did not work. */
export interface Ask {
  list(): Promise<FileInfoList | null>;
  /** `pasted` false: the list holds no pasted file. */
  places(pasted: boolean): Promise<FilePlaces | null>;
}

interface Search { places: ReadonlyMap<string, UsedIn[]>; titles: ReadonlyMap<string, string | null>; askedFor: ReadonlySet<string> }

const pastedIn = (l: FileInfoList): Set<string> => new Set(l.files.filter((f) => f.kind === "attachment").map((f) => f.id));

export function filesFeed(ask: Ask) {
  let state: FilesState = { files: null, projects: [], retentionDays: 0, listFailed: false, looking: false, lookFailed: false };
  const watchers = new Set<() => void>();
  let list: FileInfoList | null = null;
  let found: Search | null = null;               // the last search that ended
  let running: ReadonlySet<string> | null = null; // the files the search now under way will speak for
  let needed = false;                            // another one has to follow
  let askedAt = 0;                               // when the last search began
  let turn = 0;
  let closed = false;

  function show(change: Partial<FilesState>) {
    state = { ...state, ...change };
    if (list) {
      const usedIn = (f: ListedFile) => (f.kind !== "attachment" ? [] : found?.places.get(f.id) ?? (found?.askedFor.has(f.id) ? [] : undefined));
      state.files = withPlaces(list.files, usedIn, new Map(list.projects.map((p) => [p.id, p.name])), found?.titles ?? new Map());
    }
    for (const fn of watchers) fn();
  }

  async function look(change: Partial<FilesState> = {}): Promise<void> {
    if (running || !list) return;
    const pasted = pastedIn(list);
    running = pasted;
    needed = false;
    askedAt = Date.now();
    show({ ...change, looking: pasted.size > 0, lookFailed: false });
    const answer = await ask.places(pasted.size > 0);
    const askedFor = running;   // without the files that have left the list meanwhile
    running = null;
    if (closed) return;
    if (!answer) { needed = false; show({ looking: false, lookFailed: pasted.size > 0 }); return; }
    found = { places: new Map(Object.entries(answer.places)), titles: new Map(Object.entries(answer.titles)), askedFor };
    if (answer.added > 0) void read();
    if (needed) await look(); else show({ looking: false });
  }

  /** Read the list. `anew`: also look up where the files are used, even if every one has been looked up. */
  async function read(anew = false): Promise<void> {
    if (anew) needed = true;
    if (state.listFailed) show({ listFailed: false });
    const mine = ++turn;
    const answer = await ask.list();
    if (closed || mine !== turn) return;   // a slow, older answer never replaces a newer one
    if (!answer) { show({ listFailed: true }); return; }
    list = answer;
    const pasted = pastedIn(answer);
    // A file that has left the list is forgotten. If it comes back it is new: a picture from Claude Code has its id from its content.
    const listed = (ids: ReadonlySet<string>) => new Set([...ids].filter((id) => pasted.has(id)));
    if (running) running = listed(running);
    if (found) found = { ...found, askedFor: listed(found.askedFor) };
    const known = running ?? found?.askedFor;
    if ([...pasted].some((id) => !known?.has(id))) needed = true;
    const change = { projects: answer.projects, retentionDays: answer.retentionDays };
    if (needed && !running) await look(change); else show(change);
  }

  return {
    state: (): FilesState => state,
    watch(fn: () => void): () => void { watchers.add(fn); return () => { watchers.delete(fn); }; },
    /** The page is open. Returns the way out: after it nothing more is asked. */
    open(): () => void { closed = false; void read(true); return () => { closed = true; }; },
    read,
    /**
     * The reader is back at the page, or a live connection has opened: read the list. Look up again only if the last search is old enough.
     * >>> WHY: with live updates on, the first connection says so right after the page has opened, and a person can come back every few seconds.
     */
    back: () => read(Date.now() - askedAt >= RETURN_GAP_MS),
    /** Look up again after it failed. */
    retry: () => look(),
  };
}
