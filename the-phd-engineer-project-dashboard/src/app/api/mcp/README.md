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
| `tools.ts` | The tool table. Each tool is a thin call into an existing route handler. Also what is said once, at `initialize`: the instructions, and the server's card (`serverCard`). |
| `edits.ts` | Moves and edits that name what they started from: the lane Claude saw the card in, the text it began with. |
| `resources.ts` | What a person can attach: the guide, a project's brief, a published skill, a skill's file. |
| `prompts.ts` | What a person can start like a command: `use_skill`, `start_work`, `write_skill`. |
| `../../../lib/mcp/uris.ts` | The `phd://` addresses, built and taken apart in one place. Pure. |
| `../../../lib/mcp/rpc.ts` | The protocol itself. Pure — no I/O — so it is unit-tested without a server. |
| `../../../lib/mcp/once.ts` | A call that adds something counts once, however often it arrives. It needs the database, so `route.ts` hands it to the protocol. |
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
  - `idempotentHint` is claimed for no tool. A repeated edit writes a second history entry, and a
    call that adds counts once for ten minutes only.
  A hint may be wrong only in the cautious direction, and it grants nothing: the route decides.
  `test/mcp.test.ts` lists the additive and the open-world tools by name, so changing one is a
  decision someone reads in a diff. The agent's four local tools follow the same words
  (`the-phd-engineer/lib/mcp.mjs`).
- **A call that adds something counts once.** The same call from the same sign-in within 10 minutes
  gets the first result back. A second text beside the result says so, and the result itself reads
  as before. Every write tool either says `adds` in `tools.ts` or stands in the list in
  `test/mcpOnce.test.ts`. The dev page `Claude calls.md` has the whole behaviour.
- **A move or an edit names what it started from** (`edits.ts`): `from` for a move, `bodyVersion` for a
  card's description, `textVersion` for an SOP step, a project's texts, a cheatsheet, the work prompt or the notes
  on a cloud product, and `tagsVersion` or `paletteVersion` when a tag of a file or a colour would go. If that is
  not how things are now, nothing is written and the answer says how they are. The
  tool looks first, and the route compares once more as it writes, because someone can write in between. An empty
  place, or the words that are there already, ask for no version. A new tool that replaces a text goes through
  `replaceText()`, and the tool that reads the text gives its version.
- **A refusal of the whole request carries the id of the call** (`refused` in `lib/mcp/rpc.ts`). A
  computer that is marked offline gets 403 with a JSON-RPC error: `phd mcp` hands it to Claude Code as
  it is, and an answer without the id reaches no call. Only a 401 points to the sign-in.
- **A tool failing is a result, not a protocol error.** "No such card" comes back with
  `isError: true` so the model reads it and corrects itself.
- **A write that broke is never called undone.** It can break after it stored something, so the
  answer says that it may have been carried out, and to look before sending it again.
- **Results are capped** (60,000 characters) with a note saying how much was cut, so one large
  board cannot flood a context window.
- **Stateless.** No session id, no server-sent stream. Cloud Run may answer consecutive requests
  from different instances; every request carries all that is needed to answer it.

## Revisions

The server speaks four revisions of the protocol, newest first: `2025-11-25`, `2025-06-18`,
`2025-03-26`, `2024-11-05` (`PROTOCOL_VERSIONS` in `lib/mcp/rpc.ts`). At `initialize` it answers
in the revision the client asked for, or in the newest when it does not know the one asked for.

- **Rule:** a revision goes on that list only after its pages were read at modelcontextprotocol.io
  and each thing it asks of a server like this one is either built or written below as not
  offered. The list is a promise to a client nobody here will ever see fail.
- **Rule:** an older client is sent only what its revision defines. The server's description,
  pictures and link are new in `2025-11-25`, so `serverInfoFor` leaves them out for the three
  older revisions.

What `2025-11-25` asks, and where it is answered (each row is pinned in `test/mcpProtocol.test.ts`):

