/** How often a change is tried. Each refusal means that somebody else's was stored. */
const MAX_TRIES = 10;

/**
 * The changes of one object, one after the other (`ObjectStore.change`). `attempt` answers false when another process
 * stored something meanwhile, and is called again.
 *
 * >>> WHY a queue as well as the condition that a bucket checks: a folder on a disk knows no condition, and some
 * S3 services ignore it. There the dashboard is one process, so the queue is all it needs. On Cloud Run several
 * run side by side, and the condition decides.
 */
export class Turns {
  private readonly last = new Map<string, Promise<void>>();

  async take(name: string, attempt: () => Promise<boolean>): Promise<void> {
    const before = this.last.get(name);
    const mine = (async () => {
      await before?.catch(() => {});            // its own caller hears of it
      for (let tries = 1; !(await attempt()); tries++) {
        if (tries === MAX_TRIES) throw new Error(`${JSON.stringify(name)} was not saved: it was changed by someone else each time it was about to be stored. Try again.`);
      }
    })();
    this.last.set(name, mine);
    try { await mine; } finally { if (this.last.get(name) === mine) this.last.delete(name); }
  }
}
