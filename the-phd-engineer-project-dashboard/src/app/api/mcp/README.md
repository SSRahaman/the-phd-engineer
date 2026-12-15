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
- **Every tool says what it is.** A row in `tools.ts` carries a `title` (a few plain words, shown
  to the person instead of `phd_move_card`) and `tools/list` writes out every hint for it:
  `readOnlyHint`, `destructiveHint` (write tools only) and `openWorldHint`. They are written out
  because the protocol's defaults are the cautious ones: a tool that says nothing is taken to be
  one that may destroy data and may reach anything on the internet, and a careful client then
  asks the person before every call. The words mean exactly this here:
  - *read only* is the tool's scope, so it cannot drift from the lock;
  - *destructive* is a write that can replace or remove something that is then gone (an SOP's
    text, a card's fields, an uploaded file). A write that only adds, or that keeps what it
    changed in the history (`phd_move_card`), is not. Every write tool must state which it is;
    the type in `tools.ts` will not compile without it;
  - *open world* is a tool that reaches a system the dashboard does not own. Only the three
    that talk to the git host do.
  - `idempotentHint` is claimed for no tool.
  A hint may be wrong only in the cautious direction, and it grants nothing: the route decides.
  `test/mcp.test.ts` lists the additive and the open-world tools by name, so changing one is a
  decision someone reads in a diff. The agent's three local tools follow the same words
  (`the-phd-engineer/lib/mcp.mjs`).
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
