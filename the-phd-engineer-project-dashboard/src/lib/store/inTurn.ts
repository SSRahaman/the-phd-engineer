/**
 * How long a change is tried. Each refusal means that somebody else's was stored, or that the storage takes no more now:
 * Cloud Storage takes about one write of the same object a second. Ten tries were not enough for three servers (#card1655).
 * >>> RULE: less than `LIMIT_MS` of components/board/api.ts. The page has given up by then, and nobody reads the sentence below.
 */
export const TRY_FOR_MS = 20_000;

/**
 * The changes of one object, one after the other (`ObjectStore.change`). `attempt` answers false when nothing was
 * stored, because another process was faster, and is called again.
 *
 * >>> WHY a queue as well as the condition that a bucket checks: a folder on a disk knows no condition, and some
 * S3 services ignore it. There the dashboard is one process, so the queue is all it needs. On Cloud Run several
 * run side by side, and the condition decides.
 */
export class Turns {
  private readonly last = new Map<string, Promise<void>>();
  private readonly tryForMs: number;
  constructor(tryForMs = TRY_FOR_MS) { this.tryForMs = tryForMs; }

  async take(name: string, attempt: () => Promise<boolean>): Promise<void> {
    const before = this.last.get(name);
    const mine = (async () => {
      await before?.catch(() => {});            // its own caller hears of it
      const until = Date.now() + this.tryForMs;
      for (let tries = 1; !(await attempt()); tries++) {
        if (Date.now() > until) throw new Error(`${JSON.stringify(name)} was not saved: too many others were changing it at the same time. Try again.`);
        // By chance, or those who were refused together would all come back together.
        await new Promise((resolve) => setTimeout(resolve, Math.random() * Math.min(20 * tries, 500)));
      }
    })();
    this.last.set(name, mine);
    try { await mine; } finally { if (this.last.get(name) === mine) this.last.delete(name); }
  }
}
