# the-phd-engineer

Two things in one package:

1. **A Claude skill** (`SKILL.md`) — a perfectionist senior engineer's working protocol plus a
   page-cited reference shelf (*Clean Code*, *The Pragmatic Programmer*, and bundled stack skills).
2. **`phd`, the device agent** for [the-phd-engineer-project-dashboard] — the piece that runs on
   *your* machine. The dashboard is hosted and never reads your disk; `phd` computes what it needs
   to know (code index, git state, Rust crates, Frappe apps, Claude Code sessions) and pushes it,
   and it wires Claude Code up so the project's SOP is always in context.

Plain Node (ESM), **zero dependencies**, Node ≥ 18.

## Install → sign in → wire up → link

Open **Connect** in your dashboard and run its commands in Terminal, one after the other. The first
one installs `phd` from your own dashboard, and the same command updates it later.

This package is **private — it is not published to npm** (an `npm install -g <name>` or `npx <name>`
would fetch nothing, or somebody else's package of that name). Without that page, install it from a
clone of your own copy of the repository, one command after the other:

| command | does |
|---|---|
| `git clone ADDRESS-OF-YOUR-COPY the-phd-engineer` | downloads the repository into a folder of that name |
| `npm install -g ./the-phd-engineer/the-phd-engineer` | installs `phd` from the folder that holds this `package.json` |
| `phd login --url https://YOUR-DASHBOARD` | prints a code and a link. You approve it in any browser |
| `phd setup` | puts the skill, the hooks and the MCP server into Claude Code, once for each computer |
| `phd link` | in the folder of a project: links it to its project on the dashboard. It writes `.phd.json`: commit that file |

`phd` not on PATH? Run the file directly: `node <path>/bin/cli.mjs …` (for example
`node ./the-phd-engineer/the-phd-engineer/bin/cli.mjs doctor`).

Then just work in Claude Code. Useful by hand:

| command | does |
|---|---|
| `phd status` | who am I, which project is this folder, when things last synced |
| `phd doctor` | checks URL, token, hooks, skill version, MCP, Node — prints the exact fix for each problem |
| `phd index [--app <frappe app>]` | walk the project → index (+ Rust / Frappe facets). On a bench: the project app chosen in the dashboard, else your only own app, else all your own apps. With `--app` that app, and a name the bench does not have is refused with the names of its apps. For each Frappe app of your own also what it offers: its functions and DocTypes. What a large project has too much of is left out, and a yellow line says how much |
| `phd git [--fetch]` | git state of the repo (per app on a bench, up to 40 apps: with more it names those that were not sent). **Never fetches unless `--fetch`.** |
| `phd git account` · `<login name> [--name "…"] [--email "…"]` · `--all` | which GitHub or GitLab account Git uses in this folder and which one the project uses; with a login name, use that one in this folder and nowhere else; every service or app at once — see below |
| `phd sync [--all] [--session <id>] [--no-files]` | upload Claude Code transcripts incrementally: those of this folder, or of every linked folder with `--all`. A service in a master folder has its own. `--session` sends one, from any folder, to the project of the folder it ran in, and refuses it when that folder is not linked to this dashboard. Use `phd sync --no-files` in a linked folder to catch up older sessions without the separate memory and skills report. |
| `phd pull [<session id>] [--list [--all]] [--force]` (alias `phd resume`) | bring a session synced from **another machine** here, so `claude --resume <id>` works — see below |
| `phd sessions [<words>] [--starred] [--here] [--all] [--cloud]` · `open` · `name` · `star` · `unstar` · `send` | every Claude Code conversation on this computer, with its folder and id. Open one, give it a name or a star, send it to the dashboard — see below |
| `phd skills [list]` · `install <name>… \| --all` · `update [<name>…] [--check]` · `remove <name>…` · `status` | skills kept in the dashboard's storage, on this machine — see below |
| `phd link --project <ref>` / `--create "<name>"` / `--unlink` | choose, create or drop the link. It is for the whole repository: a folder inside one never moves a link that is there |
| `phd link --all [--check] [--yes]` | a folder with several services, or a Frappe bench, in one go. It shows the plan and asks first — see below |
| `phd unlink ["<folder>" …] [--all] [--check]` | take out what was linked by mistake. In the folder of a product it shows the linked folders, and you choose. It asks what happens with the project, shows the plan and waits for `y`. Your files stay as they are — see below |
| `phd setup --update` | bring the skill copy in `~/.claude` and the hooks to this version, where `setup` put them before; adds nothing, starts nothing. Then it looks at each folder that is linked here and sends what the dashboard does not have, with one line for each. The install command on Connect ends with it |
| `phd setup --remove` | take out exactly what `setup` added |
| `phd logout` | forget and revoke this machine's token. A token that was made under Access → Tokens is only forgotten: revoke it there |

A token is **never** a command-line argument. Besides the browser flow: `PHD_TOKEN=… phd login`,
or `phd login --token-stdin < file`. `PHD_URL` / `PHD_TOKEN` in the environment override the config
(for CI and containers). A `PHD_URL` naming another dashboard than the one in `config.json` does
not inherit its token: set `PHD_TOKEN` with it, or run `phd login --url …`.

## Several services in one folder — `phd link --all`

A product often is one folder with a backend, a website and a mobile app in it, each with its own Git repository and
sometimes its own GitHub account. In the folder that holds them, `phd link --all` shows the plan, asks, and does it.
`phd link --all --check` only shows the plan and changes nothing.

- Each folder with a Git repository of its own gets a project. A project that exists already for its Git address is
  taken, whatever it is called. All of them are connected, so Claude knows that they belong together.
- The folder around them gets a project too, and a Git repository that leaves the services out. Start Claude Code there to
  work on several services at once.
- **On a Frappe bench** there is one project for the whole bench. Its repository keeps only the files of PhD Engineer,
  because the folder `sites` holds the passwords of the databases. A bench that you linked before gets the lines for that too.
- **A bench beside a phone app or a website** is a service like the others, and gets the same. With one app of your own,
  that one becomes the project app. With several, you are asked for one. Claude in the phone app then hears which app it calls.
- In the plan you can type the number of a folder to give it another name, to choose a project, or to leave it out. A name
  has at most 200 characters. What `phd` makes of longer folder names is cut, and the plan says so.
- Nothing is changed before you answer. The same command later links what is new, tells the dashboard when a service got
  its address on GitHub, or goes on after a run that was cut off. `--yes` does it without the question, for scripts.

Nothing is committed for you. A folder without a repository of its own is left out and named, and so is one that lies more
than three folders below this one.

### Take out what was linked by mistake — `phd unlink`

`phd unlink` asks which folders, asks what happens with their projects, shows the plan, and does it. `phd unlink --check` only
shows what is linked and what would happen, and changes nothing.

- In the folder of a product you choose from the list. In any other linked folder it is about that one. You can also name
  them: `phd unlink "old website" playground`.
- The project is deleted too and moves to the Bin (`--bin`), or it stays and is not connected with the others any more (`--keep`),
  or nothing changes in the dashboard and only this computer lets go of the folder (`--here`).
- **A project with work in it never goes to the Bin from here,** nor one that another computer has linked. `phd` says why.
  To delete it, open **Projects** in the dashboard.
- Your files stay as they are. Only what `phd` wrote goes: `.phd.json`, `.phd/SOP.md`, its lines in `CLAUDE.md` and empty
  folders of `phd documentation`. The Git repository and `.gitignore` stay too.
- It stays taken out: `phd link --all` leaves the folder out and says when you took it out. Type its number there to link it
  again.
- For scripts, `--yes` does it without a question, together with one of the three answers.

## What stays up to date by itself

You link a folder once. After that `phd` compares what the dashboard has with what is there, at the start of a session, after
an answer of Claude (once a minute at most) and at the end of `phd setup --update`:

- **A Frappe bench:** its apps, versions, branches, addresses and sites, as soon as one of them changes.
- **The code index:** after an update of `phd`. On a bench also when an app of your own came or went, and when somebody chose
  another project app in the dashboard. In the folder of a product around the bench that is heard with the next change in the
  bench, at the latest on the next day. After other changes of the code, run `phd index`.

When nothing changed, nothing is sent. A bench on a disk that is not plugged in is not reported as empty. Of two folders of
one project, the one that sent last goes on: run `phd index` in the other to change that. It is the same with two computers: an
update of `phd` never puts an older copy in the place of what the other computer sent later.

Passwords in the repository of a bench, a repository that would take them, and a `.phd.json` that is left over in an app are only
named: in `phd status`, in `phd doctor`, after `phd setup --update` and once a day at the start of a session. `phd link --all` says what
to do.

## Continue a session on another machine — `phd pull`

You worked on machine A; now you sit at machine B, in the same project's folder (signed in, linked):

| command | does |
|---|---|
| `phd pull --list` | shows the project's synced sessions: name, owner, device, when, size, id. With `--all` every one |
| `phd pull` | brings your most recently active one and says which. `phd pull SESSION-ID` brings that one |
| `claude --resume SESSION-ID` | goes on with it. `phd pull` prints the exact line: run it in this folder |

With no id, `phd pull` takes only a session that is **yours** (the signed-in person's), never
simply the newest one: anyone who may write to the project could otherwise put theirs first. When
none of the 30 most recently active sessions is yours (a busy team project), it looks through up to
500, the most the dashboard sends at once; `--list` then shows the 30 newest plus every one of yours,
and a line counts the others it left out (other people's, and those with no owner recorded). You
can still pull another person's session by its id to read it, and `phd pull` says so — it cannot be
continued from here, because the dashboard keeps a session for its owner and refuses what another
person's machine adds to it.

The transcript is written where Claude Code looks for it —
`~/.claude/projects/<this folder, encoded>/<id>.jsonl` (0600) — and the sync offset is set to its
size, so the next upload from this machine sends only what is new.

**Local work is never lost.** If this machine already has that session's file:

| the local file is… | `phd pull` does |
|---|---|
| identical | nothing — "already up to date" |
| a byte prefix of the dashboard's copy | replaces it with the longer copy |
| longer, and starts with the dashboard's copy | nothing — this machine is ahead; run `phd sync` |
| anything else (the two diverged) | refuses. `--force` takes the dashboard's copy and first keeps yours as `<id>.jsonl.bak-<timestamp>` |

**The transcript is machine A's, byte for byte.** Every path recorded in it — the working
directory, files read, commands run — is a path on *that* machine; nothing is rewritten (the
bytes must stay identical to the dashboard's copy for incremental upload to keep working). Expect
Claude to refer to folders that do not exist here until it has looked around. Sub-agent
transcripts and anything else Claude Code keeps beside the `.jsonl` are not synced, so they do
not come along.

## All conversations of this computer — `phd sessions`

`phd sessions` lists the Claude Code conversations in `~/.claude/projects`, from every folder, and opens one in the folder in which it began. It works without a sign-in and
without a connection. Claude Code keeps these files for the computer and not for an account, so a conversation goes on under another Claude sign-in too.

| command | does |
|---|---|
| `phd sessions` | name, folder, age, size and whole id of each, those with a star first, then the newest 20. In a terminal a number opens one and a word searches |
| `phd sessions contact button` | only those with these words in the name, the folder or the id |
| `--starred` · `--here` · `--all` | only those with a star · only those of this folder · also the older ones, and those of `claude -p` |
| `phd sessions open` | continues the latest. With a name, a part of it or the beginning of an id, that one |
| `phd sessions open NAME --fork` | goes on in a copy. The conversation stays as it is |
| `phd sessions open NAME --here` | opens it in this folder, when its own is gone. From then on it belongs to this folder and its project |
| `phd sessions open NAME -- -p "QUESTION"` | asks one question without opening a window. What stands behind `--` goes to `claude` as it is |
| `phd sessions name NAME "NEW NAME"` · `star NAME` · `unstar NAME` | a name of up to 120 characters, and a star |
| `phd sessions send NAME` | sends one to the dashboard now, to the project of its folder |
| `phd sessions --cloud` | yours in the dashboard, from all your computers |

- **From another computer.** `phd sessions open NAME` also finds a conversation of yours that is only in the dashboard. It brings it into the folder that is linked to
  the same project here, then opens it. When a conversation went on elsewhere, the newer part comes first. It never overwrites lines that only this computer has.
- **Names and stars** are kept in `~/.config/phd/sessions.json` and in the dashboard. Each side takes the newer one. `phd` writes nothing into a conversation: Claude Code
  gets the name through its own `--name` when you open it. A later `/rename` in Claude Code counts as the newer name.
- **One that is open in another window** is not opened a second time, because the two do not see each other's work. `--fork` makes a copy.
- **A folder without a project** keeps its conversations to itself. `send` refuses it and says what to do.
- **Claude Code deletes a conversation that nobody used for 30 days** (`cleanupPeriodDays` in its settings). One that is saved in the dashboard can be brought back with `open`.
- With `claude -p` under another sign-in Claude Code can ask for `--allow-account-switch`. Put it behind `--`.

## Skills from the dashboard's library — `phd skills`

The dashboard keeps skills of any size in its storage (a Cloud Storage bucket in the cloud, a
folder on a local run). Claude can read one on demand through the dashboard's tools; `phd skills`
puts a copy where Claude Code loads skills by itself.

```
phd skills                      # the library, and what is installed here (and what is behind)
phd skills install <name>       # → ~/.claude/skills/<name>/        (--all: every published skill)
phd skills install <name> --project   # → <this repo>/.claude/skills/<name>/  (commit it for the team)
phd skills update               # every installed skill → its published version
phd skills update --check       # say what is behind, change nothing (exit 1 when something is)
phd skills status | head -8     # preview the first eight lines on macOS or Linux
phd skills status               # behind? changed by you? missing files? what the last automatic update did
phd skills remove <name>
phd skills sync                 # download the skills marked for auto-sync now
phd skills sync <name>          # one skill, the same here and in the library (--check: only say what would happen)
phd skills auto off             # this machine updates nothing by itself (on again: phd skills auto on)
phd skills push ./my-skill      # send a skill folder to the library, any size (--check: only show what would go)
phd skills fetch <name>         # a lite install: which large files are still in the cloud
phd skills fetch <name> data/table.bin   # bring one of them here — it then stays across updates
phd skills which                # what this folder is built on, and the guides to read first (--json for a program)
```

- **`phd skills which` needs no dashboard.** It reads the folder you are in (the whole repository
  when you stand in a sub-folder, two levels down) against the stack table shipped with the
  package, and sends nothing anywhere. It prints the stack the folder is built on, every guide
  to read with its full path on this machine, the guides that are named for the stack and not
  written yet, the stacks that have no guide of their own with the nearest ones, and a caution
  when a declared version is below a floor in the table. Paths come from the copy `phd setup`
  installed when there is one, because that is the copy Claude Code reads. Every string the
  project chose (a folder name, a dependency, a version) is stripped of terminal control and
  hidden characters before it is printed; in `--json` they are written as JSON escapes, so a
  program still gets the exact text.

- **Choose which skills sync.** In Skills, check the published skills you trust or filter the list
  and choose **Select all shown**, then **Enable auto-sync**. A linked Claude Code
  session checks when it starts. With background sync on, this computer also checks about every five minutes.
  New downloads go to `~/.claude/skills`. Local uploads and project copies stay manual.
  Run `phd skills sync` for an immediate check or `phd skills status` to see skipped skills.
- **Stop updates.** Choose **Disable auto-sync** to keep existing copies without updating them.
  `phd skills auto off` pauses automatic checks on this computer. `phd skills auto on` resumes them.
  `phd skills remove <name>` keeps the skill off this device until you install it again manually.

- **Only what changed is downloaded.** An update asks for the file list once (the dashboard answers
  `304` when nothing was published since) and fetches only files whose SHA-256 differs.
- **Your work is never replaced.** Beside the files, `phd` writes `.phd-skill.json` — the list of
  what it wrote, with each file's SHA-256. For a marked skill, an existing personal folder can join sync only when all
  published files already match. Extra local files stay private. A listed file whose bytes changed is your edit: that skill is skipped, the paths are
  named and the exit code is 1; `--force` takes the library's files instead. A file you added
  yourself inside the folder stays, also on `remove`.
- **All or nothing.** A version is downloaded and verified into a staging folder first; the skill
  folder changes only when every file arrived with the right size and SHA-256. A new skill is
  built whole in that staging folder and appears under its name with one rename. An update that
  is cut short half way (a closed laptop) finishes at the next update: files that already hold the
  new version's bytes are recognised and are not mistaken for your edits.
- **Published only.** A version that is waiting for review on the dashboard is never installed.
  A skill with no published version at all is answered as "no such skill" (a reader must not learn
  it exists), so `install` says it "is not a published skill in the library" and that it installs
  once the owner publishes it. "Not in the library any more" is kept for a skill installed here
  that the library no longer has.
- **`--lite`** leaves files over 256 KB in the cloud (Claude reads those through the dashboard's
  `phd_read_skill_file` tool); `--full` fetches everything. Without either, a skill up to 50 MB is
  installed in full, and an update keeps the choice the install made.
  `phd skills fetch <name> <path>` brings one of those files here (with no path it lists them).
  A fetched file is yours to rely on: an update keeps it on this machine and current, and it goes
  only when a new version no longer has it. Files are added only to a copy that is the published
  version — when the library has moved on, the command says "update first".
- **The dashboard is not trusted with your disk.** Every path it sends is checked by this
  package's own rules (no `..`, no absolute path, no Windows device name, no hidden character, no
  `.git` / `.env`), the file list's digest is recomputed here, and nothing is written or deleted
  through a symbolic link — not at a project's `.claude/skills`, not at the skill folder, not
  inside it.
- After each change the dashboard is told what this machine holds (`POST /api/skills/sync`), so
  its Skills page can say which devices are behind.

**One skill, both ways: `phd skills sync <name>`.** New in 0.3.5: update `phd` first on this computer
(open **Connect** in the dashboard). It looks at `~/.claude/skills/<name>` and at the library, and
does what is needed:

- **The library is newer:** the published version is downloaded. A file that is missing here is put back.
- **Your folder is newer, or only here:** it is sent as a new version, which waits until the owner
  publishes it on the Skills page. `--note "…"` says what changed.
- **Both changed, or `phd` cannot tell which is newer:** nothing is touched. It names the files of
  each side and the command for each way on.
- **Files you added** to an installed skill are sent only with `--add` (in a terminal it asks). A yes
  covers the files that were named: one that you add later is named first. The same holds for your file at
  the place of a large one that a `--lite` install left in the cloud.
- **Files that look like a key or password** (`id_rsa`, `credentials.json`, `.npmrc`, `*.pem`, …) stop the
  first upload too. `phd` names them and sends nothing. Move them out of the folder, or add `--add`.
- **Files you deleted** leave the skill only with `--delete`. While that version waits for the owner, they
  stay away here too. If the owner turns it down, the next `phd skills update` puts them back.
- **A change you take back** after you sent it: the version with it still waits, and the answer names it.
  The owner can turn it down on the Skills page.
- **A file renamed in capital letters only** is renamed here. It is one file, on every computer.
- **The skill was deleted in the library:** your copy stays. The owner restores it within 30 days on the
  Skills page, under **Deleted**. Then run the command again.
- `--check` says what would happen and changes nothing. The exit code is 1 when something is left to do.

Without a name, `phd skills sync` only downloads the marked skills. It never sends anything.

**Claude saves a skill: `phd_save_skill`.** The fourth local tool of `phd mcp`. Ask Claude to write or
change a skill: it writes the files in `~/.claude/skills/<name>` and sends them to the library, where the
version waits for the owner. Old files are copied to `skill-backups/` in the phd config folder first. It
writes text only, and refuses hooks, plugin files, `.mcp.json`,
`allowed-tools` and commands that run when a skill loads: you add those by hand.

- **A file of your own** in that folder is not sent; the answer names it. A folder that you wrote and never
  sent is yours to send: the answer names its files and the command that sends it whole, once.
- **Signed out or offline**, it writes the files here and says that they were not sent. The command in the
  answer sends what the answer names.
- **A refusal** says what was already brought to this computer, and what to do.

**Sending a skill up: `phd skills push <folder>`.** The folder that holds `SKILL.md` becomes a new
version in the library. This is the way in for a large skill: the dashboard's `.zip` upload stops
at 32 MB, a push takes 512 MB a file.

- **Only what the library lacks is sent.** It knows files by their SHA-256, so the second push of
  a 2 GB skill with one changed file sends that one file; a push of exactly the newest version
  sends nothing. A large file goes in parts of 8 MB, or straight to the storage bucket when the
  dashboard hands out a signed address for it.
- **The folder is the new version.** A published file that is not in it leaves the skill, and is named.
  Large files that a `--lite` install left in the cloud stay in the skill. If the folder's
  `.phd-skill.json` is gone, the push names them and stops: `--keep` keeps them, `--delete` takes them out.
- **A file that looks like a key or password** stops the push when it is new or changed, and is named. `--add` sends it.
- **What is not the skill stays home**, and is named: `.git`, `node_modules`, `__pycache__`,
  `.venv`, `.env` and `.env.*`, system files (`.DS_Store`, `Thumbs.db`). A
  symbolic link is never followed — it could point anywhere on this disk. `phd`'s own `.phd-skill.json`
  stays home too, without a word.
- **A folder the library would refuse is refused here first**, before one byte leaves: no
  `SKILL.md` at the top, a file name it does not take (the path is named), two names that differ
  only in capital letters (one file on macOS and Windows), and a `SKILL.md` the library would
  refuse: no `name:` or `description:`, a `name:` that is not the skill's, a description over 1,024
  characters or with a tag like `<this>`, a `SKILL.md` over 128 KB. Every reason is printed, in the
  dashboard's own words. (The dashboard reads `SKILL.md` only after every file has arrived, so
  without this a long description cost the whole upload.) When the dashboard itself refuses, its
  reasons are printed the same way.
- **The name** is `--name`, else the `name:` in `SKILL.md`, else the folder's name. `--note "…"`
  is the one line the version list shows. `--check` prints what would go and sends nothing.
- **It is an update request.** A version sent with a token is not live: the workspace's owner
  opens **Skills** on the dashboard, sees how it stands against the standard checks, and publishes
  or rejects it. The command says so.
- **Your token goes to the dashboard only.** A signed storage address gets the file's bytes and
  the headers the dashboard named for it, never the bearer; an address that is not `https` (or
  `http` when the dashboard itself is a local `http` one) is not used at all.

Files are written without the executable bit — run a skill's script through
its interpreter (`python scripts/x.py`, `bash scripts/x.sh`).

## The Git account of a folder

Somebody with two GitHub accounts chooses one for each folder:

| command | does |
|---|---|
| `phd git account` | says which one Git uses here, and which one the project uses |
| `phd git account demo-work --name "Sam Office" --email sam.office@example.com` | uses that one in this folder |
| `phd git account --all` | says it for each service of a master folder, or for each app of a bench |

- **Only this folder is changed**, never the general settings of Git. The login name goes into the address of the
  repository when one stands there already, else into `credential.https://<host>.username` of the repository. The name
  and the e-mail address on the commits are `user.name` and `user.email` there. What is not named stays. In a terminal
  the command asks for a name and an address that this folder does not have yet. In a folder inside the repository it
  names the repository that it changed.
- **The address can have any name.** `bench get-app` calls it `upstream`. With several addresses the command says which one
  it took: the one Git pushes to, else `origin`, `upstream` or the first.
- **A folder without an address** gets the name and the e-mail address, and the steps to GitHub: make an empty repository,
  add its address with this account in it, and push the branch that is checked out. `phd` makes no repository itself.
- **`--all` finds the same folders as `phd link --all`**, changes nothing, and says why a folder is left out. Of a bench in the
  folder it shows the apps of your own, because each has an account of its own.
- **`phd` never sees a key.** The first push with a new account is yours: Git asks for a password in your terminal, and
  that is a personal access token of the account. Sign in to GitHub as that account before you make it: GitHub goes by the
  token and not by the name in front of it. A Mac keeps it in Keychain. Git on Linux often keeps nothing and asks at every
  push, and so it is where the GitHub program `gh` answers Git, for each account but its active one. The command looks, and
  then shows the line with which Git keeps it. An address that holds a key is not shown and not changed. The command says so
  and gives the line that puts an address without it in its place.
- **An address with `git@`** uses an SSH key, and the key decides the account. The command says so, and sets only the name
  and the e-mail address.
- **The word before a push.** An owner chooses the account of a project in the dashboard. When Claude is about to push to that
  repository as somebody else, Claude Code asks you first, with both names. It says nothing when one of them is not known,
  and it does not stop a push that you type. `phd status` and `phd doctor` name the difference as well.

## What each hook does

`phd setup` adds seven hooks to `~/.claude/settings.json` (marked `--phd-managed`). Each runs
`phd hook <Event>` with Claude Code's JSON on stdin.

| event | what it does | prints |
|---|---|---|
| **SessionStart** (startup, resume, clear **and after every compaction**) | `GET /api/agent/briefing` → the standing brief (SOP in full, feedback, open cards, memory). Rewrites `.phd/SOP.md` when the SOP changed; makes sure `CLAUDE.md` imports it. Says in one sentence that the steps of the brief count when that file holds others, as in an older branch. On a Frappe bench, names the `.claude` memory that is missing on this machine for the app and for the bench (it creates nothing). Names the Git account in one line when a push from this folder would go out as another one than the project's. Beside that request: `POST /api/skills/sync` — what library skills this machine holds; when one is behind, a detached process updates it (see `phd skills`). That process also looks for changed documentation pages, once, asks once a day which Git accounts were chosen for the project and the services below its folder, sends a bench or a code index that the dashboard does not have as it is (see above), and up to 20 sessions that ended without a connection. Once a day it says in one line when passwords of a bench are open. When the dashboard does not answer: the copy on this computer (open cards, feedback, memory, last log entries), with its age first. | `{"hookSpecificOutput":{"hookEventName":"SessionStart","additionalContext":"…"}}`, and `systemMessage` with one line for the person when the copy is used, when a bench has something to decide, or when this conversation is not uploaded (next row) |
| **UserPromptSubmit** | `POST /api/agent/prompt` — the dashboard logs what you asked: your own words before a long pasted text, and of the whole prompt copied from **Prompt** the request in it. A notice that Claude Code itself sends as a prompt is not logged. The reply is the SOP digest (≤ 900 chars) + anything new you wrote on a card. When Claude was started in a folder without a project here, so that this conversation is not uploaded, you read it once a day, with the command that gives the folder one. | same shape, `hookEventName: "UserPromptSubmit"`, and `systemMessage` with that line |
| **PreToolUse** (before a `git push` of Claude, `if: "Bash(git *push*)"`) | compares the account Git would use with the one of the project, from what this machine knows: no request. Silent when they are the same, when one is not known, and when it cannot tell which folder the command pushes from | `{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"ask","permissionDecisionReason":"…"}}`, or nothing |
| **PostToolUse** (after every tool call, no matcher) | detached, **at most once every 20 s per session**: upload the transcript so far — whole lines only, so a session is on the dashboard *while* a long turn runs, not only when it ends. No end mark, no git snapshot. If another upload of the session is running it leaves at once. | nothing |
| **PreCompact** | uploads the transcript before it is compacted | nothing (stdout would become compaction instructions) |
| **Stop** | detached: upload the transcript; git snapshot (at most once a minute per project), and with it a bench that changed, and what a Frappe app offers when a file of it changed or there is a new commit; documentation sync, both ways; `.claude` files report (at most every 10 min) | nothing |
| **SessionEnd** | detached: final upload with `event: "end"`; git snapshot and a bench that changed, changed documentation pages and the `.claude` files report, as after Stop | nothing |

**In a second working copy (`git worktree`)** only the conversation goes up. The folder in Devices, the pages, the state of Git and
what a Frappe app offers come from the repository's own folder, with the first answer there after the merge. The code index is that of the own folder too, and
holds no worktree that lies in it. `phd` writes no file there: `.phd/SOP.md` comes with the branch. `phd link` typed in the worktree changes that.

**On a branch that is older than `.phd.json`** the hooks work as on every other branch: the `.phd.json` of another branch counts,
when this machine knows that the folder had a link. `phd` writes no file there, because `git switch` would stop at it.
`phd status` says which branch the link comes from.

**A hook never blocks or breaks Claude Code:** ~4 s budget, every request has a timeout, every
failure is swallowed (exit 0, silent unless `PHD_DEBUG=1`), slow work runs in a detached process,
and a folder that is not linked is a no-op.

**Nothing asks the dashboard while you do not work.** One process can: background sync, which looks for
changed pages and rules every minute, and for marked skills every five. It is off until somebody types
`phd context start`, and `phd context stop` ends it. `phd status`, `phd doctor` and Devices in the
dashboard say which it is. Before 0.3.6 it came on by itself with `phd login`, `phd link` and each session.
The first `phd setup --update`, or the first session with the updated plugin, switches that off and says so
once. A computer where somebody typed the command keeps it. The reasons are in `lib/receiver.mjs`.

**What the hook after every tool call costs.** It runs far more often than the others, so it is
answered before the hook code is loaded: the CLI reads one file's time (`<config dir>/live/s-<session id>`,
written when an upload was last started — `lib/liveTick.mjs`) and leaves when that was under 20 s
ago. Measured on the machine this was written on (the real command, median of 21 runs, a 2 KB
tool result on stdin): about 34 ms inside the 20 s, against about 55 ms for a hook that loads
everything and then finds nothing to do; a bare `node` start was about 24 ms of both.
The slot is taken before the sign-in and the link are looked at, so a machine that is not signed
in, or a folder that is not linked, pays for that look once per 20 s as well. Two tool calls that
finish at the same instant can both start an upload; the second finds the session's lock held, or
the server refuses its offset — nothing is stored twice. Stop, PreCompact and SessionEnd do not go
through this throttle: they always upload.

**What the hook before a push costs.** Claude waits for it, so `if` keeps it away from other commands. Claude Code
starts it for a command that holds `git` and `push`, and for one with `$(…)`, because it cannot tell what that one does. Measured as
above: about 34 ms when there is no push in the text, 57 to 72 ms for a real push, against 31 ms for a bare `node` start.

**A computer set up with an earlier release** has fewer hooks: 0.3.6 knows no PreToolUse, and the first releases no
PostToolUse. `phd doctor` says `hooks missing …`, and `phd setup --update`, the end of the command on Connect, adds them.
Nothing else changes.

Claude Code's hooks reference also describes an `async` flag that runs a command hook in the
background. The entries here do not carry it: which Claude Code versions know the key, and what an
older one does with a key it does not know, was not established, and each entry has to be read by
every version that knows its event. The hook is a plain command that returns at once instead.
The one exception is `if` before a push. Claude Code knows it since 2.1.85 (March 2026). An older one was not tried: if it
passes over the key, the hook starts for every Bash command and leaves after one look at the text.

Hook input/output was checked against Claude Code 2.1 **on paper** (the hooks reference at
code.claude.com/docs/en/hooks and the strings in the installed binary): stdin carries `session_id`,
`transcript_path`, `cwd`, `hook_event_name` plus `source` (SessionStart) / `prompt`
(UserPromptSubmit); `additionalContext` is capped at 10,000 characters by Claude Code.
PostToolUse was read in the same reference on 2026-12-16 (it adds `tool_name`, `tool_input` and
`tool_use_id`; exit 0 with nothing printed changes nothing) and is tested here with that JSON on
stdin — it has not been run under a live Claude Code from this repository's tests.

**As a plugin instead:** this folder is also a Claude Code plugin (`.claude-plugin/plugin.json`,
`hooks/hooks.json`, `.mcp.json`). Use the plugin *or* `phd setup`; if both are present the
plugin's hooks stand down.

## What leaves this machine — and what never does

Sent to **your** dashboard (the URL you signed in to), over HTTPS, with your device's name:

- **Code index** — folder tree (names, sizes, file counts), detected tech, library names + versions,
  feature folders, a folder-level import graph, `.md` file paths. **No file contents.** A large project
  reaches limits, and `phd index` says in one line what is not in it. A
  dependency given as a URL (`git+https://…`, a tarball) is sent as `git` / `url` / `path`, never
  the URL itself, so a token inside it stays here.
- **Rust / Frappe facets** — crate names, versions, features, binaries, dependency names; bench app
  names, versions, branches, site names.
- **What your own Frappe apps offer** — each function with `@frappe.whitelist()`: its address, arguments,
  types and defaults, the first line of its description or of the comment above it, file and line; each
  DocType: its fields, their types and choices. With it the short hashes of the last 50 commits, and one of
  the path of the app's folder, which tells two copies on one computer apart. A default that is a text is
  sent as `"…"`, because a key can stand there. No code, and nothing of Frappe's own apps or of a site.
- **Git state** — branch, upstream, ahead/behind, changed file *paths*, the last 40 commit
  subjects/authors/dates (control and invisible characters removed; a date that is not an ISO date
  is sent empty), the remote URL **with credentials stripped**, and the login name of the account that Git
  uses there. When a key stands where the name belongs, nothing is sent of it.
- **Claude Code transcripts** of sessions run inside a *linked* folder — whole. A transcript holds
  whatever Claude read: file contents, command output. Unlinked folders are never uploaded, also not
  when you or Claude ask for one session by its id. The folder in which Claude was started decides, wherever
  the shell stands later. Claude Code then says once a day that the conversation is not saved.
- **`.claude` files** — the content of `CLAUDE.md` (user + linked projects) and Claude's
  auto-memory for linked projects; for skills only the name and description. Your own
  `~/.claude/CLAUDE.md` and memory files may be links into your home folder (a dotfiles folder);
  one that really lives outside your home folder is left out, and so is a project's file that is a
  link out of the project. At most 400 files of one computer, 200,000 characters of each and 6 MB of
  text in all: `phd sync` names what is cut or left out. Memory goes first, then the skills of the
  projects, then your own skills.
- **Your prompts** in linked projects (so the log shows what was asked), and the absolute path of
  each linked checkout.

Never sent: source files (outside transcripts), `.env` / credentials / SSH keys, tokens embedded in
git remotes, Claude Code settings, anything from a folder without a `.phd.json` for this dashboard
(on a branch that is older than that file, the one of another branch counts).
`phd` never runs `git fetch` on its own, never runs a program a repository's own `.git/config`
names (fsmonitor, hooks, filters, a signature program, an upload-pack, an ssh command, a credential
helper or a gc hook — a fetch is refused rather than run with those, and so is one through the
repository's own HTTP proxy or TLS setting, or with its own HTTP cookie file, which a fetch could
write over another file; when that config cannot be read to check it, `git status` is skipped and
the fetch refused), never starts git's automatic gc or maintenance (a fetch normally would),
never changes your working tree beyond `.phd.json`,
`.phd/SOP.md` and one marked block in `CLAUDE.md`, changes a setting of Git only when you run
`phd git account <login name>` (in that repository, never the general ones), and never prints or logs the token
(`~/.config/phd/config.json`, mode 0600). A `.phd.json` that names a *different* dashboard is
ignored — a cloned repo cannot redirect your token.

**A cloned repository cannot choose your dashboard.** The URL and the token come only from
`phd login`, `PHD_URL` / `PHD_TOKEN`, or the old settings in your home folder — never from a file
in the working tree. An old per-project `tpe-api-key.json` is no longer read at all (`phd doctor`
says so when it finds one): sign in with `phd login`. When a folder's `.phd.json` names a
dashboard and this machine has none yet, `phd login` shows it and asks you to type `yes`; without
a terminal it stops and asks for `--url`.

**Links are read only to files of the repository, and never written through.** If `CLAUDE.md`,
`.claude/CLAUDE.md`, `.phd`, `.phd.json`, a skill folder or a manifest the index reads by name is a
symbolic link — or sits inside a folder that is one (`.claude -> config/claude`) — `phd` reads it
only when the real file is a regular file inside the project, of the same kind (a `.md` for
`CLAUDE.md`, a `.txt` for `requirements.txt`), not inside `.git`, and **tracked by the checkout's own
git repository** — so `CLAUDE.md -> AGENTS.md` is read and uploaded, while a committed
`CLAUDE.md -> .env` (your git-ignored secrets), `.claude/CLAUDE.md -> ../.git/config`, a link into a
git-ignored folder (even one that is a git repository of its own) or a link leading out of the
project is neither read nor uploaded.
Either way `phd` never writes through a link — nor through a linked folder: with `.phd -> docs`
it does not write `.phd/SOP.md`, and with `.claude -> notes` it puts the SOP import in a plain
top-level `CLAUDE.md` instead. So the SOP import is not added to a linked `CLAUDE.md` for you:
`phd link` and `phd doctor` say so, and you add the line `@.phd/SOP.md` yourself
(`phd doctor` stops asking once it is there). A `CLAUDE.md` that is a folder or a pipe is reported as
such, not as a link. `phd setup` follows a `~/.claude/settings.json` that is a link to a file inside
your home folder (from a dotfiles folder, say): it reads and writes that file and keeps the link. A
link out of your home folder, or to something that is not a file, is refused with the reason; the
MCP step still runs, and the command ends with an error.

**`phd login` opens only the dashboard's own sign-in page.** The link is built on this machine —
`<the dashboard you chose>/activate?code=<code>`, the code being letters, digits and dashes only —
and the address the server sends (`verification_uri`) is neither printed nor opened. Text the
server sends (error sentences, names) is printed with terminal control and bidi characters removed.
On Windows the page is opened with `rundll32 url.dll,FileProtocolHandler`, never through `cmd.exe`.

## Troubleshooting

`phd doctor` first — it names the fix. Otherwise:

| symptom | cause → fix |
|---|---|
| hooks do nothing | folder not linked (`phd link`), not signed in (`phd login`), or `.phd.json` names another dashboard. `PHD_DEBUG=1 phd hook SessionStart < /dev/null` shows why; the detached worker logs to `~/.config/phd/hook.log` when `PHD_DEBUG=1`. |
| `unauthorized` | token revoked or expired → `phd login` |
| `Device is offline. Resume it in Devices.` | somebody chose **Mark offline** for this computer → open **Devices** in the dashboard and choose **Resume device**. Signing in again does not help. Sessions that end in the meantime are sent afterwards, with the next Claude session or by `phd sync` |
| `the project of this folder is not in the dashboard any more` | it is in the Bin, or was removed for good → take it back from the Bin, or link the folder to another project: `phd link --project <ref>`, `phd link --create "<name>"`. If the link was a mistake: `phd unlink` |
| `the dashboard does not know the folder … for the project` | it was never linked on this computer, as after a fresh `git clone`, or another folder took its place → `phd link` in the folder that is named: for an app of a bench that is the bench |
| `This is a second working copy (git worktree) of …` | the pages of a project come from one folder of this computer, the repository's own → merge the branch. The next answer of Claude in the folder that is named sends them, or `phd docs sync` there. Who works in a worktree beside the repository for good runs `phd link` in it once, and it takes the place |
| `The link of this folder is on the branch …, not on this one` | the branch that is checked out is older than `.phd.json`. Your work needs nothing: rules, cards and conversations go to the project of the folder → to have the file here, merge that branch, such as `git merge main`. That brings all other work of that branch too, so think twice in an old release branch. To take the link out or to change it, run the command on that branch |
| `… would be overwritten by merge`, and Git names `.phd/SOP.md` | a rule changed, `phd` wrote the file here, and what you merge or pull brings it too → `git checkout -- .phd/SOP.md`, then the same command again. The text is the dashboard's, so nothing is lost |
| `unknown device` | the dashboard forgot this device → `phd login` (or any `phd link` / `phd sync`) |
| MCP "not registered — … inside a session" | Claude Code refuses registrations made from within a session → run `phd setup` in a normal terminal, or the printed manual step |
| a session shows `blocked` | one transcript line is refused by the dashboard: over 24 MiB, or its request over 32 MB (a very large pasted image). A line up to 24 MiB is fine — it is sent alone. Everything before the refused line is uploaded; the hooks do not send it again, and `phd sync` offers it once more |
| a session shows `blocked: …` with the dashboard's sentence | the dashboard refused the session itself (HTTP 403): it belongs to another person, or this sign-in may not write. `phd status` lists it with the reason; the hooks leave it alone until this machine signs in again (`phd login`), and `phd sync` tries it once more |
| `phd pull` says "none of this project's synced sessions is yours" | no session it looked through is yours (it looks through up to the 500 most recently active; the message says so when there may be older ones) → `phd pull --list --all` shows them with their owners; `phd pull <id>` pulls one to read |
| `phd git --fetch` says "not fetched: this repository's own .git/config sets …" | the repository's config names a program (ssh command, proxy command, credential helper, `gc.recentObjectsHook`), an HTTP proxy / TLS setting (`http.proxy`, `http.sslVerify`, `http.sslCAInfo`, `remote.<name>.proxy`) or an HTTP cookie file (`http.cookieFile`, `http.saveCookies`) → check that config, run `git fetch` yourself, then `phd git` |
| `phd git --fetch` says "phd could not read this repository's own .git/config" | git failed or timed out reading it, or it is too large to read back (over 32 MB), so phd cannot check what it would run; `git status` is skipped too and the repository shows no changed files → check `.git/config` (and what it includes), run `git fetch` yourself |
| `phd pull` refuses: "a different copy" | this machine and the dashboard each have lines the other lacks → to keep this file, delete the session on its page in the dashboard (**More options → Delete session**), then run `phd sync --session <id>`. To keep the dashboard's, run `phd pull <id> --force` (yours is kept as `.bak-<timestamp>`) |
| `phd pull <id>` says that the conversation belongs to another project | it was typed in a folder of one project with the id of a session of another → run it in the folder of the project it names. Continued here, all of it would go to the project of this folder |
| `claude --resume <id>` finds nothing after a pull | run it in the **same folder** `phd pull` was run in — Claude Code looks up sessions by folder |
| a session shows `diverged` | the dashboard's copy and the local file each have lines the other lacks → `phd sync --session <id>` prints both ways out: keep this file or the dashboard's, the longer one first. Only a person at the dashboard can delete a session there, so phd does not do it |
| `This session ran in … That folder is not linked to a project of this dashboard` | `phd sync --session` and Claude's tool `phd_sync_session` send a session to the project of the folder it ran in, never to the one you are in → if it belongs to a project here, run `phd link` in that folder, then the same command again. A folder that names another dashboard is told apart |
| `this conversation is not saved in the dashboard` in Claude Code | Claude was started in a folder that has no project here, and the shell is in a linked one now. The conversation stays on this computer → to keep it, run the command that the line names (`phd link --all` or `phd link`) in the folder that it names. The next question sends the whole conversation |
| "behind" looks stale | by design nothing fetches → `phd git --fetch` |
| upgraded, and Claude Code still runs the old skill or hooks | `phd setup --update` |
| moved the skill | `phd setup` again (idempotent) |

## Known limits

Trade-offs made on purpose, so that a cloned repository or a downloaded archive cannot use `phd`
against you:

- **A link in a checkout is followed only to a file the checkout's own repository tracks.** A
  folder that is not a git repository (a Frappe bench root) follows no link, and a `CLAUDE.md` you
  link yourself to an untracked file is not uploaded until you `git add` that file. A link into a
  submodule is not followed either (the file is in the submodule's index, not the checkout's). The
  same holds for a file reached through a linked folder. A tracked file is read as it is on disk,
  local edits included.
- **phd never writes through a linked folder**: with `.phd` linked to another folder, phd does not
  keep `.phd/SOP.md` up to date (Claude still gets the SOP at session start, and a digest of it
  with each prompt).
- **A repository's own `.git/config` can stop `phd git --fetch`** — an ssh command, credential
  helper, proxy command, alternate-refs command, gc hook, HTTP proxy, TLS setting or HTTP cookie
  file there makes phd refuse, even when you put it there yourself. Run `git fetch` yourself. A
  `url.<base>.insteadOf` there is not refused: the repository chooses its remote URL anyway, and a
  rewritten URL only makes your credential helper answer for the host it names.
- **When phd cannot check a repository's config, `git status` is skipped** and the dashboard shows
  that repository with no changed files.
- **`phd git --fetch` never starts git's automatic gc or maintenance**; your own git commands still do.
- **On a branch that is older than `.phd.json`, `phd` knows only from its notes that the folder has a link**: from `phd link` there, or
  from the last code index of the folder around it. A folder that came later and was never linked on this machine counts as a part of
  the folder around it on such a branch. To let `phd` know it, run `phd index` once in the folder around it, while the branch that has the
  file is checked out.
- **`phd pull` looks through at most 500 sessions** (the most the dashboard sends at once), newest
  first. Pull an older one of yours by its id.
- Between the check of a file and its read, only a process already running on this machine could
  swap a folder on the path; the file itself is opened so that a link or a FIFO put there is refused.

## Not verified

Everything above is covered by the test suite against a fake dashboard, and the commands were run
against a real one. Two things were **not** verified and are still open:

- **Inside a live Claude Code session.** The hooks, the plugin form and the MCP registration were
  checked against the documentation and the installed binary, and with stand-ins in the tests —
  never in a running interactive session. The one before a push was: Claude Code 2.1.357 with a stand-in for the
  model, on 27 December 2026. It started for each form of `git push`, not for `git status`, and showed the question with
  both names, also in auto mode. `phd pull` is tested up to the file it writes; that
  `claude --resume <id>` then picks that file up, with another machine's paths in it, has **not**
  been tried.
- **Windows.** The code avoids POSIX-only calls where it can (file modes are best effort there),
  but nothing has been run on Windows.

## Layout

| path | what |
|---|---|
| `SKILL.md`, `references/`, `books/`, `devops/`, `programming/`, `databases/` | the skill |
| `bin/cli.mjs` | the `phd` command (dispatch only) |
| `lib/` | the agent — one module per job ([lib/README.md](lib/README.md)) |
| `hooks/hooks.json`, `.mcp.json`, `.claude-plugin/` | the plugin form |
| `mcp/dashboard.mjs` | legacy entry → `phd mcp` |
| `test/` | `npm test` (`node --test test/`), against a fake dashboard |
| `the-phd-engineer-project-dashboard endpoints.md` | the endpoints `phd` calls |

[the-phd-engineer-project-dashboard]: ../the-phd-engineer-project-dashboard
