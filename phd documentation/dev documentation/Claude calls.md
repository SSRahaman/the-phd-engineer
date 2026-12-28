# Claude’s calls

Claude changes the dashboard through the tools at `/api/mcp`. An answer can get lost, a call can arrive late, and a person can change the same card in between. So a call that adds something counts once, and a move or an edit names what it started from (since 27 Dec 2026).

| Part | File |
| --- | --- |
| A repeated call counts once | `src/lib/mcp/once.ts`, and `adds` in `src/app/api/mcp/tools.ts` |
| Moves and edits | `src/app/api/mcp/edits.ts` |
| The same check in the write itself | `moveCard`, `updateCard` and `updateSopStep` in `src/lib/store/rowStore.ts`, `saveTemplate` in `src/lib/promptTemplate.ts`, and the routes of cheatsheets and resources |
| A computer that is marked offline | `principalForToken` in `src/lib/auth/authenticate.ts`, `pausedStatus` in `policy.ts` beside it |

## A call that adds something

Before, an answer that got lost meant two cards: Claude read that the dashboard could not be reached, and sent the call again. Now the same call from the same sign-in within **10 minutes** gets the first result, and a sentence that says so. The same means the tool and all its arguments, in any order. Two Claude sessions on one computer share its sign-in. A connection without `phd` gets a new token every hour, and that is still the same sign-in (`signInKey` in `src/lib/auth/principal.ts`).

This holds for the 12 tools that say `adds` in `tools.ts`. They add a project, a board, a card, a note on a card, a log entry, an SOP step, a memory note, a roadmap item, a page, an asset folder, a Drive folder or an app connection.

| The first call | The same call again gets |
| --- | --- |
| Has answered | Its result |
| Was refused | A real attempt, at once |
| Broke off on the server | A real attempt, at once. A copy that was waiting for it gets the same answer as the first one: that it may be stored or not, and where to look |
| Is still running | Its result, or after 20 seconds that it is still being carried out |
| Never finished, because its server stopped | After 2 minutes, once: that it may be stored or not, and where to look. Then a real attempt |
| Added something that is deleted by now | A real attempt |

Each such call keeps one document in `mcpCalls`. Its id is a hash of the sign-in, the tool and the arguments, and only one `create()` of an id succeeds, also between two servers. The code checks the time. `expireAt` only clears away what is over. An adding call costs one read and two writes more than before, and a repeated one reads two rows and writes none.

A call that broke, or whose server stopped, may have stored its thing without telling anybody. Claude is sent to look, mostly with `phd_search`, and a search answers from text that each server holds for a while. So such a call tells every server to read again (`mayBeThere` in `once.ts`).

**Only a tool that adds counts once.** A tool that sets something must not: “set A, set B, set A” has to end with A, and there the third call is the same as the first. A new write tool either says `adds`, or goes on the list in `test/mcpOnce.test.ts`.

## A move or an edit

| Call | Names | Where Claude has it from |
| --- | --- | --- |
| `phd_move_card` | `from`, the lane it saw the card in | Any look at the card or the board |
| `phd_update_card` with a new `body` | `bodyVersion` | Every answer that shows one card |
| `phd_update_sop` with a new `text` | `textVersion` | `phd_list_sop`, or the answer of the last change |
| `phd_update_project` with a new description, setup guide or philosophy | `textVersion`, one for all four texts | `phd_get_project`, or the answer of the last change. Not `phd_project_context`: it shortens a long text |
| `phd_set_cheatsheet` for a library that has a cheatsheet | `textVersion` | `phd_list_cheatsheets`, or the answer of the last change |
| `phd_set_work_prompt` when somebody has rewritten the prompt | `textVersion`, one for both parts | The first line of `phd_work_prompt`, or the answer of the last change |
| `phd_set_resource_doc` for a product that has notes | `textVersion` | The first line of `phd_resource_doc`, or the answer of the last change |
| `phd_tag_asset` when a tag that is there is not in the new list | `tagsVersion` | The refusal, which holds the present tags |
| `phd_set_palette` when a colour that is there is not in the new list, or has another name | `paletteVersion` | The refusal, which holds the present colours |

A version is twelve characters of the SHA-256 of the text. When things have changed, nothing is written. The answer says where the card is, who moved it last and when. For a text it holds the present one and its version, so Claude can put both together and send the call again.

The tool looks first. The route compares once more in the write (`fromColumnId`, `bodyWas`, `textWas`, `was`, `beforeWas`, `afterWas`, `tagsWas`), because a person can be quicker by a moment. Its 409 means: look again.

