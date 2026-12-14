# hooks/ — the plugin's hook wiring

`hooks.json` is read by Claude Code when this folder is installed **as a plugin**. It runs the
same `phd hook <Event>` commands that `phd setup` writes into `~/.claude/settings.json`; the logic
is in `../lib/hooks.mjs`.

SessionStart has no matcher on purpose — it must fire on startup, resume, clear and after a
compaction. If `phd setup` has also installed the hooks, these stand down (one brief, not two).
