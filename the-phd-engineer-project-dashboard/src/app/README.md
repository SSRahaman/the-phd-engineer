# `src/app/` — App Router (pages + API)

Server Components fetch from `lib/store` and render; interactive pieces are the
client components in `src/components`.

No page has a `loading.tsx`. While the next page is on its way the shell says so
([`components/shell/PageWait.tsx`](../components/shell/PageWait.tsx) gives the reason).

Next prepares every link that comes into view, and works out the title of the page behind it. So
`generateMetadata` reads one row, or a board and its lanes, and never a list (`test/pageReads.test.ts`).

| Route | Screen | Reads |
|-------|--------|-------|
| `/` | Home: what waits for a decision, what Claude is doing now, what happened, the projects. Bounded reads. | projects, boards, sessions |
| `/projects` | Every project, most recently changed first; **New project**. | `listProjects` (one read) |
| `/projects/[id]` | One project (`ProjectPage`): Overview, Board, SOP, Prompt, Sessions, Code, Knowledge, Files, Activity. Each tab reads its own list when opened. | `getProject` and the board (`getBoardInfo`), then per tab |
| `/boards` | The boards, one per project. Lists and opens; a board is made and removed with its project. | `listBoards`, then `getBoardInfo` for the 24 boards on the page |
| `/boards/[id]` | One board (`BoardView`): lanes To do → Working on it → Testing → UAT → Done. Back goes to the project. | `getBoardInfo`: no descriptions |
| `/sessions` | Claude Code sessions synced from every computer (`SessionList`): name, star, search. | client fetches |
| `/sessions/[id]` | One session: its facts and the conversation, newest turns first. Read again when its reader comes back. | session + turns |
| `/devices` | Every computer that runs the agent, most recently seen first. | devices, projects, newest sessions (three reads) |
| `/machine` | The machine this dashboard runs on: processor, memory, disks, a two-hour history, running Claude Code programs with their folder and latest session, listening ports, busiest programs. Laid out for a phone. Offered in the navigation only where sign-in is required and the system is macOS or Linux (not Cloud Run). | nothing on the server: the view asks `GET /api/host` every 5 seconds while the tab is in view (a signed-in admin only) |
| `/skills` | The skills library, titled **App global skills**: search, tags, **Add skill** (a `.zip` or a folder), **Download template** (the recommended layout, built in the browser), **Update all**, and one switch between **All skills**, **Update requests** (`?show=waiting`: what Claude, a device or the team sent, each with its sender, note and standing against the standard checks, waiting for the owner) and **Deleted** (`?show=deleted`, to restore). | see [`../lib/skills/README.md`](../lib/skills/README.md) |
| `/skills/[name]` | One skill: the rendered `SKILL.md`, the files as a tree, versions with Publish / Reject / go back, a waiting version shown against the published one (who proposed it, Claude or a person, and its note), devices, settings. | the same |
| `/files` | One list over pasted images, assets and Drive files, with where each is used; single and bulk delete. | client fetches; the retention line on the server |
| `/drive` | The workspace file manager (`DriveManager`): folders, uploads, markdown documents. | client fetches |
| `/bin` | What was deleted and can come back (`BinView`); **Delete forever** and **Empty bin** are the only permanent steps. | `listTrash` |
| `/connect` | Connect: the commands for a computer and for any MCP client, the server address, and **What Claude gets**: the tools (counted by what they do), what a person can attach, what a person can start. That section is read from the endpoint's own tables, never typed twice. | `listDevices`; `buildTools` / `buildResources` / `buildPrompts` (described, never called) |
| `/guide` | The guide (`GuideView`): set-up, connecting Claude, the SOP loop, every command and tool. Also at `/api/guide` for Claude. | the guide text |
| `/settings` | Settings (`SettingsView`): General, Git credentials, Files, Cloud, Resources, Abbreviations. | client fetches |
| `/abbreviations` | The old address of the Abbreviations setting; redirects to `/settings?tab=abbreviations`. | nothing |
| `/access` | Access: tokens, devices, connected apps, browser sessions, people, password, audit. The page decides what the viewer may see; `/api/access/*` checks every request again. | the viewer; lists by client fetch |
| `/shared` | Google sign-in and view-only links. Each request verifies the viewer and reads the live permission. | scoped reader session and explicit grants |
| `/login` | Sign in: a title and the form. Sends on when sign-in is off, when there is no owner yet, or when already signed in. | sign-in settings |
| `/setup` | The one-time owner claim, or joining by invitation (`?invite=`). | whether an owner exists; the invitation |
| `/activate` | Where `phd login` sends a person to approve a device with the code the terminal printed. Behind sign-in. | the device request |
| `/oauth/authorize` | The consent screen an MCP client sends a person to: Allow or Deny. An invalid request is shown here and the browser goes nowhere. | the OAuth request |
| `/api/*` | The REST API and the MCP endpoint. | see [api/README.md](api/README.md) |

>>> RULE: every `page.tsx` has a row here and every row names a page that exists.
`test/appRoutes.test.ts` holds the table to the folder, both ways, so a screen cannot be added,
renamed or removed without this table changing in the same commit.

- `layout.tsx` — the shell around every screen (`AppShell`: sidebar, tablet rail, phone drawer),
  the toaster, and the theme chosen before the first paint; `globals.css` — the design system
  (`docs/ui-spec.md` is its specification).
- No page is built in advance: `layout.tsx` is `force-dynamic`, because the frame around every page says who is
  signed in. A page need not say it again.
- `error.tsx` — what stands in place of a page that the server could not draw, inside the shell, with **Try again**.
- `not-found.tsx` — what stands at an address that leads nowhere, such as a link to a deleted project, with the way to the Bin.

What is planned and not built is in [`../../ROADMAP.md`](../../ROADMAP.md).
