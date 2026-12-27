import { closedRepository, repoRoot } from "../git.mjs";
/** What most commands start with: a signed-in client, the linked folder, a question on the terminal. */
import { createInterface } from "node:readline";
import { clientFor } from "../client.mjs";
import { loadConfig, requireLogin, shownUrl } from "../config.mjs";
import { isRegistered, registerDevice } from "../device.mjs";
import { Fail } from "../log.mjs";
import { activeLink } from "../project.mjs";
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
export function linked({ cwd }, cfg) {
  const { link, reason, found } = activeLink(cwd, cfg);
  if (link) return link;
  // >>> the other URL came from a file in the repository: name it, never hand it over as the command to run
  if (reason === "other-dashboard") throw new Fail(`this folder's .phd.json names another dashboard (${shownUrl(found.url)}) — this machine is signed in to ${cfg.url}`, { fix: `phd link     (link this folder to a project on ${cfg.url})\n       To use the other dashboard instead, sign in to it only if you know it is your team's: phd login --url <that dashboard>` });
  throw new Fail("this folder is not linked to a dashboard project", { fix: "phd link" });
}

export const interactive = () => !!(process.stdin.isTTY && process.stdout.isTTY);

/** `ended`: the answer when there is none, because somebody pressed Ctrl+D or Ctrl+C. Without it the command ends there. */
export function ask(question, { ended } = {}) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => {
    if (ended !== undefined) rl.once("close", () => resolve(ended));
    rl.question(question, (a) => { resolve(a.trim()); rl.close(); });
  });
}

/** Git found no repository, and one is there (`closedRepository`). */
export const notOpened = () => new Fail("Git does not open the repository of this folder", { fix: "run git status here. It says why, and often which command helps" });

export async function requireGit(root) {
  if (await repoRoot(root)) return;
  if (closedRepository(root)) throw notOpened();
  throw new Fail("Git is required for a linked project.", {fix:"Open the Git checkout and run phd link."});
}
