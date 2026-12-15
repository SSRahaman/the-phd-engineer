# `src/components/skills/` — the Skills screens

The parts of `/skills` and `/skills/[name]` that need the browser, and the wording both pages share.
The pages themselves are Server Components (`src/app/skills/`): they call `listSkills` and
`skillDetail` with the viewer's rights — the same functions the API routes call — so a screen
never shows what the API would refuse.

| File | What it does | Notes |
|------|--------------|-------|
| `skillView.ts` | What the screens SAY: badges, the line of facts, the sentence after "Update all" or an upload, the state of a version, and `skillMdHtml` (a SKILL.md rendered without front matter and without images). | Plain TypeScript, no React. Tested in `test/skillsView.test.ts`. |
| `UpdatesBanner.tsx` | "N skills have updates waiting" with **Review** and the one-click **Update all**. | One `POST /api/skills/publish-all`. Versions that need a look are left out by the server and named in the toast. |
| `AddSkill.tsx` | Dialog: drop or choose a `.zip` of a skill's folder; as a new skill, or as a new version on a skill's page. | One `POST /api/skills/import` (≤ 32 MB). The server's own sentence is shown when a `.zip` is refused. |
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

Sending a folder or a `.zip` over 32 MB from the browser (in parts, through the upload session),
a line-by-line "what changed" view, and a text preview of a file. `docs/build/README.md` has the state.