| The revision says | Here |
|---|---|
| Answer in the revision asked for; otherwise name one the server speaks | `initialize` in `rpc.ts` |
| An invalid or unsupported `MCP-Protocol-Version` header gets `400 Bad Request` | `protocolHeaderProblem` in `rpc.ts`, called by `route.ts` before anything runs. No header is fine. The body lists the supported revisions and repeats nothing the client sent |
| An `Origin` that is not accepted gets `403` | the proxy; see "An invalid `Origin` gets 403" above |
| `serverInfo` may carry a `description`, `icons` and a `websiteUrl` | `serverCard` in `tools.ts`: the app's one sentence (`lib/appInfo.ts`), the app's own icon files on this origin, and this dashboard's address |
| A tool name is 1 to 128 characters of `A-Z a-z 0-9 _ - .` | every name here is `phd_` and lower-case words |
| A tool with no parameters says `{ "type": "object", "additionalProperties": false }` | `schema()` writes `additionalProperties: false` on every tool |
| JSON Schema 2020-12 is the dialect when a schema names none | the schemas name none and use nine keywords that read the same in every dialect: `type`, `description`, `properties`, `required`, `additionalProperties`, `items`, `enum`, `maxLength`, `maxItems` |
| Wrong or missing arguments are a tool result with `isError: true`, not a protocol error | `need()` throws `ToolError`; the test calls every tool that has a required argument with nothing, and with the wrong kind of value |
| A name that the schema does not have is refused | `argumentsOf()` in `rpc.ts`, for every tool in one place: "`phd_add_card` does not know `description`. It takes projectId, title, body, …. Nothing was done." The card came without its text before (#card1797). The sentence repeats only what has the form of a name, and 60 characters of it |
| `null` is a field that is left out | In the same place, at every depth. `purpose: null` beside new use cases took the purpose of a feature away before. An empty text is what takes one away |
| A text that is kept is stored as it was sent | `needText()` and `optText()` in `rpc.ts`: four blanks at the beginning make the first line of Markdown code, and they were lost before. `need()` and `opt()` are for names, titles and ids, and trim them. Blanks alone are nothing in all four |
| A field with fixed words takes them with blanks around them | In the same place: "high " is "high" |
| A field that the schema calls a text takes a whole number too | In the same place: 19 is stored as "19". A list, an object, true or 3.1 is said back with the name of the field, because 3.10 arrives as 3.1 (#card1720). A number and a switch may stand in quotes. A number that counts something is read with `whole()`: one with a point or below zero is said back, and `Number()` would hand it to the database (#card1797) |
| A field that the schema calls a list takes only a list | In the same place, with every entry: `` `tags` must be a list, like ["one", "two"]. Nothing was done. `` `phd_tag_asset` with `tags: "logo"`, or without `tags`, took all tags off the picture before. `kinds` of `phd_search` takes one text with commas too, because its words are fixed |
| A limit that the schema names is the one of the route | `s.text()` and `s.list()` write `maxLength` and `maxItems`. The route refuses, with its own sentence. `test/mcpArguments.test.ts` compares both, and sends a very long text in every other field: a limit that only the route knows fails there. The dev page `Long texts and wrong values.md` has the whole behaviour |

- **Why `initialize` is let through whatever the header says:** the header carries the revision
  that was agreed, and at `initialize` nothing is agreed yet. A client that puts its own newest
  revision in the header of that first request gets the negotiation, not a refusal. Only a lone
  `initialize` is let through: a batch, a notification or any other method is held to the header.
- **Why the pictures are this origin's own files:** a client draws them next to the server's
  name, sometimes before anyone has signed in. They are public paths in the proxy, the same files
  the home-screen manifest names, and never a third party's address.
- **Not offered, on purpose:** a picture on each tool, resource and prompt (one for the server
  says whose they are; sixty-six copies would only make `tools/list` longer); tasks (every tool
  here answers inside its request); elicitation and sampling (this server never asks the client
  for anything).
- **Not changed, and not checked:** the revision's additions to sign-in (OpenID Connect
  discovery, client id metadata documents, asking for more scope later). The sign-in server here
  is as it was: discovery by `/.well-known/oauth-authorization-server`, dynamic client
  registration, PKCE. Whether a client that insists on one of the new ways can sign in was not
  tested from here.
- **Not checked:** how any Claude app shows the description, the picture or the link.

The stateless revision `2026-07-28` is not on the list. Only its changelog was read; see
`docs/build/README.md`, "Research leads", before starting it.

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
| `write_skill` | `name`, `subject` (optional) | "write this skill for the App global skills and propose it": check it is not there, research at official sources, the recommended layout and its template, and the standard Claude checks it against BEFORE sending (`SKILL_LAYOUT_TEXT`, `SKILL_PROTOCOL_TEXT` in `lib/skills/layout.ts`); it is an update request and waits for the owner to publish it |

- **Reading changes nothing.** A client may list and read resources on its own, to fill a menu.
  A brief is asked for without a session id, so the record of which feedback a session has
  been shown is not touched.
- **Only what is published.** A skill version that waits for the owner is not listed and not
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
