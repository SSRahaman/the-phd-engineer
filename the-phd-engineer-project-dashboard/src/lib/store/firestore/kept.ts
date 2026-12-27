import type { Row } from "../rows";

/**
 * Rows this server keeps between requests, so a list it has read before costs only what changed.
 *
 * >>> WHY: Firestore bills every row a query returns, and needs most of a second for a board of 1,300
 * cards. An open board is read again each time its reader comes back, and hardly anything has changed
 * by then (#card1363). ADR-020 says what else was weighed.
 *
 * How a kept list stays exact, whoever writes and on whichever server:
 * - Every write leaves the time Firestore took it in on the row (`_at`, set by the driver). A look asks
 *   for the rows written since the last one, whatever list they are in now.
 * - A deleted row is in no answer, so the rows are COUNTED too. When the numbers differ, these lists
 *   are read again in full.
 *
 * >>> RULE: both are read at ONE moment. Read one after the other, a row deleted before the first and
 * a row added between them cancel out in the count, and the deleted row is shown.
 * >>> RULE: a caller never joins a look that has begun. That look may have read before a write the
 * caller has already been told is saved. Everyone who arrives meanwhile shares the NEXT look.
 */

/** The rows of a group are the ones with that value in the grouping column: the cards of a lane. */
export interface KeptSource {
  /** Every row of these groups, all at one moment. */
  load(groups: string[]): Promise<{ rows: Row[]; at: number }>;
  /** All at one moment: the rows of ANY group written after `since`, every row of `missing`, and how many rows `groups` hold. */
  look(ask: { since: number; groups: string[]; missing: string[] }): Promise<{ rows: Row[]; count: number; at: number }>;
  // `at` is the moment of the answer, on Firestore's clock.
}

/**
 * >>> WHY look back further than the last answer: `_at` is when a write ARRIVED, and a query sees it only
 * once it is committed. A write that arrived before the last look and was committed after it is found
 * by looking again at the two minutes before. The client waits one minute for a commit, and one it has
 * given up on may still go through, so this is twice as long.
 */
const OVERLAP_MS = 120_000;
/**
 * Bounds how long a write WITHOUT `_at` can stay unseen: one typed into Google's console or brought in with Google's
 * own import. Nothing of ours has written one since 24 Dec 2026, so 15 minutes are no longer needed (#card1369).
 */
const MAX_AGE_MS = 12 * 3_600_000;
/** So many characters of text in one kept set. Past it everything is let go, and only what is asked for is read again. */
const MAX_CHARS = 10_000_000;
/** What rows hold, roughly. A number counts as one character: it takes no room worth counting. */
const charsIn = (rows: ReadonlyMap<string, Row>) => {
  let n = 0;
  for (const r of rows.values()) for (const v of Object.values(r)) n += typeof v === "string" ? v.length : 1;
  return n;
};
/** A look that hangs is given up after this long: its readers ask by themselves, and the next look starts beside it. */
const PATIENCE_MS = 10_000;
const inTime = <T>(look: Promise<T>): Promise<T> => Promise.race([look, new Promise<never>((_, fail) => {
  setTimeout(() => fail(new Error(`no answer within ${PATIENCE_MS / 1000} seconds`)), PATIENCE_MS).unref();
})]);

/** Never changed in place: a look replaces it whole, so two looks beside each other cannot mix. */
interface Held { rows: ReadonlyMap<string, Row>; groups: ReadonlySet<string>; at: number; since: number }

export class KeptRows {
  private readonly column: string;
  private readonly source: KeptSource;
  private held: Held | null = null;
  private last: Promise<unknown> = Promise.resolve();
  private next: { groups: Set<string>; rows: Promise<ReadonlyMap<string, Row>> } | null = null;

  constructor(column: string, source: KeptSource) { this.column = column; this.source = source; }

  /**
   * The rows of these groups, as true as a query sent now.
   * >>> RULE: when it fails, the caller sends the ordinary query. What is held stays good for the next look,
   * so a failure costs one full reading and is never an error on someone's screen.
   * >>> RESTRICTION: the rows are shared; copy one before you change it.
   */
  async find(groups: readonly string[]): Promise<Readonly<Row>[]> {
    if (!this.next) {
      const asked = new Set<string>();
      const rows = inTime(this.last.then(() => { this.next = null; return this.look([...asked]); }));
      this.next = { groups: asked, rows };
      this.last = rows.catch(() => {});
    }
    for (const g of groups) this.next.groups.add(g);
    return this.of(await this.next.rows, groups);
  }

  private of(rows: ReadonlyMap<string, Row>, groups: readonly string[]): Row[] {
    const wanted = new Set<unknown>(groups);
    return [...rows.values()].filter((r) => wanted.has(r[this.column]));
  }

  private async look(groups: string[]): Promise<ReadonlyMap<string, Row>> {
    const held = this.held;
    if (!held || Date.now() - held.since > MAX_AGE_MS || charsIn(held.rows) > MAX_CHARS) return this.load(groups, null);
    const missing = groups.filter((g) => !held.groups.has(g));
    const seen = await this.source.look({ since: held.at - OVERLAP_MS, groups, missing });
    const now = { rows: new Map(held.rows), groups: new Set([...held.groups, ...missing]), at: seen.at, since: held.since };
    for (const r of seen.rows) {
      if (now.groups.has(r[this.column] as string)) now.rows.set(r.id as string, r);
      else now.rows.delete(r.id as string);
    }
    if (this.of(now.rows, groups).length !== seen.count) return this.load(groups, now);
    this.held = now;
    return now.rows;
  }

  /** Read these groups in full. What `held` has of others stays, and stays as old as it was. */
  private async load(groups: string[], held: Held | null): Promise<ReadonlyMap<string, Row>> {
    const since = held?.since ?? Date.now();
    const { rows, at } = await this.source.load(groups);
    const replaced = new Set<unknown>(groups);
    const all = new Map([...(held?.rows ?? [])].filter(([, r]) => !replaced.has(r[this.column])));
    for (const r of rows) all.set(r.id as string, r);
    this.held = { rows: all, groups: new Set([...(held?.groups ?? []), ...groups]), at: held?.at ?? at, since };
    return all;
  }
}
