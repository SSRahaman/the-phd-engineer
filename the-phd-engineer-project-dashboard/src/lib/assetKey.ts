import { assetFolderPart } from "./fileName";

/**
 * The folder an asset goes into, from the name somebody asked for; "" when nothing of it is left. It keeps its letters in every script.
 * >>> WHY "." and empty parts go: the object store leaves them out of a key (`objectKey.ts`). "./icons" was a folder of its
 * own beside "icons", with the same place for a file, so a file moved there replaced another asset's (#card1566).
 */
export function assetFolder(asked: string): string {
  return asked.split("/").map(assetFolderPart).filter((part) => part && part !== ".").join("/");
}
/** What a route answers when nothing of the name is left. A file that was sent there went into "assets", and the answer was "ok" (#card1797). */
export const NO_FOLDER = "A folder name is required (letters, numbers, - _ /). Nothing was saved.";
