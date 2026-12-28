import { closedRepository, repoRoot } from "../git.mjs";
/** What most commands start with: a signed-in client, the linked folder, a question on the terminal. */
import { constants } from "node:os";
import { createInterface } from "node:readline";
import { clientFor } from "../client.mjs";
import { loadConfig, requireLogin, shownUrl } from "../config.mjs";
import { isRegistered, registerDevice } from "../device.mjs";
import { err, Fail, warn } from "../log.mjs";
import { activeLink, branchOf, onlyOnBranch } from "../project.mjs";
import { readState } from "../state.mjs";

/** → `{ cfg, api }`, or a Fail that says exactly what to run. */
export function signedIn({ env, cwd }) {
  const cfg = requireLogin(loadConfig({ env, cwd }));
  return { cfg, api: clientFor(cfg, env) };
}

/** Make sure the dashboard knows this device (a token from PHD_TOKEN never went through `phd login`). → fresh cfg */
export async function withDevice({ env, cwd }, cfg, api) {
  if (!cfg.deviceId || !isRegistered(readState(env), cfg, env)) await registerDevice(api, env);
  return loadConfig({ env, cwd });
}

/** The link for this folder, or a Fail explaining why there is none. */
export function linked({ env, cwd }, cfg) {
  const { link, reason, found } = activeLink(cwd, cfg, env);
  if (link) return link;
  const away = onlyOnBranch(found);      // `phd link` changes nothing on this branch then
  // >>> the other URL came from a file in the repository: name it, never hand it over as the command to run
  if (reason === "other-dashboard") throw new Fail(`this folder's .phd.json ${away ? `on ${branchOf(found)} ` : ""}names another dashboard (${shownUrl(found.url)}) — this machine is signed in to ${cfg.url}`, { fix: `phd link     (link this folder to a project on ${cfg.url}${away ? ". Run it on that branch" : ""})\n       To use the other dashboard instead, sign in to it only if you know it is your team's: phd login --url <that dashboard>` });
  if (found) throw new Fail("Git did not say in time what the link of this folder names, so nothing was done", { fix: "run the command again" });
  throw new Fail("this folder is not linked to a dashboard project", { fix: "phd link" });
}

export const interactive = () => !!(process.stdin.isTTY && process.stdout.isTTY);

/**
 * One question on the terminal.
 * >>> RULE: Ctrl+C and Ctrl+D are never an answer. As Return they once carried out a whole plan, and with no answer at all Node printed a
 * warning about its own code. The command ends there, with one sentence and the exit code of Ctrl+C (#card1675).
 * @param {{ stopped?: string }} [o]   what is true then
 */
export function ask(question, { stopped = "Nothing was changed" } = {}) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => {
    const stop = () => { err(`\n  ${warn("○")} ${stopped}.\n`); process.exit(128 + constants.signals.SIGINT); };
    rl.once("close", stop);
    rl.question(question, (a) => { rl.off("close", stop); rl.close(); resolve(a.trim()); });
  });
}

/** Git found no repository, and one is there (`closedRepository`). */
export const notOpened = () => new Fail("Git does not open the repository of this folder", { fix: "run git status here. It says why, and often which command helps" });

export async function requireGit(root) {
  if (await repoRoot(root)) return;
  if (closedRepository(root)) throw notOpened();
  throw new Fail("Git is required for a linked project.", {fix:"Open the Git checkout and run phd link."});
}
