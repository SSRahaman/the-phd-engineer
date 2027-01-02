#!/usr/bin/env node
/**
 * `phd` — the device agent for The PhD Engineer dashboard (`the-phd-engineer` is the same command).
 *
 * This file only dispatches. Each command lives in lib/commands/, each job in its own lib/ module.
 *
 * >>> RULE (hook mode): `phd hook …` is run BY Claude Code, many times a session. It is handled
 * first and apart from everything else: only what the hook needs is loaded, a hard timer ends the
 * process at the budget whatever is still pending, the exit code is always 0, and nothing is
 * written to stderr unless PHD_DEBUG=1. A hook that hangs or fails would hang or fail the user's
 * prompt — so it may do nothing, but it may never get in the way.
 */
const argv = process.argv.slice(2);
const command = argv[0];

if (command === "hook") {
  const quiet = process.env.PHD_DEBUG !== "1";
  if (quiet) { process.removeAllListeners("warning"); process.on("warning", () => {}); }
  const bail = (e) => { if (!quiet) process.stderr.write(`[phd hook] ${e?.message ?? e}\n`); process.exit(0); };
  process.on("uncaughtException", bail);
  process.on("unhandledRejection", bail);
  const started = Date.now();
  // >>> RULE (PreToolUse, the word before a push): Claude's command waits for this answer, so nothing else is loaded, no
  // network is asked, and a command without a push is left after one look at the text (lib/gitAccount.mjs).
  if (argv[1] === "PreToolUse") {
    setTimeout(() => process.exit(0), 2000).unref();
    const text = await (await import("../lib/stdin.mjs")).readStdin();
    if (!text.includes("push")) process.exit(0);
    if (!argv.includes("--phd-managed") && (await import("../lib/settings.mjs")).hooksStatus(process.env).installed.includes(argv[1])) process.exit(0);
    const word = await (await import("../lib/gitAccount.mjs")).wordBeforePush(JSON.parse(text));
    if (word) await new Promise((written) => process.stdout.write(word + "\n", written));
    process.exit(0);
  }
  // >>> WHY (PostToolUse is answered first, and apart): it runs after EVERY tool call, and nearly
  // every time the answer is "this session was uploaded a moment ago". That answer needs one
  // file's time (lib/liveTick.mjs), not the hook module and everything it imports — so it is
  // given before they are loaded. Measured on the machine this was written on (median of 21
  // runs): about 34 ms for this path against about 55 ms for a hook that loads lib/hooks.mjs and
  // then has nothing to do — a bare `node` start is about 24 ms of both.
  let raw = null;
  if (argv[1] === "PostToolUse") {
    const [{ readStdin }, { liveDue }] = await Promise.all([import("../lib/stdin.mjs"), import("../lib/liveTick.mjs")]).catch(bail);
    raw = await readStdin();
    let sessionId = null;
    try { sessionId = JSON.parse(raw)?.session_id; } catch { /* not JSON: no session id, nothing to upload */ }
    if (!liveDue(process.env, sessionId) && !/WebFetch|WebSearch|fetch/i.test(raw)) process.exit(0);
  }
  const hooks = await import("../lib/hooks.mjs").catch(bail);
  if (argv[1] === "--worker") {
    await hooks.runWorker(process.env).catch(() => {});
    process.exit(0);
  }
  setTimeout(() => process.exit(0), hooks.budgetMs(process.env)).unref();
  let out = "";
  try {
    // The plugin's hooks.json and `phd setup` can both be present. The entries setup wrote carry
    // `--phd-managed`; an unmarked run (the plugin's) stands down when a marked one exists for the
    // same event — otherwise every prompt would be logged, and every brief injected, twice.
    if (!argv.includes("--phd-managed")) {
      const { hooksStatus } = await import("../lib/settings.mjs");
      if (hooksStatus(process.env).installed.includes(argv[1])) process.exit(0);
    }
    raw ??= await hooks.readStdin();
    let input = {};
    try { input = raw.trim() ? JSON.parse(raw) : {}; } catch { input = {}; }
    out = await hooks.handleHook(argv[1] ?? "", input, { env: process.env, started });
  } catch (e) {
    if (!quiet) { const { redact } = await import("../lib/log.mjs"); process.stderr.write(`[phd hook] ${redact(e)}\n`); }
  }
  // one write, then leave — a pending socket must not keep the process (and Claude Code) waiting
  if (out) process.stdout.write(out + "\n", () => process.exit(0)); else process.exit(0);
} else {
  await main();
}

