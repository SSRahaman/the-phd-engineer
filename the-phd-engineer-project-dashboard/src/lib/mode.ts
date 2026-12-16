/**
 * The one definition of "local or hosted?" — a leaf module with NO imports.
 *
 * >>> WHY a separate file from runtime.ts: config.ts needs the mode to pick its defaults
 * (hosted → Firestore + Cloud Storage, a scratch dir under /tmp) and runtime.ts needs the config
 * to describe the backends. Putting the mode test in either one would make them import each
 * other. It lives here; both import it; runtime.ts re-exports it for everyone else.
 *
 * >>> RULE: read `process.env` at CALL time, never at module load — tests and the deploy
 * self-check flip PHD_MODE between calls.
 */

export type RuntimeMode = "local" | "hosted";

export function runtimeMode(): RuntimeMode {
  const forced = (process.env.PHD_MODE || "").trim().toLowerCase();
  if (forced === "hosted" || forced === "local") return forced;
  // K_SERVICE is set by Cloud Run on every revision — the one signal that needs no configuration.
  return process.env.K_SERVICE ? "hosted" : "local";
}

/**
 * Does this machine's disk outlive the process? (`PHD_DISK_DURABLE=1`)
 *
 * >>> WHY anyone has to say so: a hosted dashboard normally runs on Cloud Run, where the disk is
 * memory and is gone with the instance — so hosted mode refuses to keep its only copy of
 * anything on local disk. A Mac mini or a rented server with a real disk is the opposite case,
 * and nothing the process can measure tells the two apart. The owner states it once.
 * >>> RULE: only the exact value `1` means yes. `loadConfig()` refuses any other spelling
 * (`true`, `yes`) loudly, so a typo is never read as "no" and never as "yes".
 */
export function diskIsDurable(): boolean {
  return (process.env.PHD_DISK_DURABLE || "").trim() === "1";
}
