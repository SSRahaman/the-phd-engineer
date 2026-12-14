/**
 * `phd pull [<session id>] [--list] [--force]`   (alias: `phd resume`)
 * Continue on this machine a Claude Code session that was synced from another one.
 */
import { parseArgs } from "../args.mjs";
import { ago, b, bytes, dim, Fail, ok, say, warn } from "../log.mjs";
import { localTranscriptPath, pullSession, remoteSessions } from "../pull.mjs";
import { existsSync } from "node:fs";
import { linked, signedIn } from "./context.mjs";

const label = (s) => s.name || s.title || "(untitled session)";

export async function pull(argv, ctx) {
  const args = parseArgs(argv, { boolean: ["list", "force"] });
  const { env, cwd } = ctx;
  const { cfg, api } = signedIn(ctx);
  const link = linked(ctx, cfg);
  let id = args._[0] ?? null;

  let sessions = null;
  if (args.list || !id || id.length < 36) sessions = await remoteSessions(api, link.project);

  if (args.list) {
    if (!sessions.length) return say("  The dashboard has no synced sessions for this project yet. On the machine that has them: phd sync");
    say("");
    for (const s of sessions) {
      const here = existsSync(localTranscriptPath(env, cwd, s.id));
      say(`  ${b(label(s).slice(0, 70))}${s.status === "ended" ? dim("  (ended)") : ""}`);
      say(dim(`      ${s.deviceName ?? "unknown device"} · ${ago(s.lastActivityAt)} · ${bytes(s.byteCount ?? 0)} · ${s.turnCount ?? 0} turns${s.gitBranch ? ` · ${s.gitBranch}` : ""}${here ? " · a copy is on this machine" : ""}`));
      say(`      ${s.id}`);
    }
    say(`\n  ${dim("to continue one here:")} phd pull <session id>\n`);
    return;
  }

  let chosen = null;
  if (!id) {
    chosen = sessions[0];
    if (!chosen) throw new Fail("the dashboard has no synced sessions for this project yet", { fix: "on the machine that has them: phd sync" });
    id = chosen.id;
    say(`  Most recently active session of this project: ${b(label(chosen).slice(0, 70))}  ${dim(`(${chosen.deviceName ?? "unknown device"}, ${ago(chosen.lastActivityAt)})`)}`);
  } else if (sessions) {
    // a shortened id, as `phd sync` and `phd status` print it
    const hits = sessions.filter((s) => s.id.startsWith(id));
    if (hits.length > 1) throw new Fail(`"${id}" matches ${hits.length} sessions`, { fix: "phd pull --list     and give the full id" });
    if (hits.length === 1) { chosen = hits[0]; id = chosen.id; }
  }

  const r = await pullSession({ api, env, cwd, id, projectId: link.project, force: !!args.force });
  if (r.outcome === "identical") say(`  ${ok("✓")} already up to date  ${dim(`(${bytes(r.bytes)})`)}`);
  else if (r.outcome === "local-ahead") {
    say(`  ${warn("!")} nothing to pull — this machine is AHEAD of the dashboard (${bytes(r.localBytes)} here, ${bytes(r.bytes)} there). Nothing was changed.`);
    say(`    send what is new from here:  ${b("phd sync")}`);
  } else {
    say(`  ${ok("✓")} ${r.outcome === "written" ? "session pulled" : r.outcome === "updated" ? `session updated (+${bytes(r.bytes - r.localBytes)})` : "local copy replaced with the dashboard's"}  ${dim(`${bytes(r.bytes)} → ${r.file}`)}`);
    if (r.backup) say(`    the previous local file was kept as ${r.backup}`);
  }
  say(`\n  Continue it here (run in this folder):\n\n      ${b(`claude --resume ${id}`)}\n`);
  if (r.outcome !== "local-ahead") say(dim(`  The transcript is the other machine's, verbatim: the paths recorded in it${chosen?.cwd ? ` (${chosen.cwd})` : ""} are that machine's, not this one's.\n`));
}
