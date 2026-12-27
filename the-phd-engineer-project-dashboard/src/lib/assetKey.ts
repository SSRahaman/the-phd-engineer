/**
 * The folder an asset goes into, from the name somebody asked for; "" when nothing of it is left.
 * >>> WHY "." and empty parts go: the object store leaves them out of a key (`objectKey.ts`). "./icons" was a folder of its
 * own beside "icons", with the same place for a file, so a file moved there replaced another asset's (#card1566).
 */
export function assetFolder(asked: string): string {
  return asked.replace(/\.\./g, "").replace(/[^a-zA-Z0-9._/-]/g, "").split("/").filter((part) => part && part !== ".").join("/");
}
