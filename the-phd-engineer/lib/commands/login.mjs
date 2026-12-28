/**
 * `phd login [--url <dashboard>] [--token-stdin] [--name <device name>] [--no-browser]`
 * `phd logout`
 *
 * Three ways in, none of which puts a token on a command line:
 *   · the device-code flow (default) — approve in a browser, anywhere;
 *   · `PHD_TOKEN=… phd login` — a token already in the environment is checked and stored;
 *   · `phd login --token-stdin` — a token piped in (`pass show phd | phd login --token-stdin`).
 */
import { createApi, explain, isPaused } from "../api.mjs";
import { parseArgs } from "../args.mjs";
import { describeToken, loadConfig, normalizeUrl, readConfigFile, saveConfig, shownUrl } from "../config.mjs";
import { registerDevice } from "../device.mjs";
import { forgetContexts } from "../documentation.mjs";
import { readStdin } from "../hooks.mjs";
import { b, dim, Fail, ok, say, warn } from "../log.mjs";
import { deviceLogin, openBrowser, printable } from "../login.mjs";
import { configFile } from "../paths.mjs";
import { findLink } from "../project.mjs";
import { startReceiver } from "../receiver.mjs";
import { ask, interactive } from "./context.mjs";

/**
 * Which dashboard to sign in to: `--url`, else the one this machine already uses (environment or
 * config file), else ASK.
 *
 * >>> RESTRICTION: a URL found in a file of the working tree (`.phd.json`) is a SUGGESTION from
 * whoever committed it. It is never taken by default — not by pressing Enter, and never without a
 * terminal. The person has to type `yes` for it, or type a URL themselves. Signing in to a
 * stranger's server would send it every prompt and transcript from then on.
 * @param {{ argUrl?: string, configured: string, hint: string, tty: boolean, ask: (q: string) => Promise<string> }} o
 * @returns {Promise<string>} a normalized dashboard URL
 */
export async function chooseDashboard({ argUrl, configured, hint, tty, ask: question }) {
  if (argUrl) return normalizeUrl(argUrl);
  if (configured) return configured;
  let suggested = "";
  try { suggested = hint ? normalizeUrl(hint) : ""; } catch { suggested = ""; }
  if (!tty) {
    throw new Fail(suggested
      ? `which dashboard? This folder's .phd.json names ${suggested}, but a URL from a file in the repository is only used when you confirm it`
      : "which dashboard?", { fix: "phd login --url https://<your dashboard>" });
  }
  if (suggested) {
    say(`\n  This folder's .phd.json names the dashboard ${b(suggested)}.`);
    say(dim("  Whoever committed the repository wrote that file. Sign in there only if it is your team's dashboard."));
    const answer = await question(`  Type yes to sign in to ${suggested}, or type another dashboard URL: `);
    if (/^y(es)?$/i.test(answer)) return suggested;
    if (answer && !/^no?$/i.test(answer)) return normalizeUrl(answer);
    throw new Fail("no dashboard chosen", { fix: "phd login --url https://<your dashboard>" });
  }
  const url = normalizeUrl(await question("Dashboard URL: "));
  if (!url) throw new Fail("which dashboard?", { fix: "phd login --url https://<your dashboard>" });
  return url;
}

