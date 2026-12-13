/**
 * The in-app Guide book — how to set a project up, connect Claude (CLI / Desktop /
 * Chrome), and work so context is never lost. Plain-markdown sections, so the same
 * source renders for humans (GuideView) and can be served to Claude (`/api/guide`,
 * `phd_guide`) — the whole point is that Claude in ANY surface can re-read this.
 *
 * >>> RULE: keep this factual — every command/tool named here must actually exist
 * (the MCP tools are the real 74 from mcp/dashboard.mjs — 35 read + 39 write). No
 * invented commands, and no stale counts: recount when the server changes.
 */

export interface GuideSection { id: string; title: string; body: string }

export const GUIDE: GuideSection[] = [
  {
    id: "overview",
    title: "What this is",
    body: `**The PhD Engineer** is two connected pieces:

- **This dashboard** — your project's "big brain": a mind-map of your codebase, boards, docs, a Drive, Git, and per-project memory + a working log.
- **The \`the-phd-engineer\` skill + its MCP server** — how **Claude** reads and builds all of the above, over a REST API, from **Claude Code CLI, Desktop, or Chrome**.

The dashboard is where *you* look; the skill + MCP is how *Claude* drives it. Once connected, Claude has full, native control of your project's knowledge — and, just as importantly, a durable place to write down what it's doing so it **never forgets context between sessions**.`,
  },
  {
    id: "install",
    title: "Set up the app — Developer & Non-developer",
    body: `The dashboard is a **full-stack** app (Next.js 16 + React 19 + TypeScript, a pluggable database — file-based **SQLite** by default, or **MariaDB / PostgreSQL** — and a file store). Two ways to run it:

**Non-developer (no terminal, no coding):**
1. Open the project folder \`the phd engineer project/the-phd-engineer-project-dashboard\`.
2. **Double-click \`setup.command\`** once (it installs everything; if it asks for Node, get it from [nodejs.org](https://nodejs.org) → the green **LTS** button, then double-click again).
3. **Double-click \`start.command\`** to run it. Your browser opens the dashboard.
4. First run: **Settings → Storage & data → "Set up on this computer"** (one click — a file-based database, nothing to configure).

**Developer:**
\`\`\`
cd "the phd engineer project/the-phd-engineer-project-dashboard"
npm install
npm run dev        # http://127.0.0.1:4319   (or: npm run build && npm start)
npm run seed       # optional: fill every feature with demo data to explore
\`\`\`
- **Storage** is portable and pluggable: the default is one SQLite file + a folder of objects under \`data/\` (relocatable to an SSD). To use a server DB, connect it in **Settings → Storage & data** (MariaDB/PostgreSQL). Secrets live only in \`phd.config.json\` (gitignored).
- **The skill/MCP** lives beside it in \`the phd engineer project/the-phd-engineer\`. Both dirs share one git repo.

Either way, the next step is the same — create a project and connect Claude (below).`,
  },
  {
    id: "quick-start",
    title: "Quick start (5 minutes)",
    body: `1. **Create a project** — go to **Projects → Add project**. Give it a name and the **folder where your code lives on this computer** (the root path).
2. **Index it** — open the project → **Overview → Re-index**. This walks your codebase and fills in the tech stack, the directory map, features, and libraries.
3. **Get an API key** — **Settings → API keys → Create**. Copy it (it's shown only once).
4. **Connect Claude** — install the skill and paste the key (see *Connect Claude* below).
5. **Tell Claude to start** — in any Claude Code surface, say:
   > *"Use the-phd-engineer skill. Load my project context with phd_project_context for project #proj1, follow its SOP, then …"*

That's it. Claude now reads your project, follows its rules, and logs everything it does.`,
  },
  {
    id: "connect",
    title: "Connect Claude (CLI · Desktop · Chrome)",
    body: `Claude reaches the dashboard through the **\`the-phd-engineer\` skill**, which ships an **MCP server**. Connect once:

**1. Create an API key** — **Settings → API keys → Create**, copy it.

**2. Install the skill + point it at the dashboard:**
\`\`\`
npm install -g the-phd-engineer
\`\`\`
It asks for your **Dashboard URL** (e.g. \`http://127.0.0.1:4319\`) and the **API key**, and writes them to \`~/.the-phd-engineer/config.json\`. Not a terminal person? Run \`npx the-phd-engineer setup\` any time to (re)connect.

**3. Register the MCP server with Claude Code** (one line — the name must come FIRST, before flags):
\`\`\`
claude mcp add the-phd-engineer -s user -e PHD_MCP_WRITE=1 -- node ~/.claude/skills/the-phd-engineer/mcp/dashboard.mjs
\`\`\`
- \`-s user\` makes it available in **every** project (not just the current folder).
- \`-e PHD_MCP_WRITE=1\` enables the **write** tools (add cards, log, memory…). Leave it off for a read-only connection — without it the server exposes 35 read tools; with it, all 74.
- If the skill lives elsewhere, point at that copy's \`mcp/dashboard.mjs\` instead.

**4. Verify, then restart Claude Code:**
\`\`\`
claude mcp get the-phd-engineer
\`\`\`
It should print **Status: ✔ Connected**. New sessions then have every \`phd_*\` tool natively.

| Surface | How it connects |
|---|---|
| **Claude Code CLI** | The \`claude mcp add …\` line above. The skill + tools are then available in every session. |
| **Claude Desktop** | Same MCP server — add it in Desktop's MCP settings (the install prints the exact line). |
| **Claude in Chrome** | Talks to the same dashboard URL; the browser UI is trusted same-origin, external calls use the API key. |

**Local vs hosted:** reads (GET) are open; every change carries the API key as \`Authorization: Bearer <key>\`. The dashboard's own browser UI is trusted because you're at the machine.`,
  },
  {
    id: "sop",
    title: "The working loop — how Claude keeps context",
    body: `This is the heart of it. A Claude session can end at any time; the next one must be able to pick up mid-thought. So Claude works like this — and you should ask it to:

1. **Open cold with one call.** Before touching anything, Claude calls **\`phd_project_context\`** — one response with the project's identity + philosophy, the **SOP to read before editing**, the recent **session-stamped log**, memory, open tasks/issues, the boards, git status, the stack's **recommended skills**, and any **human UAT feedback** waiting for it.
2. **Follow the project SOP.** Each project has numbered steps ("read this before touching the code") on its **SOP** tab — Claude reads them first. Add your own via the tab or ask Claude to.
3. **Log every small change** as it goes — \`phd_log\`, stamped with Claude's **session id** — so a later session can trace exactly what a past one did. Not a summary at the end; a running trail.
4. **Commit every small change** to git the same way.
5. **Write non-obvious decisions to memory** immediately (the **Memory** tab / \`phd_add_memory\`).

The test: *if this session ended right now, could the next one rebuild its intent from the log, memory, and commits alone?* That's how Claude avoids forgetting.`,
  },
  {
    id: "commands",
    title: "Commands & tools reference",
    body: `**Setup commands (you run these once, in a terminal):**

| Command | What it does |
|---|---|
| \`npm install -g the-phd-engineer\` | Install the skill; prompts for the dashboard URL + API key. |
| \`npx the-phd-engineer setup\` | Re-connect / change the URL or key any time. |
| \`claude mcp add the-phd-engineer -- node <skill>/mcp/dashboard.mjs\` | Register the MCP server with Claude Code. |

**Claude Code built-ins that protect context** (use between phases):

| Command | When |
|---|---|
| \`/compact\` | Summarise the conversation at a clean break between phases (stays in the same chat). |
| \`/clear\` | Start fresh — safe *because* the project's state lives in the dashboard, not only in the chat. |

**The MCP tools Claude issues** (these are the real "commands" Claude uses — 74 total; reads are open, writes need the key):

- **Resume & project:** \`phd_project_context\` (call FIRST), \`phd_get_project\`, \`phd_list_projects\`, \`phd_create_project\`, \`phd_index_project\`, \`phd_update_project\`, \`phd_resolve_ref\` (#proj7/#task34/#bug34).
- **Work items:** \`phd_list_items\` (pass \`app\` on a bench), \`phd_raise_item\` (name its \`app\`), \`phd_set_item_status\`, \`phd_set_item_app\` (re-file it), \`phd_move_item\` (move it through the lanes).
- **Memory & log & SOP:** \`phd_list_memory\`/\`phd_add_memory\`, \`phd_list_log\`/\`phd_log\` (stamp your session id!), \`phd_list_sop\`/\`phd_add_sop\`.
- **Boards:** \`phd_list_boards\`, \`phd_get_board\` (each card carries its \`appRef\`), \`phd_create_board\`, \`phd_add_card\` (pass \`app\` on a Frappe bench), \`phd_move_card\` (with a *why* note), \`phd_card_history\`.
- **Mind-map:** \`phd_list_flows\`, \`phd_get_flow\`, \`phd_create_flow\`, \`phd_update_flow\`.
- **Docs, stack, structure:** \`phd_list_docs\`/\`phd_add_doc\`, \`phd_read_file\`, \`phd_list_cheatsheets\`/\`phd_set_cheatsheet\`, \`phd_set_structure\`.
- **Drive & assets:** \`phd_list_drive\`, \`phd_search_drive\`, \`phd_drive_folder\`, \`phd_add_drive_doc\`, \`phd_list_assets\`/\`phd_list_folders\`, \`phd_add_folder\`, \`phd_set_icon\`, \`phd_tag_asset\`, \`phd_set_palette\`.
- **Git:** \`phd_git_status\`, \`phd_git_log\`, \`phd_git_prs\`, \`phd_git_fetch\`, \`phd_git_pull\`, \`phd_git_push\`, \`phd_git_push_token\`, \`phd_git_checkout\` (version travel), \`phd_git_create_pr\`, \`phd_git_merge_pr\`.
- **Health:** \`phd_health\`.`,
  },
  {
    id: "boards",
    title: "How the board works (yours and Claude's, with one review lane)",
    body: `The kanban board runs *To do → Working on it → Testing → UAT → Done*, and **both of you write to it**: Claude adds and moves cards through the lanes recording *why* on each move, and you can add, edit, move and delete cards yourself. Every change — yours or Claude's — lands in the same timestamped card history, attributed, so a card's trail stays complete.

The **UAT** lane is the review channel: there you leave rich-text **feedback**, **Request rework** (which moves the card back with your reason) or **Accept** — the only route to *Done*, and yours alone. Claude sees your feedback next session via \`phd_project_context\` → \`humanFeedback\`.

### On a Frappe bench, every card names its app

A bench holds many apps under \`apps/\` but has **one** board, so a card that doesn't say which app it belongs to leaves Claude guessing which codebase to open. Each card therefore carries an **app**:

- It shows as a small chip on the card face and in the card's panel.
- The **All apps** picker above the lanes narrows the board to one app — or to **Not filed under an app**, which is how you find the ones that were missed. Nothing is hidden by default: the board is where the whole backlog lives, tasks and bugs included, each stamped with its own app.
- **You can set it yourself.** Open a card → **App** → pick the app (or *the bench itself*). Use this whenever Claude forgets to tag one or files it under the wrong app; the change joins the card's history like any other edit. **Tasks and bugs work the same way** — open one on the board, or change it on the project's *Tasks & issues* tab, and it moves to that app's list.
- **Off a Frappe bench** there are no apps to choose between, so each card is tagged with the **project's own name** automatically — nothing to fill in.
- A card added while one app is showing belongs to that app.

Whichever way Claude asks for a board — \`phd_get_board\`, \`phd_project_context\` or \`phd_list_boards\` — it gets the **tasks and bugs on it**, not only the cards, plus per-lane totals that already count them. So "what's on this board" reads the same to you and to Claude.

### Tasks and bugs move through the lanes too

A raised task or bug appears on the board in **To do** and travels the lanes just like a card: open it and use its **Lane** picker, or ask Claude to (it has \`phd_move_item\`). So a bug someone is actually working on sits in *Working on it*, where you can see it.

Moving it does **not** close it — the lane says where the work is, the status says whether it is still open. Resolve or close it on the project's *Tasks & Issues* tab and it leaves the board from wherever it was.

Why it matters beyond the label: when Claude claims a card, the **briefing** it gets back — the folder path, that app's SOP, its connected projects, its read-only status — is scoped to **the card's app**. Filing a card correctly is what points the next session at the right code.`,
  },
  {
    id: "claude-workspace",
    title: "The .claude workspace — find an old session",
    body: `**Sidebar → .claude** browses what Claude keeps on this machine (\`~/.claude\`): every **session** transcript, the **memory** notes, and your installed **skills**. A project also has its own \`.claude\` tab for the folder inside it.

**The folder is never written to.** Claude Code owns those files and this app only reads them.

### Name a session so you can find it again

A session is recorded under a uuid like \`dd268e53-8ec1-…\`, so a list of them is unreadable — you'd have to open each one to remember what it was. Click **Name** on any session and give it something you'll recognise ("Frappe roster debugging"). The name shows in place of the uuid, with the uuid still underneath, and **Rename** or the **✕** changes or clears it later.

That name is stored **in this dashboard's database**, not inside \`.claude\` — the transcript is an untouched record of what actually happened, and your label is yours.

### Star the ones you keep coming back to

Hit the **☆** on any session and it appears under the **Favourites** tab — the same list, narrowed to what you starred, with its own count in the tab rail. Search works there too. It's for the handful you return to constantly, where even typing a name is more than you want to do.

A star and a name are independent: star a session you never named, or name one you never star.

### Pick a session back up

**Resume** on any row copies the command that reopens it in a terminal:

\`\`\`
claude --resume <session-id>
\`\`\`

Paste it and you are back in that conversation. The uuid is the one thing nobody can retype from memory, which is the real reason to find a session here at all.

### Search by name, path or id

The **search box** on the Sessions tab matches three things:

| Type this | Finds |
|---|---|
| part of a name | the sessions you named |
| a folder path (e.g. \`book reveled\`) | every session that ran in that folder — spaces and all |
| part of a uuid | that one session |

Folder groups with no match drop out, so what's left is only what you asked for.`,
  },
  {
    id: "backups",
    title: "Never lose data",
    body: `Your whole workspace — the database **and** every uploaded file — lives in **one folder** (local mode). So:

- **Move it to an SSD** if your Mac is low on space — **Settings → Storage & data → Move it somewhere else**.
- **Back it up** — one click makes a complete, lossless snapshot you can carry to any drive.
- **Restore** from a snapshot here, or **from an external drive / another computer**.
- **Reset** the app (Danger zone) to start fresh — it backs up first.

Because the state lives here, not in the chat, you can \`/clear\` or close Claude freely and pick up later with \`phd_project_context\`.`,
  },
];

/** One combined markdown document (for Claude to read the whole guide at once). */
export const guideMarkdown = (): string =>
  GUIDE.map((s) => `# ${s.title}\n\n${s.body}`).join("\n\n---\n\n");
