# `src/components/skills/` — the Skills screens ("App global skills")

The parts of `/skills` and `/skills/[name]` that need the browser, and the wording both pages share.
The pages themselves are Server Components (`src/app/skills/`): they call `listSkills` and
`skillDetail` with the viewer's rights — the same functions the API routes call — so a screen
never shows what the API would refuse.

| File | What it does | Notes |
|------|--------------|-------|
| `skillView.ts` | What the screens SAY: badges, the line of facts, the sentence after "Update all" or an upload (in the owner's words or a member's), who sent a request (`requestSender`), its verdict against the standard checks (`requestChecks`, `checksSummary`), the state of a version, and `skillMdHtml` (a SKILL.md rendered without front matter and without images). | Plain TypeScript, no React. Tested in `test/skillsView.test.ts`. |
| `UpdatesBanner.tsx` | "N update requests are waiting" with **Review** and, for the owner, the one-click **Update all**. A member is told the owner decides. | One `POST /api/skills/publish-all`. Versions that need a look are left out by the server and named in the toast. |
| `AddSkill.tsx` | Dialog: the [shared file handler](../../../docs/file-drops.md) passes the transfer directly to `collectDropped`. Drop a skill's **folder** (or choose one), or a `.zip` of it; as a new skill, or as a new version on a skill's page. Says what is wrong with the folder, and what it leaves out, before anything is sent; shows progress; **Cancel upload** stops it. | A folder goes through the upload session (`uploadSkill` in `lib/skills/clientUpload.ts`): only the files the library lacks travel, a large one in 8 MB parts. ZIP files expand in the browser and use the same upload session. The server's own sentence is shown when it refuses. |
| `readDrop.ts` | Turns a drop event, or the files of "Choose a folder", into a flat list of paths and files. Does not walk into `.git`, `node_modules` and the like. | The only part of the upload that needs a real browser, so it holds no rule; every decision is in `clientUpload.ts`, which is tested. |
| `fileView.ts` | The file browser's decisions: the folder tree of one version (`buildTree`, `treeRows`: folders first, `SKILL.md` on top, a chain of single folders as one row, removed files shown), which folders open by themselves (`openAtStart`) and which file is shown first (`firstFile`), where the arrow keys go (`treeKey`), a file's text read in several answers (`textHref`, `joinText`), a line-by-line "what changed" (`lineDiff`), and `revealHidden`, which writes out characters a screen does not draw. | Plain TypeScript, no React. Tested in `test/skillsFileView.test.ts`. |
| `FileBrowser.tsx` | **Files** on a skill's page: the tree, the chosen file's text beside it with line numbers and **Show more**, and for a version that is not the published one the **Changes** against the published version, line by line. | Draws what `fileView.ts` returns. A file's content is only ever a React text child. Anything that is not a text file is a download. |
| `skillPicker.ts` | The **`//` skill picker** of the prompt editor, decided without React: `findTrigger` (`//` at the start of a word, never in a fenced code block; inside inline code the reference goes in bare), `matchSkills` (name start, name, title, description; eight rows), `pickerKey` (Up, Down, Enter, Tab, Esc), `applyPick` (inserts `` `skill:<name>` `` and a space), `pickerStatus` (what the live region says), `toPickerSkills` (published skills only, from `GET /api/skills?published=1&state=published`). | Plain TypeScript. Tested in `test/skillPicker.test.ts`. Drawn by `components/MarkdownEditor.tsx` when `skillPicker` is set (the Prompt tab). |
| `SkillTemplate.tsx` | **Download template**: a `.zip` of a new skill in the recommended layout (`skillTemplate` in `lib/skills/layout.ts`), built in the browser. | No request. A test opens the same `.zip` with the library's reader. |
| `SkillActions.tsx` | `PublishButton`, `RejectButton`, `RestoreSkill`, `SkillSettings` (on every device, tags, delete). | Each is one request; the route checks the caller again. |

## Rules

- **>>> RULE: only the owner publishes.** The pages show Publish / Reject / Settings only when
  `canPublish` is true (the owner, signed in); the routes refuse a token and a team member
  whatever the page shows. A member sees their own request as waiting, and is told who decides.
- **>>> RULE: one control says which list is showing.** "All skills | Update requests | Deleted"
  (`.subtabs`, as links, with counts). A row under **Update requests** is a request to decide:
  who sent it, what they say changed, how much changed, and how it stands against the standard
  checks (`requestChecks`, `checksSummary`). It links to the WAITING version.
- **>>> RULE: the request's page shows every standard check**, passed or to look at
  (`standardChecks`), not only the failures: with only failures shown, a clean version shows
  nothing, and nothing reads as "nothing was checked".
- **>>> RULE: "Update all" never publishes a version that needs a look** (it pre-approves tools,
  defines hooks, runs a command on load, or may hold a secret). Those are opened one by one
  (`/skills/<name>?v=<n>`), where the page says what to look at, and published there.
- **>>> RULE: a waiting version is read on the page before it is published, so the page must be
  safe to open.** `skillMdHtml` drops images (an image is a request from the reader's browser to an
  address the file chose) and `renderMarkdown` escapes raw HTML. A file is shown as plain text (`FileBrowser.tsx` puts it on
  the page as a text child and nowhere else — never as HTML, a link target, an image address or a
  style), and the file route serves a file as a download, never as a page.
- **>>> RULE: what a reviewer reads is what Claude would read.** A skill is text Claude reads, and
  a file can hold text no screen draws (zero-width and "tag" characters) or show a line in another
  order than it is stored in (direction overrides). `revealHidden` writes each such character out,
  like `<U+202E>`, in the text view and in the change view, and the view says how many there are.
  The joiners and direction marks of ordinary Hindi, Bengali, Persian, Arabic and emoji are left
  alone (the list and the reason are in `fileView.ts`).
- **>>> RULE: a version that is not the published one is shown AGAINST the published one.** The
  tree marks every added, changed and removed file and opens the folders on the way to them; the
  page opens on `SKILL.md` when it changed. Two versions of a file are compared only when both
  were read to their end: half a file compared would hide a change.
- Publishing, rejecting and "on every device" are plain buttons: each can be taken back from the
  same screen. Deleting asks first, and can be undone for 30 days from **Deleted** on `/skills`.

## Not built yet

A file longer than one
answer of the text route (2,000 lines or 60,000 characters) is read in parts with **Show more**,
but is not compared line by line. `docs/build/README.md` has the state.

**Not checked by eye:** these screens were built and tested without a browser on the build machine
(typecheck, lint, the production build, the upload code run against the real routes, and the
skill page fetched from the built app with two versions of a skill: the tree, the change marks and
the first file come out of the server as designed). The first person to open the Add skill dialog
in a real browser should drop a folder once and watch it, and should open a waiting version once:
the arrow keys in the tree, the scrolling of a long file and the colours of the change view have
not been seen on a screen.
