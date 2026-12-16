import os from "node:os";

/**
 * Can this dashboard show a machine at all?
 *
 * >>> WHY not on Cloud Run: there the "machine" is a container that lives for minutes and holds
 * one process. Showing it would look like information and be none. On Windows the commands this
 * reads do not exist.
 *
 * >>> WHY a file of its own: `lib/runtime.ts` asks this for every page (to decide whether the
 * navigation has a Machine entry). It must not pull in `collect.ts`, which starts processes.
 */
export function hostViewAvailable(platform: string = os.platform()): boolean {
  if (process.env.K_SERVICE) return false;
  return platform === "darwin" || platform === "linux";
}
