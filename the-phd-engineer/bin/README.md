# Agent commands

`cli.mjs` dispatches the `phd` command. A reader like `head` can finish before the agent. Only a broken output pipe is quiet. Other output errors go to stderr and set a failure status. Claude hooks and MCP manage their own streams.

`postinstall.mjs` handles installation. Use `--ignore-scripts` to skip it during a manual install.
