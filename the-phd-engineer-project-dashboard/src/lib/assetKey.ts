import { ODD_IN_ASSETS } from "./fileName";

/**
 * The folder an asset goes into, from the name somebody asked for; "" when nothing of it is left. It keeps its letters in every script.
 * >>> WHY "." and empty parts go: the object store leaves them out of a key (`objectKey.ts`). "./icons" was a folder of its
 * own beside "icons", with the same place for a file, so a file moved there replaced another asset's (#card1566).
 */
export function assetFolder(asked: string): string {
  return asked.normalize("NFC").replace(/\.\./g, "").split("/").map((part) => part.replace(ODD_IN_ASSETS, "")).filter((part) => part && part !== ".").join("/");
}
