/**
 * `phd pull [<session id>] [--list] [--force]`   (alias: `phd resume`)
 * Continue on this machine a Claude Code session that was synced from another one.
 *
 * >>> RESTRICTION: with no id, only a session the signed-in person owns is taken (lib/pull.mjs,
 * `defaultSession`) — never simply the newest, which anyone who may write to the project can put
 * first. `--list` names each session's owner, and pulling another person's session says that it
 * can be read here but not continued: the dashboard refuses what this machine would add to it.
 */
import { parseArgs } from "../args.mjs";
import { ago, b, bytes, dim, Fail, ok, printable, say, warn } from "../log.mjs";
import { defaultSession, localTranscriptPath, ownerOf, ownership, pullSession, remoteSessions, signedInUserId } from "../pull.mjs";
import { existsSync } from "node:fs";
import { linked, signedIn } from "./context.mjs";

// every field below comes from the dashboard: printed only through printable()
const label = (s) => printable(s.name || s.title || "(untitled session)");
const device = (s) => printable(s?.deviceName ?? "unknown device");
const OWNER = { mine: "yours", theirs: "another person's", unknown: "owner not recorded" };

export async function pull(argv, ctx) {
  const args = parseArgs(argv, { boolean: ["list", "force"] });
  const { env, cwd } = ctx;
  const { cfg, api } = signedIn(ctx);
  const link = linked(ctx, cfg);
  let id = args._[0] ?? null;

  let sessions = null;
  if (args.list || !id || id.length < 36) sessions = await remoteSessions(api, link.project);
  const myId = await signedInUserId(api);

  if (args.list) {
    if (!sessions.length) return say("  The dashboard has no synced sessions for this project yet. On the machine that has them: phd sync");
    say("");
    for (const s of sessions) {
      const here = existsSync(localTranscriptPath(env, cwd, s.id));
      const whose = ownership(s, myId);
      say(`  ${b(label(s).slice(0, 70))}${s.status === "ended" ? dim("  (ended)") : ""}  ${whose === "mine" ? ok(OWNER.mine) : warn(OWNER[whose])}`);
      say(dim(`      ${device(s)} · ${ago(s.lastActivityAt)} · ${bytes(s.byteCount ?? 0)} · ${s.turnCount ?? 0} turns${s.gitBranch ? ` · ${printable(s.gitBranch)}` : ""}${here ? " · a copy is on this machine" : ""}`));
      say(`      ${printable(s.id)}`);
    }
    say(`\n  ${dim("to continue one of yours here:")} phd pull <session id>   ${dim("(another person's can be pulled and read, not continued)")}\n`);
    return;
  }

  let chosen = null;
  if (!id) {
    chosen = defaultSession(sessions, myId);
    if (!chosen) {
      throw new Fail(sessions.length ? "none of this project's synced sessions is yours" : "the dashboard has no synced sessions for this project yet", {
        fix: sessions.length ? "phd pull --list     (every session, with its owner)\n       phd pull <session id>     (to read another person's)" : "on the machine that has them: phd sync",
      });
    }
    id = chosen.id;
    say(`  Your most recently active session of this project: ${b(label(chosen).slice(0, 70))}  ${dim(`(${device(chosen)}, ${ago(chosen.lastActivityAt)})`)}`);
  } else if (sessions) {
    // a shortened id, as `phd sync` and `phd status` print it
    const hits = sessions.filter((s) => s.id.startsWith(id));
    if (hits.length > 1) throw new Fail(`"${id}" matches ${hits.length} sessions`, { fix: "phd pull --list     and give the full id" });
    if (hits.length === 1) { chosen = hits[0]; id = chosen.id; }
  }
  // whose it is: from the list, else from the session itself
  const owner = chosen && "userId" in chosen ? chosen : await ownerOf(api, id);
  const whose = ownership(owner, myId);

  const r = await pullSession({ api, env, cwd, id, projectId: link.project, force: !!args.force });
  if (r.outcome === "identical") say(`  ${ok("✓")} already up to date  ${dim(`(${bytes(r.bytes)})`)}`);
  else if (r.outcome === "local-ahead") {
    say(`  ${warn("!")} nothing to pull — this machine is AHEAD of the dashboard (${bytes(r.localBytes)} here, ${bytes(r.bytes)} there). Nothing was changed.`);
    say(`    send what is new from here:  ${b("phd sync")}`);
  } else {
    say(`  ${ok("✓")} ${r.outcome === "written" ? "session pulled" : r.outcome === "updated" ? `session updated (+${bytes(r.bytes - r.localBytes)})` : "local copy replaced with the dashboard's"}  ${dim(`${bytes(r.bytes)} → ${r.file}`)}`);
    if (r.backup) say(`    the previous local file was kept as ${r.backup}`);
  }
  if (whose === "theirs") {
    say(`\n  ${warn("!")} This is another person's session (from ${device(owner)}). You can read it here:\n\n      ${b(`claude --resume ${id}`)}\n`);
    say(`    but it cannot be continued from here: the dashboard keeps it for its owner and will not take what this machine adds to it. To carry the work on, start a new session in this folder.\n`);
  } else {
    say(`\n  Continue it here (run in this folder):\n\n      ${b(`claude --resume ${id}`)}\n`);
    if (whose === "unknown" && myId && owner && "userId" in owner) say(dim(`  The dashboard has no owner recorded for this session (it was synced before sessions had owners): it can be continued only if it was started on one of your devices.\n`));
  }
  if (r.outcome !== "local-ahead") say(dim(`  The transcript is the other machine's, verbatim: the paths recorded in it${chosen?.cwd ? ` (${printable(chosen.cwd)})` : ""} are that machine's, not this one's.\n`));
}
