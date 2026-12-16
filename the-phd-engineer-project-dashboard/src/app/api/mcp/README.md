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
| `resources.ts` | What a person can attach: the guide, a project's brief, a published skill, a skill's file. |
| `prompts.ts` | What a person can start like a command: `use_skill`, `start_work`. |
| `../../../lib/mcp/uris.ts` | The `phd://` addresses, built and taken apart in one place. Pure. |
| `../../../lib/mcp/rpc.ts` | The protocol itself. Pure — no I/O — so it is unit-tested without a server. |
| `../../../lib/mcp/summary.ts` | The tools counted for a person, from the same hints `tools/list` sends. The Connect screen (`/connect`) shows it. |

## Rules

- **A tool never re-implements an operation.** It calls the route handler that the dashboard's
  own pages call, in-process, with the caller's identity attached. Validation, sanitising, the
  live feed and the history entry therefore exist once. To add a tool, add (or find) the route,
  then add a row to `tools.ts`.
- **The route is the lock; the table is a courtesy.** A read-only token is not shown write tools,
  and is refused if it names one anyway — but the real check is the handler's own `guard()`,
  which runs on every call.
- **An invalid `Origin` gets 403.** With sign-in, a cookie-authenticated cross-site POST is refused
  by the proxy's CSRF check, and a bearer token is the proof whatever the origin (which is why
  CORS is `*` here). Without sign-in, the proxy refuses any request whose `Host` or `Origin` is a
  name someone on the internet could own — the DNS-rebinding case the transport's security
  warning is about. The refusal on this path is a JSON-RPC error with `id: null`
  (`test/localHost.test.ts`).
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

## Resources and prompts

A tool is the **model's** to call. A resource is what a **person** attaches to the conversation,
and a prompt is what a person starts like a command. All three go through the same route
handlers, so there is still one implementation and one permission check.

| Address | What is attached |
|---|---|
| `phd://guide` | the guide to this dashboard |
| `phd://projects/{id}/brief` | a project's standing brief (what `phd_briefing` returns) |
| `phd://skills/{name}` | a published skill: what it is for, its files, its `SKILL.md` (what `phd_get_skill` returns) |
| `phd://skills/{name}/{path}` | one file of a published skill, up to 2,000 lines; the text ends with the call that reads on |

| Prompt | Arguments | What it puts into the conversation |
|---|---|---|
| `use_skill` | `name`, `task` (optional) | "work by this skill", followed by the skill as `phd_get_skill` gives it |
| `start_work` | `project` (id or `#ref`), `app` (optional) | "start work on this project", followed by its standing brief |

- **Reading changes nothing.** A client may list and read resources on its own, to fill a menu.
  A brief is asked for without a session id, so the record of which feedback a session has
  been shown is not touched.
- **Only what is published.** A skill version that waits for a person is not listed and not
  read, for any caller.
- **An address is taken apart strictly.** A query, a fragment, `..`, an empty part, a control
  character or a `/` hidden as `%2F` is answered "no such resource" (`-32002`, with the address
  in `data.uri`) and nothing is looked up. The routes check names and paths again.
- **Text only, and bounded.** A file that is not text is described. Anything longer than a tool
  result may be is cut with a note. The menu holds at most 200 projects and 200 skills, in a
  fixed order (the guide, projects by name, skills by name); the rest are reached by address.
- **A failure says what the person can fix.** "No such skill" is passed on; anything else is
  logged on the server and answered without detail.
- The capability is named at `initialize` only when it exists.

How each Claude client shows resources and prompts (its attach menu, its command list) is the
client's own business and was not checked from here.

## What is deliberately not here

`git fetch/pull/push/checkout`, running a dev server, reading project files, killing ports: those
act on a working tree, and the working tree is on the user's machine. Claude does them in its own
terminal. The device agent (`phd`) reports the results here.

## The Connect screen reads these tables

`/connect` shows a person what Claude gets: the tools with their titles and what each does, the
`phd://` addresses, the two prompts. It calls `buildTools`, `buildResources` and `buildPrompts`
and only **describes** what they return — no `run`, `read` or `get` is ever invoked there, so it
needs no identity.

- **Rule:** never type a tool count, a tool name, an address or a prompt into a screen or a guide
  page that can read the tables instead. `test/mcpSummary.test.ts` holds the screen's numbers to
  the tables, and its count of the agent's own tools to the agent's `LOCAL_TOOLS`.
- **Rule:** the screen counts by the hints a client is told (`toolAnnotations`), not by the table's
  private fields, so the screen and `tools/list` cannot disagree about which tools can replace or
  remove something.
- **Not checked:** how any Claude app shows these to a person (its menus and words). The screen
  therefore names no app's menu; it gives the address and says what is on offer.
