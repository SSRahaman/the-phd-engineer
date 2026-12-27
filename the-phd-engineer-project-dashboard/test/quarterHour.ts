/*
  The limits on sign-ins, tokens and downloads count in windows of 15 or 60 minutes that begin with the clock
  (`bucketId` in src/lib/auth/audit.ts). A test that fills one while a quarter of an hour ends counts in two of
  them and finds no refusal: two failed in that way on 27 Dec 2026 at 16:00 (#card1570).
  A test file that expects a 429 imports this first. Near the end of a window its clock runs ahead, in the next one.
*/
const QUARTER = 900_000, left = QUARTER - (Date.now() % QUARTER);
/** More than the slowest of these files takes on a busy computer with PostgreSQL. */
const ENOUGH = 60_000;
if (left < ENOUGH) {
  const now = Date.now.bind(Date), ahead = () => now() + left;
  globalThis.Date = new Proxy(Date, {
    construct: (D, args) => (args.length ? Reflect.construct(D, args) as Date : new D(ahead())),
    get: (D, key) => (key === "now" ? ahead : Reflect.get(D, key)),
  });
}

export {};