export async function login(argv, { env, cwd }) {
  if (argv.some((a) => a === "--token" || a.startsWith("--token="))) {
    throw new Fail("a token must never be a command-line argument (other users on this machine can read it with `ps`, and it lands in shell history)", { fix: "phd login            (browser approval)\n       phd login --token-stdin < token-file\n       PHD_TOKEN=… phd login" });
  }
  const args = parseArgs(argv, { string: ["url", "name"], boolean: ["token-stdin", "no-browser"] });
  const cfg = loadConfig({ env, cwd });

  const url = await chooseDashboard({ argUrl: args.url, configured: cfg.url, hint: findLink(cwd, env)?.url ?? "", tty: interactive(), ask });

  let token = "", how = "", approvedName = "";
  if (args.tokenStdin) { token = (await readStdin(30_000)).trim(); how = "from stdin"; if (!token) throw new Fail("--token-stdin: nothing arrived on stdin"); }
  else if (env.PHD_TOKEN?.trim()) { token = env.PHD_TOKEN.trim(); how = "from PHD_TOKEN"; }
  else {
    const r = await deviceLogin({
      api: createApi({ url }),
      // `uri` / `uriComplete` are built from `url` (the dashboard chosen above), never taken from the server (lib/login.mjs)
      onCode: ({ userCode, uri, uriComplete, expiresIn }) => {
        say(`\n  To sign this machine in, open\n\n      ${b(printable(uriComplete))}\n\n  and confirm the code  ${b(printable(userCode))}   ${dim(`(or go to ${printable(uri)} and type it; valid ${Math.round(expiresIn / 60)} min)`)}\n`);
        if (!args.noBrowser && interactive() && !env.SSH_CONNECTION && !openBrowser(uriComplete, url)) {
          say(dim("  (No browser was opened: open the link above yourself.)"));
        }
        say(dim("  Waiting for approval…"));
      },
    });
    token = r.token; how = "approved in the browser"; approvedName = r.deviceName;
  }

  // Check the token BEFORE storing it, so a typo never replaces a working sign-in.
  const api = createApi({ url, token });
  let me;
  try { me = await api.get("/api/auth/me"); }
  catch (e) { throw isPaused(e) ? e : new Fail(`that token was not accepted by ${url}: ${explain(e)}`, { fix: "phd login" }); }

  saveConfig({ url, token }, env);
  const left = forgetContexts(env);      // they came with the sign-in before this one (lib/client.mjs)
  const { deviceId, deviceName, reminted } = await registerDevice(api, env, { name: args.name || approvedName });   // --name wins, then the name given at approval
  const saved = loadConfig({ env, cwd });
  startReceiver(env, saved);             // it ended with the last sign-out, where a person had switched it on
  const who = printable(me?.user?.name || me?.user?.email || me?.name || "this token");
  say(`\n  ${ok("✓")} Signed in to ${b(url)} as ${b(who)}  ${dim(`(${describeToken(token)}, ${how}; permissions: ${printable((me?.scopes ?? []).join(" + ")) || "unknown"})`)}`);
  say(`  ${ok("✓")} This device: ${b(printable(deviceName))}  ${dim(deviceId)}${reminted ? dim("  (new device id — the old one belongs to another account)") : ""}`);
  say(dim(`    stored in ${configFile(env)} (mode 0600)`));
  nameLeft(left);
  say(`\n  Next:  ${b("phd setup")}   install the skill, the hooks and the MCP server into Claude Code\n         ${b("phd link")}    in each project folder\n`);
}

export async function logout(argv, { env }) {
  parseArgs(argv, {});
  const file = readConfigFile(env);
  if (!file.token) { say("  Not signed in (no stored token)."); if (env.PHD_TOKEN) say(dim("  PHD_TOKEN is set in this shell — unset it to stop using that token.")); return; }
  // >>> RESTRICTION: the stored token is revoked at the dashboard it was stored FOR (config.json's
  // own url) — never at PHD_URL, which may name another server (lib/config.mjs, loadConfig).
  let ownUrl = "";
  try { ownUrl = normalizeUrl(typeof file.url === "string" ? file.url : ""); } catch { ownUrl = ""; }
  // >>> RULE: never say that a token from Access was revoked. The dashboard ignores it here, because the token can be in use on
  // other computers and only a person ends it, in Access.
  const key = describeToken(file.token) === "API token";
  // RFC 7009 revocation: best effort — the local token is forgotten whether or not the server heard.
  let revoked = false;
  if (ownUrl && !key) { try { await createApi({ url: ownUrl, timeoutMs: 8000 }).request("POST", "/api/oauth/revoke", { form: { token: file.token }, auth: false }); revoked = true; } catch { /* offline */ } }
  saveConfig({ token: null }, env);
  const left = forgetContexts(env);
  say(`  ${ok("✓")} Signed out${key ? " on this computer" : revoked ? " — the token was revoked on the dashboard" : " locally (the dashboard could not be reached; remove the device under Access there)"}.`);
  if (key) say(warn(`  ! The token itself still works. If nothing else uses it, revoke it in Access, under Tokens${ownUrl ? `: ${shownUrl(ownUrl)}/access?tab=tokens` : ""}`));
  say(dim("    The device id is kept, so signing in again shows up as the same device."));
  nameLeft(left);
}

/** The copies of projects that phd may not delete: the person has to know that they are still there. */
function nameLeft(files) {
  for (const f of files) say(warn(`  ! A copy of a project from the last sign-in is still here, because phd may not delete it: ${f}\n    Delete it yourself.`));
}
