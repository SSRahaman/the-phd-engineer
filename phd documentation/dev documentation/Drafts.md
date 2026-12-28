# Drafts: words that are not saved yet

What a person types stays in their browser from the first key until the server has it or the person throws it away. Closing the editor, a reload, a lost connection and a refused save do not touch it. There is one way to do this (`src/lib/drafts.ts`), and every field where a person writes more than a word uses it.

## What it does

- **Kept with every key**, under `phd:draft:PERSON:THING` in the browser’s `localStorage`, with the time. Nothing is sent. Two tabs of one browser see the same words.
- **Shown again.** The field opens with the words and the line **Not saved yet.** Its second button says **Discard** instead of **Cancel**. While words are typed for the first time there is no line.
- **Typed on while a save is under way.** The answer settles only the words that were sent. What was typed since stays and goes on from the text the server has now.
- **The reason stays.** A note saves itself, and somebody who types on does not see a message that is gone after eight seconds. So the server’s sentence stands above the title until the note is saved: *The note was not saved. The page "Costs" in the tab "Plan" is too long: 200,194 characters, and 200,000 is the most.*
- **Somebody saved another text meanwhile.** An edit remembers what it began with and sends that along. The server then answers 409 and saves nothing. The person sees both texts and chooses: **Keep my text** or **Use the other text**. The same words sent again are no conflict: the answer to the first save was lost.
- **A new page or note is made once.** Its id is chosen in the browser with the first word (`Edit.id`), and every save names it. When an answer is late or lost and the person saves again, the server answers with the page that is there. With other words by then it answers 409, and the person chooses as above. Before, there were two pages (#card1574).
- **A browser that cannot keep them** (storage full or forbidden): the typing goes on, the words stay on the page, the line says so, and the browser asks before the page is left.

## Whose they are, and how long

- A draft belongs to one person and one thing. Its name holds the person’s id, so nobody else who signs in on the computer is shown it, and with nobody signed in nothing is stored. It is not encrypted: somebody who can use the same browser profile can read it with the browser’s tools. In local mode the person is `local`.
- Deleting the thing in this browser deletes its drafts (`clearDrafts`). All others go after **30 days** (`DRAFT_DAYS`), the next time a page with such a field is opened. The Bin keeps a deleted thing that long. Until then it can come back, and its words with it. When somebody else deletes the open card, its panel closes and a message says this. A save that comes first is refused with **The card was deleted. Restore it from the Bin.**, and the words stay in the field.

## Where it is used

| Place | Name of the thing |
| --- | --- |
| A card: title, tags, description, and the note under Review | `card/ID/title`, `/tags`, `/text`, `/note` |
| A new card in a lane | `lane/ID/new` |
| A note, and one that is not created yet | `note/ID`, `project/ID/note/doc` or `/md` |
| A page of documentation, and a new one | `doc/ID`, `project/ID/page` |
| Memory, roadmap and SOP: the new entry, and a step that is edited | `project/ID/memory`, `/roadmap`, `/sop`, `step/ID` |
| Parts 1 and 3 of the prompt | `project/ID/prompt/before`, `/after` |
| The project form, field by field | `project/ID/form` |
| Product notes, a cheatsheet, a markdown file in the Drive | `resource/CODE`, `project/ID/cheatsheet/NAME`, `drive/ID` |
| What the projects of a group share, the role and note of a connected app | `group/ID/text`, `connection/ID` |
| The request of the prompt | the address it is saved at |

On a Frappe bench the name of a new thing ends with `?APP`. Not kept: search boxes, one line in a small form (a new project, a folder, a pull request, an abbreviation, the note of a skill upload) and passwords. Such a line stays in its field until the server has it, also after a refusal or a lost connection (`PromptButton`, `TagField`, the names in the Drive and of a lane, the forms that connect projects, #card1796). A reload loses it.

## Add it to a field

Use the hooks in `src/components/useDraft.ts`, never `localStorage` itself:

- `useEdit(thing, there)` for something that exists. `there` is what the server has. Show `edit.value`, give each change to `edit.type`, and send `edit.read()` with what it began from (`was`). After a save make the answer the new `there` in the same step and call `edit.saved(sent, answer)`. While `there` is the older text, words typed on look like a conflict with somebody else. After a refusal call `edit.wait()`. After a 409 read the thing again as well: `edit.changed` is then true, and the field shows `OtherText` in place of the save.
- For something new that a second save must not make twice, send `edit.read().id` as `id`. The route takes it with `chosenId` (`src/lib/api.ts`) and answers a taken one as `POST /api/projects/[id]/docs` does.
- `useDraft(thing)` for something new, with `addWords` for a field that is used for the next one too.
- `Unsaved` is the line. Do not write another one.
- Open the editor when `edit.now` is there, so that a person finds the words without looking for them.
- Give the component that calls the hook a `key` for its thing. Without one, a picture that is uploaded late lands in the next thing shown in the same place. An editor that is gone when its upload ends writes nothing, because the words can have gone on in another one.
- Let the route refuse an older text. A card, a note and a page compare inside the write. `savedSince` in `src/lib/api.ts` is the check for texts that are kept as whole objects. A caller that names no older text saves as before, which old tabs and Claude’s tools need.

## The request of the prompt

**Prompt → 2. Request** saves itself, one request for each person, project and app. It stays out of templates, project context, guest sharing, Claude’s tools and the activity log.

- `src/lib/promptDraft.ts` keeps each key in the browser as above and sends the words after 400 ms without a key, or two seconds of typing, and when the page is hidden or left. The browser forgets them when the dashboard has confirmed them.
- `GET` and `PUT /api/projects/[id]/template/draft?app=…` need a person. The server compares `x-phd-draft-owner` with who is signed in, so a stale tab cannot save into another account.
- `PUT` takes `{ text, revision }`, up to 120,000 characters. A null revision creates once. Clearing advances the revision, so a stale computer cannot bring old text back. The same text again succeeds. Another text answers 409 with the draft of the dashboard to compare.
- Coming back to the tab, a new connection and opening the page look for changes. A save without an answer is tried again every ten seconds. **A refusal is not a lost connection:** after 401 or 403 the line says **Reload after signing in.**, and nothing asks again by itself (#card1555).
- Until 27 December 2026 a tab that did not know who was signed in kept the words under `local`, and every save was refused. The person who opens the request in that browser gets those words, once, through the same check as any other.
- Only words the dashboard confirmed can be read on another computer. There is no version history.
- A request does not expire. It carries the id of its project, because its key is a hash, and goes when the project is [deleted for good](Deleting%20for%20good.md).

## Tests

`test/drafts.test.ts` holds the store and the hooks, `test/promptDraftPage.test.ts` the request in the browser, `test/promptDraft.test.ts` its route, `test/staleSaves.test.ts` and `test/notes.test.ts` the refusals, `test/keptForms.test.ts` the small forms. By hand, for a field you add: type, close the editor in every way there is, reload, and open it again. Switch the network off in the browser’s tools and save. Type on while a slow save is under way. Change the text on another computer before you save. Sign in as somebody else.
