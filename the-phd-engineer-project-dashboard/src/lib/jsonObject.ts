import "server-only";
import { getObjectStore } from "./store";

/*
  A value that is kept as ONE JSON object of the store: the list of product notes, the descriptions of a project's
  features, the saved texts of its prompt.

  >>> RULE: what cannot be READ is an error here, never "nothing is stored" (#card1655). The page then says that it could
  not be loaded. Taken for empty it was shown as empty, and the next save stored that.
  A text that is no JSON counts as nothing, or nobody could ever save over it.
*/
const parsed = <T>(bytes: Buffer | null, none: T): T => {
  try { return bytes ? (JSON.parse(bytes.toString("utf8")) as T) : none; } catch { return none; }
};

export const readJsonObject = async <T>(key: string, none: T): Promise<T> => parsed(await getObjectStore().get(key), none);

/** Stores what `next` makes of the value, and answers it. Of two changes at the same moment both count (`ObjectStore.change`). */
export async function changeJsonObject<T>(key: string, none: T, next: (now: T) => T): Promise<T> {
  let stored = none;
  await getObjectStore().change(key, (bytes) => JSON.stringify((stored = next(parsed(bytes, none)))), "application/json");
  return stored;
}
