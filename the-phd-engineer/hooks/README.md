# hooks/ — the plugin's hook wiring

`hooks.json` is read by Claude Code when this folder is installed **as a plugin**. It runs the
same `phd hook <Event>` commands that `phd setup` writes into `~/.claude/settings.json`; the logic
is in `../lib/hooks.mjs`.

SessionStart has no matcher on purpose — it must fire on startup, resume, clear and after a
compaction. PostToolUse has none either: the upload during a turn does not depend on which tool
ran. If `phd setup` has also installed the hooks, these stand down (one brief, not two — and after
a tool call, without using up the 20-second slot of the hook that does the upload).

PreToolUse is the one with a filter (`matcher: "Bash"`, `if: "Bash(git *push*)"`). Claude waits for it, so it starts for a
push and not for every command. The pattern is wide on purpose, and the hook itself decides what a push is
(`../lib/pushCommand.mjs`): `Bash(git push *)` misses `git -C folder push`.

The seven events here are the seven in `HOOK_EVENTS` (`../lib/settings.mjs`); `test/setup.test.mjs`
compares the two lists and the exact shape of every entry (`type`, `command`, `timeout`, and `if` before a
push — no other key).
