# Who did it

The history of a card, the log, the memory, the Bin, the Drive and Files say who did something. With two people in a workspace, all of them said **You** for everybody. Only **Access → Audit** had names (#card1676). Now an entry keeps the account of the person, and each reader gets the name of somebody else, or **You**.

## What is stored

Each entry has a word: `you` for every person, `ai` for Claude. Beside it stands the account of the person, in the column `person_id`.

| Table | The word | Shown |
| --- | --- | --- |
| `card_moves` | `by` | in the history of a card |
| `project_log` | `actor` | on Home and under Activity |
| `project_memory` | `author` | under Knowledge → Memory |
| `trash` | `deleted_by` | in the Bin |
| `drive_nodes` | `added_by` | in the Drive and in Files |

- **The word stays as it is.** It decides what counts as a person's own word: the notes on cards that every prompt brings to Claude, their count, and the log of what a person asked. Never write a name or an account in its place.
- **Only `you` has an account.** What Claude does with somebody's token is still done by Claude.
- **A request with a token belongs to the person whose token it is.** So a prompt typed in Terminal is logged as theirs (`personOf` and `doneBy` in `src/lib/api.ts`).
- **No migration.** A row is an object, and an older one has no account. A backup takes each row whole. One from before release 5 loads as it did, and its entries count as older ones (below).

## What a reader gets

`withNames(reader, entries, of)` in `src/lib/whoDidIt.ts` adds `person` to an entry. `actorName(word, person)` in `src/components/board/model.ts` makes the words of the page from both.

| `person` | It was | The page says |
| --- | --- | --- |
| left out | the reader, or Claude | You, Claude |
| a name | somebody else | the name |
| `null` | somebody nobody knows | A person |

- **Release 4 beside release 5.** The word is the same in every answer. A tab that is still open goes on saying **You**, and `phd` up to 0.3.7 does not read these fields at all.
- **Claude reads as the person whose token it has.** A `person` in an answer is a colleague, and `null` is somebody unknown. The server's instructions say so in one sentence (`src/app/api/mcp/tools.ts`). In the brief and in the digest of a prompt the name stands before the note: `- Ravi Nair on "Checkout": The total is wrong`. The digest has a fixed length, so the title of the card gives way to the name. Cards that were accepted one after another stay one line, whoever accepted them: it has a name only when all of them are one person's. With a line for each change of hands, a card that was sent back came after all of them.
- **The copy of a project on a computer** is the same for everybody. It names each person whose account is known. A session that starts without the dashboard reads the name before each comment (`offlineBrief` in the agent, #card1717). That of the person at this computer stands there too, because nothing in the copy says whose computer it is. It says nothing about older entries. With anything new in them, every linked computer would load the whole copy again after the release.
- **Without sign-in** there is one person, and every answer is as it was.
- **A guest** never gets a word, a name or an account. `sharing.ts` lists the fields that go out.

## Never an account, never an address

An account id is made of the e-mail address (`userIdFor`). Whoever has a list of addresses could find the person. So it never leaves the server: `withPerson` in `rowMap.ts` puts it on the entry as a hidden property. It is in no answer, in no copy of the entry (`{ ...entry }`) and in no fingerprint.

`test/whoDidIt.test.ts` looks through every answer it got for an account or an address.

Two answers had one until release 5 (#card1719):

- **The status of the documentation** said whose computer each one is, so that the page could offer **Mark offline**. Now the server says whether the reader may do that (`manage`). A tab from before does not find the account and shows the button to everybody. The server refuses whoever may not.
- **The copy of a project** had it beside each conversation. No `phd` since 0.3.2 reads it there, but without it every copy would be a new one, and every linked computer would load it again as a whole. So only a conversation that starts in 2027 or later goes without (`listed` in `src/lib/projectContext.ts`), and the older ones leave the copy with time.

`GET /api/claude/sessions` still names the account of a conversation. `phd pull` compares it with the one of its own person, in every version up to 0.3.8.

## The name of a person

- **Who changes it.** An owner everybody’s, under **Access → People**. Each person their own, in the menu of their account at the bottom left, because only owners see **People** (`NameDialog.tsx` in `src/components/access`). `PATCH /api/access/users/ID` takes `{ name }` from the person of that account, and everything else from an owner only. **Access → Audit** has a line for each change.
- **It shows everywhere within a minute**, also beside what the person did before: an entry keeps the account, not the name (`KEPT_MS`).
- **Nobody is called Claude or You.** The pages use these words, so nobody could tell such a person from them. `nameTaken` in `src/lib/auth/users.ts` refuses them for the first owner, for somebody who is invited, and when a name is changed, in any letters and with spaces or signs around them. A longer name, such as Claude Monet, is somebody’s. Google and GitHub bring a name that nobody typed here. In place of one of these two, `createUser` takes the part before the @ of the address, or “New person”.
- **No address stays in a name.** `cleanName` makes “Mia” of “Mia (mia@example.com)” and “mia” of “mia@example.com”. A name from before release 5 is stored as it was typed, and is cut when it is read (`readName`).
- **Signs that nobody sees are taken out** (`UNSEEN` in the same file), except the two that join letters in Bengali and Persian. A name of them alone counts as empty. One of them turns letters around, so “edualC” was shown as “Claude”.
- **A letter of another alphabet that looks the same is not noticed**, such as a Cyrillic “а” in “Claude”. Somebody of the workspace would have to do that on purpose, and **Access → Audit** shows who it was.
- **Somebody who has one of the two names already** keeps it until it is changed.

`test/personNames.test.ts` holds all of it.

## Somebody who was removed

Removing a person deletes the account, and the name with it. `keepName` writes the name into `settings/formerPeople` first, with the day the account was made. The name stays there as long as the workspace does. Somebody who is invited again with the same address has the same account, and the present name counts.

## Entries from before release 5

They have no account (28 Dec 2026). They belong to the first person up to the day the second account was made. After that day nobody knows, and the page says **A person**. So a workspace of one person goes on saying **You** everywhere.

People who left count too. For somebody removed since release 5, `formerPeople` knows since when they were here. Of a removal before that, only the audit tells: `user.delete`, and `user.create` with the day the account was made. It forgets both after 180 days, so what it knows is written into `formerPeople` the first time (`fromAudit`). When the removal is there and that day is not, nothing can be said about any older entry.

## What it costs

| A page that shows | Reads |
| --- | --- |
| only the reader and Claude | none |
| somebody else | one for each of these people, in a minute |
| somebody who was removed | one more, for `formerPeople` |
| older entries | in a minute the two oldest accounts, `formerPeople`, and each removal that is still in the audit. Once for each of these people, the day their account was made |

Each server keeps what it looked up for a minute (`KEPT_MS`). There is no list of people.

## A new place with an author

1. The route passes `doneBy(req)` to the store. Every method that deletes something takes it as its last argument.
2. The store writes `personColumn(who)` into the row, and `withPerson(entry, row)` reads it.
3. The route answers with `withNames(readPrincipal(req), entries, (e) => [word, when])`. The answer to a save too: a file that is written over stays the file of whoever added it, and without `person` the answer says it is the reader's.
4. The page says `actorName(e.by, e.person)`. Within a sentence, give it `"a person"` as the third word.
5. Add it to `test/whoDidIt.test.ts` and to the scenario in `test/storeSuite.ts`, which runs on every database. A new kind of entry in the Bin needs its route in the table there, or the type check fails.

## Not covered

- What a person removes with `phd docs sync --delete` is Claude’s in the Bin. Both send the token of the computer, and a request with a token counts as Claude (`actorOf`). Up to release 4 the Bin said **You** for everything.
- A pasted picture under Files has the name of its uploader from the day of the upload, also for the uploader.
- A card, a page and a note do not say who saved them last. The history of a card does.
