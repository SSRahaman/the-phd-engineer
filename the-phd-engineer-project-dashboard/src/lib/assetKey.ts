/**
 * Where an asset's bytes live in the object store — composed in ONE place.
 *
 * >>> WHY it is shared: the upload route namespaced app-scoped assets under `_app/<app>/`, and the
 * move route rebuilt the key without that segment. Moving a Frappe app's file therefore wrote it
 * over the bench-scope path of the same name — and then deleted the original. Two call sites
 * composing "the same" string is exactly how that happens; there is now only one.
 */
export function assetKey(projectId: string, app: string | null | undefined, folder: string, name: string): string {
  return `assets/${projectId}/${app ? `_app/${app}/` : ""}${folder}/${name}`;
}

/**
 * The folder an asset goes into, from the name somebody asked for; "" when nothing of it is left.
 * >>> WHY "." and empty parts go: the object store leaves them out of a key (`objectKey.ts`). "./icons" was a folder of its
 * own beside "icons", with the same place for a file, so a file moved there replaced another asset's (#card1566).
 */
export function assetFolder(asked: string): string {
  return asked.replace(/\.\./g, "").replace(/[^a-zA-Z0-9._/-]/g, "").split("/").filter((part) => part && part !== ".").join("/");
}
