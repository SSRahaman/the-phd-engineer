/*
  The layout of a backup file, `phd-backup/1`, shared by the writer (export.ts) and the reader (check.ts):

    meta/part.json                    first: the format, when it began, the plan of what is in and what is out
    README.txt                        the same for a person who opens the file
    data/rows/<table>/<n>.ndjson      one row a line, as the database holds it
    data/docs/<collection>/<n>.ndjson and data/docs/<collection>/<part>/<n>.ndjson   {"id":"…","d":{…}} a line
    objects/<key>                     one file of the file store
    meta/summary.json                 when it ended, how much of each thing, what was left out or missing
    meta/index.ndjson                 an `IndexLine` for every file above, in this order
    meta/complete.json                last: it names the index by its SHA-256. Without it the file is cut off

  >>> RULE: people keep these files for years (ADR-021). Something may be added to the layout. A change of
  what is there already needs a new number, and the reader goes on reading the old one.
  >>> RESTRICTION: no import. The check runs this file without the dashboard.
*/

export const FORMAT = "phd-backup/1";
export const PART = "meta/part.json", README = "README.txt", SUMMARY = "meta/summary.json", INDEX = "meta/index.ndjson", COMPLETE = "meta/complete.json";

/** Stands where a credential was. A row holds only text, numbers and nothing, so an object there can mean nothing else. */
export const WITHHELD_MARK = Object.freeze({ $withheld: "in the credentials file" });

export interface IndexLine {
  path: string;
  kind: "meta" | "rows" | "docs" | "object";
  /** The table, the collection or the folder it came from. */
  source: string;
  /** Lines of a data file. */
  count?: number;
  bytes: number;
  sha256: string;
}

export interface Part {
  format: string;
  part: 1;
  began: string;
  /** The address of the dashboard it was made on. */
  dashboard: string;
  /** What is in and what is out, as it was decided when the file was made (plan.ts). */
  plan: unknown;
}

export interface Summary {
  ended: string;
  rows: Record<string, number>;
  docs: Record<string, number>;
  files: Record<string, { count: number; bytes: number }>;
  /** Files that were deleted between the list and the copy. */
  missing: string[];
  /** Found, but not in the backup: what the plan leaves out is not repeated here. */
  leftOut: { what: string; why: string }[];
}

export interface Complete {
  format: string;
  complete: true;
  index: { path: string; files: number; bytes: number; sha256: string };
}
