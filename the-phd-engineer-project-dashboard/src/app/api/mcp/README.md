# `/api/mcp` — the dashboard as an MCP server

One endpoint, `POST /api/mcp`, speaking the Model Context Protocol (JSON-RPC 2.0 over HTTP, the
stateless "Streamable HTTP" form). Any MCP client can use the dashboard through it — Claude Code,
Claude Desktop, claude.ai — from any device, with nothing installed.

```bash
claude mcp add --transport http phd https://<your-dashboard>/api/mcp
```

Claude Code then opens the browser to sign in (the dashboard is its own OAuth server; the client
finds it from the `401` + `WWW-Authenticate` this endpoint returns). A script can instead send an
access token made under **Access**: `Authorization: Bearer phd_…`.

## Files

| File | What it is |
|---|---|
| `route.ts` | The HTTP side: authorise, parse, hand over to the protocol, answer. |
| `tools.ts` | The tool table. Each tool is a thin call into an existing route handler. |
| `../../../lib/mcp/rpc.ts` | The protocol itself. Pure — no I/O — so it is unit-tested without a server. |

## Rules

- **A tool never re-implements an operation.** It calls the route handler that the dashboard's
  own pages call, in-process, with the caller's identity attached. Validation, sanitising, the
  live feed and the history entry therefore exist once. To add a tool, add (or find) the route,
  then add a row to `tools.ts`.
- **The route is the lock; the table is a courtesy.** A read-only token is not shown write tools,
  and is refused if it names one anyway — but the real check is the handler's own `guard()`,
  which runs on every call.
- **Nothing that manages access is a tool.** Tokens, users, invitations, stored git credentials
  and settings are for a person at the dashboard. `test/mcp.test.ts` fails if a tool name
  suggests otherwise.
- **A tool failing is a result, not a protocol error.** "No such card" comes back with
  `isError: true` so the model reads it and corrects itself.
- **Results are capped** (60,000 characters) with a note saying how much was cut, so one large
  board cannot flood a context window.
- **Stateless.** No session id, no server-sent stream. Cloud Run may answer consecutive requests
  from different instances; every request carries all that is needed to answer it.

## What is deliberately not here

`git fetch/pull/push/checkout`, running a dev server, reading project files, killing ports: those
act on a working tree, and the working tree is on the user's machine. Claude does them in its own
terminal. The device agent (`phd`) reports the results here.
