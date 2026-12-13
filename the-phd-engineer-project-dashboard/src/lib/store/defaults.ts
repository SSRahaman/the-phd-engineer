/**
 * The asset folders every project is seeded with. They are SYSTEM folders — a user
 * can add files to them but cannot rename or delete them (the store + the folder
 * DELETE route enforce this, and the UI hides the delete control).
 *
 * >>> WHY a single source: both the SQLite and SQL-server stores seed these, and
 * the delete-guard checks against them — one list keeps seed and guard in lock-step.
 *
 * >>> A project created before mind-maps were removed also has a `mind-map` folder. It
 * is no longer on this list, so it is now an ordinary folder: its files stay where they
 * are, and the owner may delete it like any folder they made themselves.
 */
export const DEFAULT_FOLDERS = ["assets", "icons", "live-codebase"] as const;
export const isDefaultFolder = (path: string): boolean => (DEFAULT_FOLDERS as readonly string[]).includes(path);
