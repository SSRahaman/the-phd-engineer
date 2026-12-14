# .claude-plugin/

`plugin.json` makes this package installable as a Claude Code plugin. With it Claude Code loads
`SKILL.md` (the skill), `hooks/hooks.json` (the hooks) and `.mcp.json` (the `phd` MCP proxy) from
the package root. Signing in (`phd login`) and linking a folder (`phd link`) are still done once
in a terminal — a plugin cannot do them for you.
