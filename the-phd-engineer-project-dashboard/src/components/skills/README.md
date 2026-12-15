# `src/components/skills/` — the Skills screens

The parts of `/skills` and `/skills/[name]` that need the browser, and the wording both pages share.
The pages themselves are Server Components (`src/app/skills/`): they call `listSkills` and
`skillDetail` with the viewer's rights — the same functions the API routes call — so a screen
never shows what the API would refuse.

| File | What it does | Notes |
|------|--------------|-------|
| `skillView.ts` | What the screens SAY: badges, the line of facts, the sentence after "Update all" or an upload, the state of a version, and `skillMdHtml` (a SKILL.md rendered without front matter and without images). | Plain TypeScript, no React. Tested in `test/skillsView.test.ts`. |
| `UpdatesBanner.tsx` | "N skills have updates waiting" with **Review** and the one-click **Update all**. | One `POST /api/skills/publish-all`. Versions that need a look are left out by the server and named in the toast. |
| `AddSkill.tsx` | Dialog: drop a skill's **folder** (or choose one), or a `.zip` of it; as a new skill, or as a new version on a skill's page. Says what is wrong with the folder, and what it leaves out, before anything is sent; shows progress; **Cancel upload** stops it. | A folder goes through the upload session (`uploadSkill` in `lib/skills/clientUpload.ts`): only the files the library lacks travel, a large one in 8 MB parts. A `.zip` is one `POST /api/skills/import` (≤ 32 MB). The server's own sentence is shown when it refuses. |
| `readDrop.ts` | Turns a drop event, or the files of "Choose a folder", into a flat list of paths and files. Does not walk into `.git`, `node_modules` and the like. | The only part of the upload that needs a real browser, so it holds no rule; every decision is in `clientUpload.ts`, which is tested. |
| `SkillActions.tsx` | `PublishButton`, `RejectButton`, `RestoreSkill`, `SkillSettings` (on every device, tags, delete). | Each is one request; the route checks the caller again. |

## Rules

- **>>> RULE: only a person publishes.** The pages show Publish / Reject / Settings only when
  `canPublish` is true; the routes refuse a token whatever the page shows.
- **>>> RULE: "Update all" never publishes a version that needs a look** (it pre-approves tools,
  defines hooks, runs a command on load, or may hold a secret). Those are opened one by one
  (`/skills/<name>?v=<n>`), where the page says what to look at, and published there.
- **>>> RULE: a waiting version is read on the page before it is published, so the page must be
  safe to open.** `skillMdHtml` drops images (an image is a request from the reader's browser to an
  address the file chose) and `renderMarkdown` escapes raw HTML. Files are links to the file route,
  which serves them as downloads, never as pages.
- Publishing, rejecting and "on every device" are plain buttons: each can be taken back from the
  same screen. Deleting asks first, and can be undone for 30 days from **Deleted** on `/skills`.

## Not built yet

A `.zip` over 32 MB (the dialog says to drop the unzipped folder instead), a line-by-line "what
changed" view, and a text preview of a file. `docs/build/README.md` has the state.

**Not checked by eye:** these screens were built and tested without a browser on the build machine
(typecheck, lint, the production build, and the upload code run against the real routes). The first
person to open the Add skill dialog in a real browser should drop a folder once and watch it.