- **A card that is in the new lane already is no fault,** and neither is a text that is there already. The note is kept once, and the order of the lane stays.
- **An empty place asks for no version,** because there are no words to lose. When Claude names a version and a person has emptied the text since, Claude is told.
- **A longer list of tags or colours asks for no version,** because nothing of a person goes with it. Only a list that leaves something out does (#card1801).
- **The page guards Claude's side of it too.** **Files → Assets** can be open for hours and does not hear when Claude adds a tag or a colour. So it says which list it began with. When that is another one by now, nothing is saved, and the page shows the present list with a message (#card1801).
- **A part of the work prompt that nobody has rewritten** is the dashboard's own text. It counts as empty: the version does not change with it, and the answer says so in place of the text.
- **A cheatsheet keeps the version of its library** when the call names none. Before, it was lost with every change (#card1797).
- **Not checked:** title, kind, tags, priority and app of a card; name, addresses, framework and colour of a project; the descriptions of features and an icon. There the last change of Claude's counts. A person's form names all its fields ([Releases](Releases.md)).
- **One version for the four texts of a project,** because one call can bring several. When a person changed another of the four meanwhile, Claude is asked too, and sends the call again with the new version (#card1562).
- **A late copy of a move is carried out** when the card is back in the lane it names. Nothing in the call tells the two apart.
- **A place beyond the last card is the end of the lane,** also a very large number.

## What a call may contain

`argumentsOf()` in `src/lib/mcp/rpc.ts` holds every call against the schema of its tool, before the tool runs. What it cannot use is said back with the name of the field, and nothing is done (#card1720, #card1797).

| The call has | What happens |
| --- | --- |
| A name the tool does not know, or a value of another kind | It is said back. The sentence never repeats a text, only a name |
| `null` for a field, at any depth | It counts as left out. An empty text is what takes a text away |
| A whole number for a text, or a number in quotes | It is taken as what the schema asks for |
| One of the fixed words with blanks around it | It is that word. A new card with the priority `none` has no priority |
| Blanks or line breaks around a name, a title or an id | They are left out |
| Blanks or line breaks around a text | They are kept: an indented first line is code in Markdown |
| More than the field takes | The route refuses it with both numbers. The schema names the limit (`maxLength`, `maxItems`), so Claude knows it before it writes |

## An argument that a local tool does not know

Four of Claude’s tools run on the computer, inside `phd mcp` (`lib/mcp.mjs` of the agent). Before, `fetch` written as `Fetch` was passed over: the tool answered `ok`, and Claude believed that it had fetched. Since 28 Dec 2026 such a call is said back, and nothing is sent (#card1797):

| The call has | Claude reads |
| --- | --- |
| A name the tool does not know | `Unknown argument "Fetch". This tool takes path and fetch. Nothing was sent.` |
| A value of another kind | `fetch must be true or false. Nothing was sent.` |
| A `session` that is not on this computer | The id, that nothing was sent, and to leave `session` out for every session of the project |

`wrongArguments()` reads the tool’s own `inputSchema`, so a new argument needs its line there and nothing else. `null` counts as left out. `phd_save_skill` has its own check in `lib/skillsSave.mjs`, because it also looks into its files.

## An older client

The list of tools comes from the dashboard, so `phd` needs no update. A session that began before the release keeps the old list until it is started again:

- A move without `from` works as before, except that it takes no card out of the last lane.
- A new text without its version is refused when it would replace another one. The answer names the field, and holds the present text and its version. The server takes the field although the old list does not have it, so Claude can go on at once.

## When no answer comes

Claude is told at the start of a session (`MCP_INSTRUCTIONS`): send exactly the same call again when it adds something, and read the card or the SOP first when it moves or edits. A tool that breaks in the middle of a write says that it may have been carried out. It never says that nothing was changed.

## A computer that is marked offline

It gets 403 with “Device is offline. Resume it in Devices.” and not 401, because signing in again does not help. An MCP call gets that as a JSON-RPC error with the id of the call: `phd mcp` hands it to Claude Code as it is, and an answer without the id reaches no call.

`POST /api/devices` and `POST /api/claude/sync` say the same with **423**. Every `phd` up to 0.3.5 keeps a 403 there for good: it takes a new device id, or never offers that session again, also after **Resume device**.

**An access key belongs to a person, not to a computer.** The same key works on several, so the key alone does not say that this one is paused. Since 0.3.6 `phd` names its computer with every signed-in request, in the header `x-phd-device`, and `principalForToken` looks up the pause for that name. The header can only stop a request. It never makes a key speak for a computer, because anybody can write a header. An older `phd` with an access key is refused where the request itself names the computer, as a conversation does. Claude’s tools go on there until `phd` is updated or the key is revoked.

`phd` 0.3.2 to 0.3.4 add “sign in again with `phd login`” to every 403. That comes from the program on that computer and ends with its update.

## Check it

From the dashboard:

```sh
node --import ./test/resolve-ts.mjs --test test/mcpOnce.test.ts test/mcpMoves.test.ts test/devicePause.test.ts
```

By hand, in a practice project: ask Claude to add a card and to send exactly the same call again. There is one card. Move a card to **Done** while Claude works on it, and let Claude move it to **Testing**. It stays in **Done**, and Claude says so.
