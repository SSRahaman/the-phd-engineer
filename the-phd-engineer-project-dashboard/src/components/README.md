# `src/components/` — client components

Interactive leaves only (`"use client"`). Pages are Server Components that fetch
data; these are the parts that need the browser.

| Component | What it does | Notes |
|-----------|--------------|-------|
| `useDraft.ts`, `Unsaved.tsx` | Words a person typed that are not saved yet: the hooks `useDraft` (something new) and `useEdit` (something that exists), the line **Not saved yet.** and the choice when somebody saved another text (`OtherText`). | `>>> RULE:` every field where a person writes more than a word uses them. [Drafts](../../docs/drafts.md) |
| `useUpload.tsx` | Uploading into a folder of the Drive or of a project: reads which names are taken, asks once (**Replace**, **Keep both**, **Cancel**), then sends the files one after the other. A second selection waits for the first. | `>>> RULE:` no file takes the place of another one without this question. [Files](<../../../phd documentation/dev documentation/Files.md>) |
| `PromptTab.tsx` | `usePromptDraft` restores the latest request for the current account, project and app. Parts 1 and 3 are edits like any other. | [Drafts](../../docs/drafts.md) |
| `NotesTab.tsx` | A project's **Notes**: the list and the editor, which saves by itself a moment after the last key. | One save after the other, each on the version the one before made. **All notes** leads back and decides nothing. |
| `ResourcesTab.tsx` | Settings → Resources accepts one SVG on **Replace icon**. | [File drops](../../docs/file-drops.md) reuse the existing upload and server sanitization. |
| `BoardView.tsx` | A board: lanes To do → Working on it → Testing → UAT → Done, cards that are dragged with the mouse or the keyboard, search, kind and app filters. A card opens the **drawer** (`board/CardDrawer.tsx`): description, tags, priority, lane, app, and its history with every move, its reason and who made it. | **`>>> RULE`: the board is the person's AND Claude's:** add, edit, move and delete from either side, in one history. Only a person accepts a card into Done, sends feedback on UAT or asks for rework. A bug has a red icon and no other sign. How it loads and draws: [the board](../../docs/board.md). |
| `DirBubble.tsx` | Dependency-free circle-pack (spiral placement) of the directory tree; click a folder to drill in. | Fed by `Project.dirTree`. `humanBytes` lives in `lib/fmt.ts` (server+client safe). |
| `GitTab.tsx` | The project **Git** view — scans on open + fetches the remote, **alerting (amber banner) when there are commits to pull**. Branch/upstream, remote link, ahead/behind, dirty files, latest commit; gated **Pull (ff-only)** / **Push** (confirm). **Git account** block (assign a default credential + **Push to repo** with its token), **version travel** (history → "Travel here" → detached HEAD "Return to <branch>"), and **Pull requests** (list / open / merge). | Over `/api/projects/{id}/git*`. Ambient auth for plain pull/push; the credential picker + token push/PRs use the vault (`ForgeVault`) — assign one per project. |
| `GuideView.tsx` | The **Guide** page (`/guide`): the sections of `lib/guide.ts` in groups on the left (a dropdown on a phone), one section at a time, with Previous and Next. Written for a person with no technical background; the last section is for Claude. Its pictures lie in `guide/pictures/`, written by `npm run pictures` (`scripts/guide-pictures/README.md`); `MarkdownViewer` shows them through its `pictures` prop, and only this page gives it one. |
| `SettingsView.tsx` | **Settings**: General, Git credentials (`ForgeVault`), Files, Backup (`BackupTab`), Cloud, Resources (`ResourcesTab`), Abbreviations (`AbbrManager`). A new setting becomes a tab. | The tab is in the address (`?tab=`). |
| `BackupTab.tsx` | **Settings → Backup**, for the owner: everything in one file, and the credentials in a second one behind a passphrase. | What it says is in the files comes from `lib/backup/plan.ts`. The browser itself fetches the backup, as a form, so the file never passes through the page. Rules: [`lib/backup/README.md`](../lib/backup/README.md). |
| `ForgeVault.tsx` | **Settings → Git accounts** — the token vault: add a named GitHub/GitLab credential (host + **fine-grained / classic** for GitHub, PAT for GitLab), validated on add, list, delete. | Token is a write-only password field; only a masked tail is ever shown. Over `/api/settings/forge`. |
| `StackTab.tsx` | The project **Stack** — every detected library **with its version**, grouped + searchable, each with a **cheatsheet** (bundled `lib/cheatsheets.ts` default or a version-specific custom one). | Fed by `Project.libraries` (indexer `detectLibraries`). |
| `DocsTab.tsx`, `DocPageList.tsx` and `SharedReader.tsx` | Project Docs and the Guest Portal share one searchable list of [pages in folders](../../docs/documentation-reader.md) that open and close. | Guests see only the current grant. The owner can also edit and view indexed file names. `PageText.tsx` loads the text of the open page and follows its links for both. |
| `UsedSkillsPanel.tsx` | The skills Claude used in this project, on the Prompt tab, each with **Remove** or **Add back**. | A removed skill stays in view: Claude may use it again, and it must not come back by itself. |
| `StandingRules.tsx` | The rules every project carries (`lib/standingRules.ts`), closed until asked for, on the SOP and Prompt tabs. | No Edit button: an edited SOP or prompt cannot lose them. |
| `PathTree.tsx` | A long list of paths as folders that open and close: repository files, folders with no README, screenshots. | Uses `buildTree` from `skills/fileView.ts`. Names stay as they are on disk. |
| `DriveManager.tsx` | The **Drive** (`/drive`) file manager — **grid + list views** (persisted), breadcrumb, drag-and-drop upload, new folder/markdown, **inline rename**, added/modified **times**, **added-by** (Claude vs you), **whole-drive search** + a **multi-select type filter** (folder/image/svg/pdf/md/js-ts/css/json/sheets, ANY-match) + **sort** (name/added/modified/size, asc/desc), recursive-delete, and a preview pane (images render, **markdown viewer+editor**, else download). Animated (kflow-style list rows + card lift + fade-in). | Over the `drive_nodes` tree + ObjectStore; each version of a file has a storage name of its own. Uploads go through `useUpload`. Search is global (`/api/drive/search`); filter + sort are client-side; folders always sort first. Nodes are addressed by **`id`** — `name` is display-only. |
| `RichEditor.tsx` | Tiptap rich-text editor (StarterKit + Link + Placeholder + TaskList + **Image**) with a toolbar and the **`$`-abbreviation menu** (ported from kflow). **Paste / drop / pick an image** → uploaded to `/api/uploads`, embedded as `<img src>`. Emits HTML via `onChange`; the server sanitizes on store (keeps `<img>` with http(s)/relative src). Dynamic `$now`/`$today` at insert; the rest from the DB (shared cache; `invalidateAbbrCache()` after edits). | First menu item is "None" so a stray `$` never expands. Image refs survive AI fetch. |
| `MarkdownEditor.tsx` | The markdown field: write, preview or both; a toolbar; a **`/` menu** of blocks; three sizes; pasted or dropped images uploaded as markdown. With `skillPicker` (the Prompt tab), **`//` opens a searchable list of the published skills** and inserts `` `skill:<name>` ``, which the composed prompt tells Claude to load. | The picker's rules are in `skills/skillPicker.ts` (tested); the block menu and the skill list share one positioned `<ul>`. |
| `ProjectPicker.tsx` | Searchable, auto-populated project dropdown (autocomplete). `value` + `onChange` in. | Fetches `/api/projects` once. |
| `AbbrManager.tsx` | The abbreviation-setup UI (list / add / delete). Invalidates the editor's abbr cache on change. | `/abbreviations`. |
| `Toaster.tsx` | Custom animated **toasts** — `toast(msg,type)` from anywhere; replaces native `alert`. Mounted once in the layout. | House rule: no native alert/prompt. |
| `ConfirmButton.tsx` | The house **confirm** for a destructive click — replaces `window.confirm`. On first click the trigger swaps in place to a short question + Confirm/Cancel (no overlay, no native dialog). | `question`, `confirmLabel`, `onConfirm` + normal button props. Used by PromptTab (Re-generate) and ResourcesTab (Remove). |
| `PromptButton.tsx` | The house **text/number prompt** for a click that needs one value — replaces `window.prompt`. First click swaps the trigger in place to an inline input + OK/Cancel; `onSubmit(value)` fires with the trimmed value. | `placeholder`, `defaultValue`, `inputType`, `submitLabel`, `onSubmit` + button props. Used by ResourcesTab (Add product) and FlowCanvas (custom export scale). |
| `Tooltip.tsx` | Animated **tooltip** + `HelpTip` (`?`). | Reduced-motion aware. |
| `Dropdown.tsx` | The app's **custom select** — a controlled listbox (trigger styled like `.input`, animated popover, keyboard-accessible, outside-click close, theme-aware). | **House rule: never ship the native `<select>`** — its chrome breaks the UI philosophy. Use this everywhere. `size`/`align`/`width` props. |
| `AppContextMenu.tsx` | Custom **right-click** menu whose options adapt to the current module (path). Shift+right-click → native. | Navigation-first; some actions dispatch window events (`phd-reindex`). |
| `AssetsTab.tsx` | Project assets — folders (default + custom), **drag-and-drop upload**, **searchable + taggable** files, a **folder button** that moves a file, set-logo, **icon configs** (module/section/option), and the project **colour palette** editor. | Bytes via the ObjectStore; SVG sanitized + served sandboxed. Uploads go through `useUpload` and are **id-stable** (a new version keeps the id). Icon-assign uses the custom `Dropdown`. |
| `NewProject.tsx` | Create-project control (POST); surfaces the unique-name 409. | Boards are AI/auto-created — no manual "new" control. |
| `ThemeToggle.tsx` | Light-default theme toggle; stamps `[data-theme]`, persists to localStorage. | — |
| `files/` | The **Files** page and a project's Files tab (`FilesList.tsx`). `filesFeed.ts` holds when the page asks and what it may say before it knows where a file is used. | `Files.md` in `phd documentation/dev documentation`. Held by `test/filesFeed.test.ts`. |
| `skills/` | The **Skills** screens (`/skills`, `/skills/[name]`): the one-click **Update all** banner, **Add skill** (.zip), publish / reject / restore, a skill's settings, and the shared wording (`skillView.ts`). | See `skills/README.md`. Only the owner publishes; what anyone else sends is an update request, listed under **Update requests** and safe to read before it is published. |