async function main() {
  const { Fail, b, bad, dim, err, say } = await import("../lib/log.mjs");
  // >>> WHY: head can close stdout while queued writes drain. Preserve cleanup and any
  // command failure. Hooks and MCP manage their own protocol streams.
  if (command !== "mcp") process.stdout.on("error", (e) => {
    if (e.code === "EPIPE") return;
    err(bad("Could not write command output."), e);
    process.exitCode ||= 1;
  });
  const ctx = { env: process.env, cwd: process.cwd() };
  const rest = argv.slice(1);
  const HELP = `
  ${b("phd")} — the device agent for The PhD Engineer dashboard

  ${b("Sign in")}
    phd login [--url <dashboard>]     approve in a browser (device code); also: --token-stdin, or PHD_TOKEN in the environment
    phd logout                        forget (and revoke) this machine's token
    phd status                        who am I, which project is this folder, last sync times
    phd doctor                        check URL, token, hooks, MCP, Node — and print the exact fixes

  ${b("Wire up Claude Code")}  ${dim("(once per machine)")}
    phd setup [--stdio] [--no-mcp]    install the skill, the hooks and the MCP server
    phd setup --update                bring the installed skill and hooks to this version, and send the dashboard
                                      what it does not have yet of your linked folders
    phd setup --remove                take out exactly what setup added

  ${b("Per project")}
    phd link [--project <ref>] [--create "<name>"] [--framework <f>]
                                      tie this folder to a project (writes .phd.json — commit it)
    phd link --all [--check] [--yes]  the same for a folder with several services, or a Frappe bench,
                                      in one go. It shows the plan and asks first (--check only shows it)
    phd unlink ["<folder>" …] [--check]
                                      take out what was linked by mistake. It asks what happens with the project,
                                      and your files stay as they are
    phd index [--app <frappe app>]    send the code index (+ Rust / Frappe facets, and what your own
                                      Frappe apps offer: their functions and DocTypes)
    phd context show [--json]          read the last project context, even offline
    phd context sync | status | pull    refresh project context, SOP, prompt and docs
    phd docs sync [--delete]          sync documentation, optionally confirm local removals
    phd docs status                    compare this checkout and the dashboard
    phd docs pull [--accept-cloud]     download changes, optionally resolve conflicts with backups
    phd context start | stop           background sync: look for changes every minute, also while nobody works
    phd docs watch                     the same in this terminal, until Ctrl+C
    phd git [--fetch]                 send the git state (never fetches unless --fetch)
    phd git account                   which GitHub or GitLab account Git uses in this folder, and which one the project uses
    phd git account <login name> [--name "…"] [--email "…"]
                                      use that account in this folder, and change nothing else on this computer
    phd git account --all             the same for every service of a master folder, or every app of a bench
    phd sync [--all] [--session <id>] upload Claude Code transcripts + the .claude files report
                                      (--session: one of them, to the project of the folder it ran in)
    phd pull [<session id>] [--list [--all]] [--force]
                                      continue a session from another machine here (then: claude --resume <id>);
                                      the paths inside the transcript stay that machine's   (alias: phd resume)

  ${b("Claude conversations")}  ${dim("(every one on this computer, whichever Claude account is signed in)")}
    phd sessions [<words>] [--starred] [--here] [--all]
                                      the list: name, folder and id of each. A number opens one in its own folder
                                      (--here: only of this folder; --all: also the older ones and those of claude -p)
    phd sessions --cloud              those of all your computers, from the dashboard
    phd sessions open [<name or id>] [--fork] [--here] [-- <for claude>]
                                      continue one, the latest without a name. One from another computer is brought here first
                                      (--fork: as a copy; --here: in this folder; -- -p "…": ask one question)
    phd sessions name <name or id> "<new name>"
    phd sessions star | unstar <name or id>
    phd sessions send <name or id>    send one to the dashboard now

  ${b("Skills library")}  ${dim("(skills kept in the dashboard's storage)")}
    phd skills [list]                 the library, and what is installed on this machine
    phd skills install <name>… | --all [--project] [--lite | --full]
                                      put a skill where Claude Code loads it (--project: this repo's .claude/skills)
    phd skills update [<name>…] [--check]
                                      bring every installed skill to its published version
    phd skills remove <name>…         take one off this machine (files you changed are kept)
    phd skills status                 what is behind, what you changed locally
    phd skills sync                   download missing or changed global skills marked for auto-sync now
    phd skills sync <name>… [--check] [--note "…"] [--add] [--delete]
                                      one skill, the same here and in the library: gets the newer version, or sends yours
                                      for the owner to publish; stops when both changed (--check: only say what would happen;
                                      --add: also send files you added; --delete: files missing here leave the skill)
    phd skills auto [on | off]        update marked global skills when a Claude session starts
    phd skills push <folder> [--name n] [--note "…"] [--check] [--keep | --delete] [--add]
                                      send a skill folder to the library, any size (--check: only show what would go;
                                      --keep, --delete: large files of the skill that are not in the folder stay in it, or leave it;
                                      --add: send files that look like a key or password too)
    phd skills fetch <name> [<path>…] bring a large file a lite install left in the cloud (no path: list them)
    phd skills which [--json]         the stack this folder is built on and the guides to read first (needs no dashboard)

  ${b("Run by Claude Code")}
    phd hook <Event>                  SessionStart · UserPromptSubmit · PreToolUse · PostToolUse · PreCompact · Stop · SessionEnd
    phd mcp                           MCP server on stdio (a proxy to the dashboard + 4 local tools)

  ${dim("State: ~/.config/phd/{config.json,state.json}   Env: PHD_URL, PHD_TOKEN, PHD_DEBUG=1")}
`;
  try {
    switch (command) {
      case "login": return await (await import("../lib/commands/login.mjs")).login(rest, ctx);
      case "logout": return await (await import("../lib/commands/login.mjs")).logout(rest, ctx);
      case "status": return await (await import("../lib/commands/status.mjs")).status(rest, ctx);
      case "doctor": return await (await import("../lib/commands/status.mjs")).doctor(rest, ctx);
      case "link": return await (await import("../lib/commands/link.mjs")).link(rest, ctx);
      case "unlink": return await (await import("../lib/commands/unlink.mjs")).unlink(rest, ctx);
      case "index": return await (await import("../lib/commands/push.mjs")).index(rest, ctx);
      case "context": case "docs": return await (await import("../lib/commands/docs.mjs")).docs(rest, ctx);
      case "git":
        if (rest[0] === "account") return await (await import("../lib/commands/gitAccount.mjs")).gitAccount(rest.slice(1), ctx);
        return await (await import("../lib/commands/push.mjs")).git(rest, ctx);
      case "sync": return await (await import("../lib/commands/push.mjs")).sync(rest, ctx);
      case "sessions": return await (await import("../lib/commands/sessions.mjs")).sessions(rest, ctx);
      case "pull": case "resume": return await (await import("../lib/commands/pull.mjs")).pull(rest, ctx);
      case "skills": return await (await import("../lib/commands/skills.mjs")).skills(rest, ctx);
      case "setup": return await (await import("../lib/commands/setup.mjs")).setup(rest, ctx);
      case "mcp": return await (await import("../lib/mcp.mjs")).serveMcp(ctx);
      case "--version": case "-v": case "version": return say((await import("../lib/api.mjs")).agentVersion());
      case undefined: case "help": case "--help": case "-h": return say(HELP);
      default: throw new Fail(`unknown command: ${command}`, { fix: "phd help" });
    }
  } catch (e) {
    const { ApiError, explain, fromDisk } = await import("../lib/api.mjs");
    if (e instanceof Fail) { err(`\n  ${bad("✗")} ${e.message}${e.fix ? `\n    fix: ${e.fix}` : ""}\n`); process.exitCode = e.exitCode; }
    else if (e instanceof ApiError || fromDisk(e)) { err(`\n  ${bad("✗")} ${explain(e)}\n`); process.exitCode = 1; }
    else { err(`\n  ${bad("✗")} ${e?.stack ?? e}\n`); process.exitCode = 1; }
  }
}
