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