## House rules

- **No Unicode emoji in UI chrome** — use `lucide-react` icons.
- **Inputs are borderless** and lift on focus (`.input`) — never a border/ring.
- **Never the native `<select>`** — use `Dropdown` so every control matches the UI philosophy.
- **No native dialogs** — never `window.alert/confirm/prompt` (they show the "127.0.0.1 says…" chrome). Use `Toaster` for alerts, `ConfirmButton` for confirms, `PromptButton` for a single-value prompt, and inline editors/panels for anything richer.
- Respect `prefers-reduced-motion`.

## `shell/` — the frame around every page

| File | What it does |
|------|--------------|
| `../AppShell.tsx` | The sidebar, the icon rail, the phone's top bar and drawer. Owns whether the drawer and the command palette are open. |
| `shell/nav.ts` | The navigation, defined once: read by the sidebar, the top bar's title and the palette's "Go to" rows. |
| `shell/SidebarNav.tsx` | The navigation's markup, with the Search button on top. |
| `shell/CommandPalette.tsx` | The command palette (Ctrl K, Cmd K on a Mac): draws the box and the rows, asks `GET /api/search`, keeps the recent list in this browser. Also `useMac()` and `clearRecents()`. |
| `shell/paletteModel.ts` | Every decision of the palette, pure: rows and their order, key moves, the opening key, what may be a link, how a match is marked, how the server's answer is read, what a screen reader is told. Held by `test/paletteModel.test.ts`. |
| `shell/UserMenu.tsx`, `LiveIndicator.tsx`, `BrandMark.tsx` | Who is signed in and the way out (which also clears the palette's recent list); the live dot (only with live updates on); the mark. |
| `shell/ServerAway.tsx` | One line at the top of the page while the server cannot be reached. |
| `shell/SignedOut.tsx` | The same place when the sign-in has ended, with the way to sign in again. |

`>>> RULE:` a rule of the palette goes in `paletteModel.ts` with a test, never in
`CommandPalette.tsx`. Nobody can look at the palette on a machine without a browser, so what is
not in the model is not checked by anything. Look and behaviour: `docs/ui-spec.md` §4c.
