# Short command output

Agent 0.3.2 handles `EPIPE` on stdout in `bin/cli.mjs` for human commands. A downstream reader such as `head` may close the pipe while Node drains queued writes. Let the command finish so cleanup and any existing failure code survive. Other output errors use the redacting stderr logger and set a failure code. Hook and MCP streams have their own lifecycle.

Run `node --test test/cli.test.mjs` from the agent directory. The test closes a real child process pipe and then checks full output with a second reader.
