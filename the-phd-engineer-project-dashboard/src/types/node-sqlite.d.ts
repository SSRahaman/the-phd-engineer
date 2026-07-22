/**
 * Ambient types for Node's built-in `node:sqlite` (still shipping without bundled
 * @types). Declares only the synchronous subset the SqliteStore adapter uses.
 * >>> WHY here: keeps full type-checking everywhere else instead of an `any`-cast
 * at the import. Widen this if the adapter starts using more of the API.
 */
declare module "node:sqlite" {
  interface StatementSync {
    run(...params: unknown[]): { changes: number | bigint; lastInsertRowid: number | bigint };
    get(...params: unknown[]): unknown;
    all(...params: unknown[]): unknown[];
  }
  export class DatabaseSync {
    constructor(location: string, options?: { readOnly?: boolean });
    exec(sql: string): void;
    prepare(sql: string): StatementSync;
    close(): void;
  }
}
