/** What most commands start with: a signed-in client, the linked folder, a question on the terminal. */
import { createInterface } from "node:readline";
import { createApi } from "../api.mjs";
import { loadConfig, requireLogin } from "../config.mjs";
import { isRegistered, registerDevice } from "../device.mjs";
import { Fail } from "../log.mjs";
import { activeLink } from "../project.mjs";
import { readState } from "../state.mjs";

/** → `{ cfg, api }`, or a Fail that says exactly what to run. */
export function signedIn({ env, cwd }) {
  const cfg = requireLogin(loadConfig({ env, cwd }));
  return { cfg, api: createApi({ url: cfg.url, token: cfg.token }) };
}

/** Make sure the dashboard knows this device (a token from PHD_TOKEN never went through `phd login`). → fresh cfg */
export async function withDevice({ env, cwd }, cfg, api) {
  if (!cfg.deviceId || !isRegistered(readState(env), cfg)) await registerDevice(api, env);
  return loadConfig({ env, cwd });
}

/** The link for this folder, or a Fail explaining why there is none. */
export function linked({ cwd }, cfg) {
  const { link, reason, found } = activeLink(cwd, cfg);
  if (link) return link;
  if (reason === "other-dashboard") throw new Fail(`this folder is linked to another dashboard (${found.url}) — this machine is signed in to ${cfg.url}`, { fix: `phd login --url ${found.url}     (or re-link it here: phd link)` });
  throw new Fail("this folder is not linked to a dashboard project", { fix: "phd link" });
}

export const interactive = () => !!(process.stdin.isTTY && process.stdout.isTTY);

export function ask(question) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => rl.question(question, (a) => { rl.close(); resolve(a.trim()); }));
}
