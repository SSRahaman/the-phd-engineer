/**
 * `phd login [--url <dashboard>] [--token-stdin] [--name <device name>] [--no-browser]`
 * `phd logout`
 *
 * Three ways in, none of which puts a token on a command line:
 *   · the device-code flow (default) — approve in a browser, anywhere;
 *   · `PHD_TOKEN=… phd login` — a token already in the environment is checked and stored;
 *   · `phd login --token-stdin` — a token piped in (`pass show phd | phd login --token-stdin`).
 */
import { createApi, explain } from "../api.mjs";
import { parseArgs } from "../args.mjs";
import { describeToken, loadConfig, normalizeUrl, readConfigFile, saveConfig } from "../config.mjs";
import { registerDevice } from "../device.mjs";
import { readStdin } from "../hooks.mjs";
import { b, dim, Fail, ok, say } from "../log.mjs";
import { deviceLogin, openBrowser } from "../login.mjs";
import { configFile } from "../paths.mjs";
import { findLink } from "../project.mjs";
import { ask, interactive } from "./context.mjs";

export async function login(argv, { env, cwd }) {
  if (argv.some((a) => a === "--token" || a.startsWith("--token="))) {
    throw new Fail("a token must never be a command-line argument (other users on this machine can read it with `ps`, and it lands in shell history)", { fix: "phd login            (browser approval)\n       phd login --token-stdin < token-file\n       PHD_TOKEN=… phd login" });
  }
  const args = parseArgs(argv, { string: ["url", "name"], boolean: ["token-stdin", "no-browser"] });
  const cfg = loadConfig({ env, cwd });

  let url = args.url ? normalizeUrl(args.url) : cfg.url;
  if (!url) {
    // A committed .phd.json may SUGGEST the dashboard; a person has to confirm it (see lib/project.mjs).
    const hint = findLink(cwd)?.url;
    if (interactive()) url = normalizeUrl(await ask(`Dashboard URL${hint ? ` [${hint}]` : ""}: `) || hint || "");
    if (!url) throw new Fail("which dashboard?", { fix: `phd login --url ${hint || "https://<your dashboard>"}` });
  }

  let token = "", how = "", approvedName = "";
  if (args.tokenStdin) { token = (await readStdin(30_000)).trim(); how = "from stdin"; if (!token) throw new Fail("--token-stdin: nothing arrived on stdin"); }
  else if (env.PHD_TOKEN?.trim()) { token = env.PHD_TOKEN.trim(); how = "from PHD_TOKEN"; }
  else {
    const r = await deviceLogin({
      api: createApi({ url }),
      onCode: ({ userCode, uri, uriComplete, expiresIn }) => {
        say(`\n  To sign this machine in, open\n\n      ${b(uriComplete)}\n\n  and confirm the code  ${b(userCode)}   ${dim(`(or go to ${uri} and type it; valid ${Math.round(expiresIn / 60)} min)`)}\n`);
        if (!args.noBrowser && interactive() && !env.SSH_CONNECTION) openBrowser(uriComplete);
        say(dim("  Waiting for approval…"));
      },
    });
    token = r.token; how = "approved in the browser"; approvedName = r.deviceName;
  }

  // Check the token BEFORE storing it, so a typo never replaces a working sign-in.
  const api = createApi({ url, token });
  let me;
  try { me = await api.get("/api/auth/me"); }
  catch (e) { throw new Fail(`that token was not accepted by ${url}: ${explain(e)}`, { fix: "phd login" }); }

  saveConfig({ url, token }, env);
  const { deviceId, deviceName, reminted } = await registerDevice(api, env, { name: args.name || approvedName });   // --name wins, then the name given at approval
  const who = me?.user?.name || me?.user?.email || me?.name || "this token";
  say(`\n  ${ok("✓")} Signed in to ${b(url)} as ${b(who)}  ${dim(`(${describeToken(token)}, ${how}; permissions: ${(me?.scopes ?? []).join(" + ") || "unknown"})`)}`);
  say(`  ${ok("✓")} This device: ${b(deviceName)}  ${dim(deviceId)}${reminted ? dim("  (new device id — the old one belongs to another account)") : ""}`);
  say(dim(`    stored in ${configFile(env)} (mode 0600)`));
  say(`\n  Next:  ${b("phd setup")}   install the skill, the hooks and the MCP server into Claude Code\n         ${b("phd link")}    in each project folder\n`);
}

export async function logout(argv, { env, cwd }) {
  parseArgs(argv, {});
  const file = readConfigFile(env);
  if (!file.token) { say("  Not signed in (no stored token)."); if (env.PHD_TOKEN) say(dim("  PHD_TOKEN is set in this shell — unset it to stop using that token.")); return; }
  const cfg = loadConfig({ env: { ...env, PHD_TOKEN: "" }, cwd });
  // RFC 7009 revocation: best effort — the local token is forgotten whether or not the server heard.
  let revoked = false;
  if (cfg.url) { try { await createApi({ url: cfg.url, timeoutMs: 8000 }).request("POST", "/api/oauth/revoke", { form: { token: file.token }, auth: false }); revoked = true; } catch { /* offline */ } }
  saveConfig({ token: null }, env);
  say(`  ${ok("✓")} Signed out${revoked ? " — the token was revoked on the dashboard" : " locally (the dashboard could not be reached; remove the device under Access there)"}.`);
  say(dim("    The device id is kept, so signing in again shows up as the same device."));
}
