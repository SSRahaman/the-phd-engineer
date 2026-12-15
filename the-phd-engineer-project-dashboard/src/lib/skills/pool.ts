/**
 * Run `fn` over `items`, at most `limit` at a time.
 *
 * >>> WHY this exists: the skills library works file by file (thousands of files in one skill),
 * and every file is a round trip to the bucket. One at a time is slow; all at once opens thousands
 * of connections. A small fixed number in flight is the middle.
 *
 * >>> RULE: the first failure wins. Nothing new is started after it, the calls already in flight
 * are allowed to finish, and then that first error is thrown. A caller that must delete nothing
 * when the picture is incomplete (gc.ts) can rely on this: a rejection means "not all of them ran".
 */
export async function eachLimit<T>(items: readonly T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  let failed = false;
  let failure: unknown;
  const worker = async (): Promise<void> => {
    while (!failed && next < items.length) {
      const item = items[next++];
      try {
        await fn(item);
      } catch (e) {
        if (!failed) { failed = true; failure = e; }
      }
    }
  };
  const workers = Math.max(1, Math.min(Math.floor(limit) || 1, items.length));
  await Promise.all(Array.from({ length: workers }, worker));
  if (failed) throw failure;
}
