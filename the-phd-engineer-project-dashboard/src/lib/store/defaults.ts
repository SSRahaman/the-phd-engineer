/**
 * The asset folders every project is seeded with. They are SYSTEM folders — a user
 * can add files to them but cannot rename or delete them (the store + the folder
 * DELETE route enforce this, and the UI hides the delete control). `mind-map` holds
 * assets for the project's AI-drawn mind-maps.
 *
 * >>> WHY a single source: both the SQLite and SQL-server stores seed these, and
 * the delete-guard checks against them — one list keeps seed and guard in lock-step.
 */
export const DEFAULT_FOLDERS = ["assets", "icons", "live-codebase", "mind-map"] as const;
export const isDefaultFolder = (path: string): boolean => (DEFAULT_FOLDERS as readonly string[]).includes(path);
