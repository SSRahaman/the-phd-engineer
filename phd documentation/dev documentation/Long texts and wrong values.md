# Long texts and wrong values

What somebody sends is stored whole and as it was meant, or it is refused with a sentence. Nothing is cut, replaced or left out without a word (since 28 Dec 2026, #card1796 and #card1797).

| Before, with the answer “ok” | Now |
| --- | --- |
| A card with 50,000 characters lost its end | “The description is too long: 50,000 characters, and 40,000 is the most. Nothing was saved.” |
| `olderThanDays: "a year"` deleted every unused picture at once, because it was read as 0 | “olderThanDays must be a whole number from 0 to 3,650. Nothing was deleted.” |
| An access key with `scope: "readonly"` could write | “scope must be one of: read, write, admin. Nothing was saved.” |
| Claude sent a card with `description`, and the card came without a text | “`phd_add_card` does not know `description`. It takes projectId, title, body, … Nothing was done.” |
| `projectId` in place of `project` deleted the unused pictures of **every** project for good | “This address does not know `projectId`. It takes project, olderThanDays. Nothing was done.” |
| `DELETE /api/trash?id=…` emptied the whole Bin | “This empties the whole Bin and takes nothing. One entry is DELETE /api/trash/{id}. Nothing was deleted.” |
| A rule for the app `Shop`, in a bench that has `shop`, was stored where no page and no session shows it | “The app "Shop" is not in this project. Nothing was saved. It has shop, frappe. …” |

## The answer

- **413** when something is too long or too many, **400** for a wrong value. Never 401 or 403: after a 401 `phd` throws away its copies, and after a 403 it stops the documentation sync.
- A sentence that a person can meet on a page begins with a capital letter and ends with a full stop: only then the page shows it (`failure` in `src/components/board/api.ts`). One that only a program can cause begins with the name of the field.
- It names the field: a text as the page calls it, a value as the API calls it. It says how long the text is and how long it may be, and what became of the call: “Nothing was saved.”, “Nothing was deleted.”, “Nothing was done.”, “The card was not moved.”
- Keep it under 300 characters: `phd` cuts the answer of a route there. It repeats no text that somebody sent, only a name that has the form of a field or an app, or the first letters of a tag.
- It comes before anything is written. Half a change is worse than none.

## Names that a route does not know

A misspelt name is the same fault as a wrong value, and it did more harm: it was left out, and then the wider thing happened. So a route says which names it takes.

- **`readJson(req, { name: 1, scope: 1 })`** names every field of the body. The compiler says when one of its type is missing there. Another name is refused, unless its value is `null`, because that says nothing.
- **`wrongQuery(req, "app")`** does the same for the address, where the address says what is deleted or replaced. An empty value is refused too. `"parent="` allows it: the Drive sends an empty `parent` for its top.
- **`phd` is exempt** in both. Its version can be older or newer than the server’s, so it may send a name that this server does not know. It says who it is with its `user-agent`. A route that only `phd` calls has `"any"` in place of the names.

## What a route asks

All of them answer `null` when everything is right, so they stand in one line: `const long = tooLong(…) ?? wrongTags(…); if (long) return long;` Only `checkNote` throws, as everything in the skills library does.

| Function | Refuses |
| --- | --- |
| `notText(body, …fields)` | A field that is there and no text |
| `tooLong(what, text, most, tip)` | More characters than `most`. A simple emoji counts as one, a flag or a family as several |
| `longCardText(what, html)` | More than 40,000 characters of words in a card. Its formatting does not count, up to 400,000 with it |
| `tooMany(of, count, most)`, `wrongTags(tags, most, each)` | Too many entries, or tags that are no list of texts |
| `notOneOf(field, value, words, clears)` | A word that is none of the known ones |
| `notWhole(field, value, from, to)` | Anything but a whole number in that range. Digits in quotes are one |
| `notSwitch(field, value)` | Anything but true or false. `"false"` in quotes counted as true |
| `wrongWas(was, …fields)` | A `was` that is no object of texts. It switched the guard off, and a newer text of somebody else was gone |
| `wrongApp(projectId, app)` in `src/lib/appScope.ts` | An app that the project does not have on any computer. When no computer has reported the bench yet, every name of the right form is taken |
| `wrongProjectText` in `projectTexts.ts`, `wrongDoc` and `noteTooLong` in `noteFields.ts`, `wrongPaths` in `devices.ts`, `checkNote` in `skills/service.ts` | The texts of a project, a note with its tabs and pages, the folders of a computer, the note of a skill |

The first eight are in `src/lib/api.ts`. The store cuts nothing, and it refuses nothing: the prompt hook and other parts of the server write through it too.

## Claude’s tools

`argumentsOf` in `src/lib/mcp/rpc.ts` holds every call against the schema of its tool, before the tool runs:

- **A name that the tool does not know is refused**, and the answer lists the names that it takes. A field that is `null` counts as left out, and a tool that takes nothing is not asked, because some clients add a field of their own.
- **A value of another kind is refused**, also inside a list or an object: “`files[2]` needs `kind`.” A whole number or a switch may stand in quotes, and a whole number is taken as a text.
- **The schema names the limits** (`maxLength`, `maxItems`), so Claude knows them before it writes. The route refuses, not this check, because it has the better sentence. Take no name out of a schema: a session keeps the list of tools that it began with, and would be refused.

`phd_log` takes `actor`: `you` for the person’s own words, `ai` for Claude’s. The rules of a project ask for it, and it was dropped before.

## What keeps its cut, on purpose

What a computer sends by itself is shortened as before: the code index, the state of Git, the report of a conversation, the apps of a bench, the name of a computer, the request in **Activity** (2,000 characters, then “…”) and the title of a page in the documentation sync. Nobody would read a refusal there, and one long name would stop everything else. `phd` says in the terminal what it left out.

A name that becomes part of an address gets the form of one, and the answer shows it: the folder of an asset, the file name of an upload, the vendor of a cloud product. The page says it when the name is another one than what was typed.

## A new route or tool

1. Give `readJson` the names of the fields, and ask the functions above for every one of them, after `guard` and before the first write. Ask `wrongQuery` when the address says what is deleted or replaced.
2. Give the tool the same number with `s.text("…", 300)` or `s.list("…", items, 40)`.
3. Add the route to the list in `test/textRoutes.ts` and its limits to `test/tooLong.test.ts`. Add a line to one of the `test/wrongValues*.test.ts` for every value that it checks.
4. When a page or a tool gets a field that is new, release the server first or with it. An open tab of the release before sends what it knows, so take no name away in the same release.

## Tests

| File | Holds |
| --- | --- |
| `test/tooLong.test.ts` | Every text of every route: one that fits is stored whole, one letter more is refused, and nothing of it is stored |
| `test/listForText.test.ts` | A list instead of a text, for the same routes |
| `test/wrongValues*.test.ts` | Every wrong value is refused, and the whole database and all files are as before. They share the workspace in `test/wrongWorld.ts` |
| `test/unreadableBody.test.ts` | Every route that reads JSON, found by its file: a body that cannot be read, and a field that it does not know |
| `test/pageRequests.test.ts` | Every request of a page that writes something, read with the TypeScript compiler: its fields and the parts of its address are names that the route takes. A request that cannot be read this way fails too. Look at it, and then name its file in the list there |
| `test/mcpArguments.test.ts` | Every tool and each of its fields: unknown names, wrong kinds, and the limits of the schema against the limits of the route |
