# Linking a folder

A link ties a Git repository on a computer to one project of the dashboard. `phd link` writes it to `.phd.json` in the top folder of the repository, where it is committed. Hooks, the documentation sync and every `phd` command find the project by the nearest `.phd.json` at or above the folder they run in (`findLink` in `the-phd-engineer/lib/project.mjs`). On a branch that is older than that file, the one on another branch counts ([below](#a-branch-from-before-the-link)).

| Folder | Where the link is written |
| --- | --- |
| A folder in a Git repository | The top folder of that repository, also when the command runs deeper inside |
| The main folder of a Frappe bench | That folder. It needs a Git repository of its own, although its apps have theirs |
| An app of a bench | The top folder of the app's repository. It is then a project of its own beside the bench. If the bench is linked, only `--create` or `--project` does it (below) |
| A repository inside another one | The inner repository. The outer one keeps its own link |

A conversation belongs to the project of the folder in which Claude Code was started (`CLAUDE_PROJECT_DIR`). Without a link there it stays on the computer, wherever the shell stands later ([Claude session sync](Claude%20session%20sync.md#whose-sessions-a-folder-sends)).

## A folder inside a repository never moves the link

One repository has one link. Somebody with a backend and a website in one repository runs `phd link --create` in each folder. Until agent 0.3.6 every run moved the whole repository to the newest project, and only a grey line said so (#card1578).

`keepLink` in `lib/commands/link.mjs` now stops that. It stops when all of these are true:

1. The command runs in a folder inside the repository, not in its top folder.
2. The repository is linked already.
3. The project that is named or created is another one.

Nothing is written and no project is made. The message names the project that the repository belongs to and both ways on: give the folder a repository of its own, or run the same command in the top folder. There the link still moves, because a person who stands there means all of it.

The first link from a folder inside is still made for the whole repository, as before, and the answer now says so.

In a bench the message is another one, because a new repository in `sites` would hold the passwords of its databases. It names the way for one app. In the folder of an app that has no repository, it says to make one there first.

The two folders are compared by their number on the disk, not by name. A Mac opens the same folder as `Desktop` and `desktop`.

## A branch from before the link

`.phd.json` is a file in Git, so a branch that is older than the link does not have it. Before #card1798 `phd` then went on to the folder around. A service with a project of its own counted for the product: its whole conversation moved there, Claude got the rules of the product, what was typed stood in the **Activity** of the product, and `phd link --all` was about to make a second project for the service. A client's folder inside, linked to another dashboard, sent its conversation to this one. With nothing linked around, nothing was recorded, and nobody was told.

**The link belongs to the repository, not to the branch that is checked out.** `findLink` decides it, so the hooks and their worker, the sessions that wait, every command and the local tools of `phd mcp` agree. It needs the notes of this computer, so it gets `env`. Without `env` only the files on the disk count.

| What Git and the notes say | What counts |
| --- | --- |
| This computer has no note of a link in the folder | Nothing changes, and Git is not asked. A service without a project of its own and an app of a bench are such folders, the common case |
| The commit that is checked out has the file, or a commit of this branch took it out | Somebody took the link out here. That counts, as before |
| The usual branch took it out, and another branch still has it. The usual one is what the others are made from: `origin/HEAD`, else `main` or `master` | It was taken out for everybody, so this counts on each older branch too. Else one forgotten branch would bring the link back there |
| No branch has the file | The same |
| One or more branches have it, `origin/…` too | The one that names the project of the note, else the newest. What it says is checked like a file on the disk, so nothing is sent when it names another dashboard |
| That branch names the project of the folder around | The folder has no link of its own: a worktree, or an app with the `.phd.json` of its bench |
| Git does not answer in time | The note. A folder that stands only in the list of the last code index is not linked for that moment, and it never counts for the folder around |

**The note** is the link in `state.json` (`links`), or `apart` of the project around it: the folders that its last code index left out because they had a link of their own. For a bench that list has its linked apps too. It names the project that was used in this folder last, so when two branches name two projects, that one counts. In a second working copy (`git worktree`) the note of the repository's own folder counts. A folder that this computer never linked and never indexed is unknown, and there everything is as before.

**Why the note comes first:** nothing before the request of a hook may wait for Git, because Git on a disk in the network can need longer than the whole hook has (#card1715). With a note Git gets one second, for all folders that are asked about within 5 seconds (`onBranches` in `lib/git.mjs`). On a normal disk it needs 0.05 s. The start of a session asks only about the folders of its own product. For the others on this computer only the file on the disk counts then, because with an old branch in thirteen services each start took 0.4 s longer, also in a folder that has nothing to do with them. The note does not take its place: it outlives a link that somebody took out by hand. A worktree that Claude Code made inside the folder gets the answer of that folder, without Git. A Git hook that starts `phd` sets `GIT_DIR`, and Git would speak of that repository then, so this question goes without it (`gitEnvHere`).

**Nothing is written into the folder there** (`onlyOnBranch`). `git switch` stops with “The following untracked working tree files would be overwritten by checkout” at each file that Git does not know here and the other branch has, also when both say the same. So `.phd.json`, `.phd/SOP.md`, the line in `CLAUDE.md`, `.gitignore` and the pages wait for the other branch. Claude has the rules and the cards from the brief. The conversation, the state of Git and the code index go to the project of the folder, as on every other branch.

| Command | On such a branch |
| --- | --- |
| `phd status`, `phd doctor` | Say from which branch the link comes |
| `phd link` | Says that the folder is linked already, by which branch, and how the file gets here: `git merge main`. It also says that this brings all other work of that branch, because nobody wants that in an old release branch by surprise |
| `phd link --all` | Says the same in the list, and links the others |
| `phd unlink`, `phd link --unlink` | Change nothing. The link goes only on the branch that has it |
| `phd docs sync` | Says the same, and that the pages wait until that branch is checked out. The automatic sync waits without a word |
| Every other command in a folder that is linked to another dashboard | Names the branch whose file says so. `phd link` would change nothing here, so it is named for that branch |

## An app never takes the place of its bench

`phd link` in `apps/hr_tools` of a linked bench asked nothing until agent 0.3.6, and linked the app to the project of the bench (#card1657). The folder in **Devices**, the report of Git and the code index were then those of one app, and the files that `phd` wrote into the app stopped `bench update`.

It stops now, writes nothing and names `phd link --create "Hr tools"` for a project of its own (`belongs` in `link.mjs`, `linkedBench` in `lib/services.mjs`). An app with a project of its own is linked as before.

An app that was linked that way has a `.phd.json` that names the project of the bench. `phd link --all` in the bench says so and counts the app as a part of the bench. `phd link --unlink` in the app puts it right: the three files that `phd` wrote there go, the dashboard gets the folder of the bench again instead of none, and the next `phd link --all` sends the report of the whole bench.

## A repository inside a linked folder never takes its project

The dashboard keeps one folder of each computer for a project. `POST /api/agent/resolve` answers with the project of the nearest linked folder above, so until agent 0.3.6 `phd link` in a new service of a linked master folder linked it to the project of the master folder, and took its place in **Devices**, in the report of Git and in the code index (#card1610).

- `phd link` there now asks the dashboard with the Git address alone. If no project has it, the person chooses, and the answer names `phd link --all` in the folder around. The project of that folder is not in the list.
- In a bench that is not linked yet, inside a linked master folder, and in each app of it, the answer names `phd link --all` in the master folder, which takes the bench along (#card1669). A bench that it does not take, such as one that lies deeper than three folders, is named itself (`whereToLink` in `lib/services.mjs`).
- The question sends people to that command with Ctrl+C, and ends with “Nothing was changed.”, like [every question of `phd`](CLI%20output.md#a-run-that-could-not-finish).
- `phd link --project` with the project of the folder around stops and writes nothing (`keepAround` in `link.mjs`).
- A folder whose path has more than 4,096 characters is not in **Devices** (`cleanPath` in `src/lib/devices.ts`, #card1797). The beginning of a path is another folder. The answer is no refusal, or the hooks would not send its conversations either: `phd link` prints it.
- `phd link --all` gives a service that was linked that way a project of its own, and the master folder its place back (`astray` in `planFolders`). A copy of the master folder's own repository stays what it is.
- `phd link --unlink` in such a folder gives the place back to the folder around it, as in an app of a bench.

## Several services of one product

The user chapter `13-several-services.md` has the steps for a master folder with several services, and `14-frappe-bench.md` those for a Frappe bench. `phd link --all` does the linking and connecting in one go (below). Both rest on two rules of the dashboard.

- **An account belongs to one repository.** An owner chooses it for a project, or for one app of a bench, and the address is saved with it. Pull requests then go to that address and to no other, whatever a computer reports. An app in another repository than the project needs an account of its own, and the answer says so ([Table of services](Table%20of%20services.md)).
- **Connected projects are one group.** Each member is told about all the others (`src/lib/connections.ts`). An app of a bench has its own connections under **Code → Frappe**, and the projects of the group stand there too ([Who is connected](Table%20of%20services.md#who-is-connected)).

## Everything in one go: `phd link --all`

A master folder and its services, or a bench, linked by one command (#card1610). `lib/services.mjs` looks and plans, `lib/masterRepo.mjs` writes the repository of the master folder, `lib/commands/linkAll.mjs` shows the plan, asks and carries it out.

### Which folder and which services

- In a bench it is always the bench, wherever in it the command runs. Else it is the top folder of the repository, or the folder itself when there is none.
- A service is a folder with a Git repository of its own, at most three folders below. `node_modules`, folders that begin with a dot and what is inside a service are not looked at. A folder called `vendor` or `build` is not looked through, but with a repository of its own it is a service.
- A bench below the folder is a service too, with a repository or without one ([below](#a-bench-in-the-folder-of-a-product)). A folder that somebody made for one bench alone is no product: the command then names the bench.
- Left out and named: a folder that holds a program and has no repository, a second clone, a worktree or a copy of a service (`copy`), a link to a repository somewhere else (no link is followed), a repository that Git does not open, a folder that `phd` may not read (`unread`).
- A repository or a bench that lies deeper than three folders is named too (`deep`), and gets its line in `.gitignore`. A submodule so deep is a library that the repository keeps on purpose, so it is not named. A bench that nobody saw had the copies of its databases in the new repository. The look below the third folder ends after 4,000 folders, without a word. That is why `**/private/backups/` is also in the list of names that never go in.
- Of more than six folders with one reason, the plan names five and counts the others (`few`). In `.gitignore` each has its line.
- Each folder that is left out is named with the next step: `phd link` in it when its `.phd.json` names another dashboard or its project has another folder on this computer, the Bin when the project is gone.
- A repository that Git does not open, mostly because it belongs to another user of the computer, stops the command when it is the master folder's own or when there is no other (`notClosed`, `nothingToConnect`). It is never taken for "no repository".
- A bench is a folder with `apps` and one of three things that `bench init` makes: `apps/frappe`, also as a link to a folder somewhere else (`bench get-app --soft-link`), `sites/apps.txt` or `sites/common_site_config.json` (`isBench` in `lib/index/frappe.mjs`). Every command asks there. A folder `sites` or a `Procfile` says nothing: a Django project has them beside its `apps` too, and up to 0.3.6 `phd` took it for a bench and sent none of its Git state. A bench that is not known as one would get a repository that takes its passwords. An app that is such a link is named in the plan, because the report of a bench follows no link.
- One repository for everything is one project. The dashboard shows one repository for each project, so a project for each folder of it would show nothing.

### Which project a folder gets

`planFolders` goes through these in order. The first one that fits wins, and a project is given to one folder only.

1. What the person typed.
2. The project in the folder's own `.phd.json`.
3. The project with the same Git address, whatever it is called. `git@github.com-work:…`, a second name of GitHub in the settings of SSH, counts as `github.com` (`withoutAlias` in `lib/remoteUrl.mjs`). A name such as `github-work` does not: only those settings know what it stands for.
4. The project that was made for this folder (`rootPath`).
5. The project with the same name.
6. A new project: the name of the product and the name of the service. A service whose name begins with the name of the product keeps it as it is.

Number 4 and 5 do not count when the folder and the project both have a Git address and the two differ: that project is about another repository.

A project that another folder of this computer is linked to is not taken. The plan says so instead.

**A name that `phd` makes has at most 200 characters** (`madeName`, #card1797). The dashboard refuses a longer name of a project or a group and a longer role, and a folder's name can have 255. The product and the service together have more still. Without this such a folder got no project, on every run. The name of the product gives way first, because the end tells two services apart, and a cut never goes through an emoji or a letter with its accent. The plan names the lines with a name that was cut. `phd link` makes its suggestion the same way and says so before the question. **What a person types is not cut:** it is sent as it is, and the person reads the answer of the dashboard.

> **Why not `POST /api/agent/resolve`.** It answers with the project of the nearest linked folder above. For a new service in a master folder that is linked already, that is the project of the master folder, and all services would end up in it. `phd link --all` reads the list of projects once and compares here.

### Nothing before the answer, and a run that is cut off

Up to the answer the command reads files and sends `GET`. Registering the computer is a write, so it waits as well.

A run can end at any moment: Ctrl+C, a closed laptop, a line that drops. The same command does the rest. Each step leaves a sign by which the next run knows it (`leftFor`):

| Step | Its sign |
| --- | --- |
| The project was made | Found again by its address, its folder or its name |
| The folder is linked, and the dashboard knows it | `.phd.json`, and `posted` in `state.json` |
| The pages and the rules came | The copy of the project for this folder, and the mark that `applySop` leaves |
| The state of Git and the code index went up | `gitPushedAt` and `indexedAt` in `state.json`. `gitAddress` is the address that went up: a service often gets one after it was linked, and then its state of Git is sent again. For a bench it is the address of its own repository |
| The index of the master folder holds no service with a project of its own | `apart` in `state.json`: the folders that the last index left out. A service that got its project after that index is work for the next run. A second clone of the master folder in it is a part of the index, a worktree of it is left out without a word, and nothing below a folder that was left out is looked at, so neither is news |
| The dashboard has the apps of a bench as they are now | `benchApps` in `state.json`: the names and addresses that went up last. An app that came, went or got an address since then is work for the next run |
| The projects are connected | The group on each project. An empty group with the name of the product is taken again |

A new step needs such a sign too. Without one, a second run does it again and never says "Everything is linked already".

The pages of a project belong to a branch (`syncDocs`). A submodule stands on no branch after every clone, so there the pages wait. The plan says so, and `leftFor` does not count their sign (`loose`). On another branch than the one the pages belong to, the end names `phd docs status`. Neither is a fault: the folder is linked.

One run at a time on a computer (`alone`, the lock `link-all.lock`). Two windows at once made half of the projects each and a group each, and the product stayed divided. Before a new group is made, the projects and groups are read again: another computer can have made it since the plan (`groupNow`).

What a person set stays. The group, the role and the project app are sent with `was`, what they held when the plan was made. If somebody chose one meanwhile, the server answers 409 `changed` and theirs stays.

### The repository of the master folder

`git init` runs only when there is no repository, and nothing is committed.

- **`.gitignore` is complete before `git init`.** The next thing somebody types may be `git add -A`.
- **In a bench everything is left out**, and only the files of PhD Engineer are let in (#card1656). `sites` holds the passwords of the databases, and `bench drop-site` moves a removed site, with its password and a copy of its database, to `archived`. A list of folders to leave out forgets one sooner or later: the first list of page 13 did.
- **A bench that has a repository already** is asked with made-up names whether it would take such a file (`takesTooMuch`). If so, the same lines are added below its own, and the later ones win. Who opened something below our lines did it on purpose, so it stays.
- **A bench inside a master folder** is asked the same and gets the same lines, before anything else happens to it.
- Files with passwords that are in that repository already are named with the command that takes them out (`passwordsInGit`). `phd` does not run it. A bench without a repository can have them in the one of the folder around it. Then the command is for that folder.
- In a master folder each service has a line, and so has a folder without a repository: it can hold an `.env`. Files with keys are left out by name, with the list that the code map never reads.
- A file that is there is only added to, never through a link.
- The Finder of a Mac stores "é" and the Bengali "ো" as two signs. Git reads them from the disk as one, but not from a pipe (`asGitReads` in `lib/git.mjs`). The lines in `.gitignore` have the one, and the lines in `.ignore` the letters of the disk, because ripgrep compares with those.
- **`.ignore` beside it.** The search of Claude Code and of VS Code leaves out what `.gitignore` leaves out. Claude in the master folder would find not one line of the services. Ripgrep reads `.ignore` first, and Git does not know the file. The `.gitignore` inside each service still counts.
- **A master folder whose `.gitignore` a person wrote** leaves the services out too, and nothing told them about the search. So each linked service that Git leaves out gets its line in `.ignore` (`notSearched`), and in a bench the folder `apps`. A line of the person about that folder stays the last word, whatever it says.

### A bench in the folder of a product

A phone app and the bench behind it lie in one folder. Until 28 Dec 2026 the plan left the bench out and sent the person into it, and nobody connected the two afterwards (#card1669). Now one question covers everything.

- **What happens to the bench is what its own run does,** with the same code (`oneFolder` in `linkAll.mjs`). First its `.gitignore`, then the repository, the project, the link, the state of Git and the index. A run that ends in between leaves a bench that is closed, never one that is open.
- **`-` leaves the bench out.** Nothing is written into it then. It keeps its line in the `.gitignore` of the master folder.
- **One app of one's own becomes the project app.** Of several, the person is asked which one, after the yes. Return leaves the whole bench, and so does `--yes`.
- **The group remembers the app** (`groupAppRef`). The bench is one project, but the others of the group build on one app of it. With that name the brief of the phone app, the table and the prompt say `<bench>/apps/<app>` (`endPath` in the dashboard's `src/lib/connections.ts`). A bench that was in the group before keeps what the group has.
- **The search goes on.** The master folder gets a line for the bench in `.ignore`, and the bench one for `apps`, so Claude in the master folder finds the code of the apps. It finds nothing in `sites`.
- `phd git account --all` shows the apps of one's own there, not the bench: an account belongs to each app.

A bench somewhere else on the computer is connected in the dashboard, with **Overview → Connect a project**.

### A service that comes later

Somebody puts a new folder into a product that is linked. `phd link --all` links it, when a person runs it again. Until then a session in the new folder found the `.phd.json` of the folder around it, and worked with the rules, the board and the notes of the master project without a word (#card1715). Now `phd` says so.

- **New is what the plan would link.** `newServices` in `lib/services.mjs` uses the same finding and the same plan (`findServices`, `planFolders`), with the projects that this computer knows from `state.json`. So these are not new: a folder without a repository, a worktree, a second clone, a folder whose project is linked somewhere else on this computer, and a folder of another dashboard. A bench is.
- **Only in a product:** a service in the folder is linked, or `phd link --all` ran there. A repository inside any other project is a library as often.
- **What a person left out is not named again.** A run that came to an answer notes which folders it showed and which of them have no project (`leftOut` at the link of the master folder in `state.json`, written by `noteLeftOut`). After `y` these are the ones that were left out, after `n` all of them. The next run decides again. A look with `--check` notes nothing, because Claude takes one as often as a person. `phd unlink` and `phd link --unlink` note the service with the day, and that one stays out ([below](#it-stays-taken-out)).
- **Who hears it** (`laterServices` in `lib/upkeep.mjs`): the person at a session start in any folder of the product, once a day for each master folder (`newAt`). `phd status`. `phd doctor`, as a hint: a folder may stay without a project, so it is no fault. `phd setup --update`. After a run of `phd link --all` the day begins again, so a second new folder is named on the same day.
- **The line says "is not linked on this computer yet",** never "has no project". A colleague can have linked the repository on another computer, and `phd` would have to ask the dashboard to know.
- **Claude hears it in the new folder,** at every start: cards, log entries and memory go to the master project for now. It offers to run `phd link --all --check` and to show the plan. **RULE:** nothing is linked by itself. The person says yes. Claude never answers for them and never uses `--yes`.
- **What it costs.** No request. In a folder with ten linked services of 2,000 files each it takes 3 ms: it reads the names in the folders above the services, and asks Git nothing. Each other folder there costs one look: 200 folders with pictures 0.04 s, 1,000 of them 0.2 s, and at 4,000 it stops. With a new service it asks Git about each of them, which took 0.15 s for four services and 0.4 s for ten. At a session start that happens once a day, when the person hears the line. After it only a start in the new folder asks Git, for Claude's note.
- **RULE: the look begins when the brief is here.** On a disk in the network each question about a file stops the whole hook until the disk answers. Beside the request that cost the brief. For the same reason the hook reads the `.phd.json` of the linked folders once and hands the list on (`links`), and `holds` compares the names of two folders before it asks the disk. When the time of the hook is over, the session goes on without the line, and the next start says it. So it does where `state.json` cannot be written, as on a full disk.
- **One folder, one spelling.** The Finder stores a name such as Café with two signs for the é, and Claude Code hands it to a hook with one. The hook takes the spelling of the disk (`asOnDisk` in `lib/paths.mjs`), as every command in a terminal does. Otherwise the folder had two entries in `state.json`, and the `n` of a person was not known at the next session start. For the conversations of such a folder see [Claude session sync](Claude%20session%20sync.md#whose-sessions-a-folder-sends).

**A linked service that gets another name or another place** keeps its project, because `.phd.json` goes with the folder. The next session in it tells the dashboard the new place, with the state of Git, because the table of the services reads the place there. So does `phd link --all` in the master folder, which also adds the new name to `.gitignore`. The name of the project and its role in the table stay as they are.

**A service that is deleted from the disk** keeps its project, and its row in the table. `phd` cannot tell a folder that somebody deleted from one that is only on another computer. A person takes it out in the table, where the project can also be deleted ([Table of services](Table%20of%20services.md#disconnecting-projects)).

### What else follows from it

- The code index of the master folder leaves out each folder that is linked to a project of its own (`isApart` in `pushIndex`). Else every service would be there twice. The `.phd.json` on the disk decides (or the one on [another branch](#a-branch-from-before-the-link)), so this holds for a fresh clone too, and for a service that is linked to another dashboard: nothing of it goes to this one. Until 28 Dec 2026 `phd` left out only the folders that this computer had linked to this dashboard. A second working copy (Git worktree) of what is in the folder is left out too: [Documentation sync](Documentation%20sync.md#work-in-a-worktree-reaches-the-dashboard-after-the-merge).
- An app of a bench that is linked to another dashboard keeps its commits and its changed files for that one (#card1715). `phd` does not even read them for the report of the bench. The report says `elsewhere: true`, and the row in the table and the Git tab say it in words. Its name, version, branch and address stand in the list of the bench, as before, without the names of the folders in it (#card1797). An app with a project of its own on the same dashboard is reported as before. An older dashboard does not know the word and shows a repository without commits.
- A bench stays one project. If it has one app of its own, that becomes the project app. With several, the person is asked. An app that has a project of its own keeps it, and is not connected with the bench. Its code never goes to the project of the bench, also when it is the project app there or the only app (`indexTarget` in `lib/push.mjs`). Only `phd index --app NAME` sends it, because then a person asked for it.
- `bench update` writes an app without an address into `sites/excluded_apps.txt` and skips it from then on, also when it has an address. The plan names such an app, with `bench include-app`.
- The name of a project keeps the letters of every script (`slugify` in `src/app/api/projects/route.ts`). Before, two names in Bengali letters both had an empty short form, and the second one was refused as taken.
- A name is taken when a project has it now. A renamed project keeps the short form of its first name (`slug`), and a new project of that name gets the next free one, such as `backend-2`. Before, it was refused as taken, although no list showed a project of that name.

## Taking out what was linked by mistake: `phd unlink`

`phd link --all` links every service of a product in one go. `phd unlink` is the way back (#card1716). `lib/unlink.mjs` has the steps for one folder, `lib/commands/unlink.mjs` asks, shows the plan and carries it out. `phd link --unlink` takes the same steps at once for one folder and changes nothing else in the dashboard.

- **Which folders.** In the folder of a product it shows the linked folders with the numbers of `phd link --all` (`withBenches` in `lib/services.mjs`), and the person chooses. In any other linked folder it is about that one. A folder without a link of its own is told which folder around it is linked. In a second working copy (`git worktree`) it stops, because the link came with the branch and the project belongs to the repository's own folder.
- **One question about the project,** with three answers. The numbers stay the same when one of them is not there, so that a 1 from habit never means something else.

| Answer | Without the question | In the dashboard | Offered when |
| --- | --- | --- | --- |
| 1 The project is deleted too | `--bin` | gone for everybody, and in the Bin for as many days as the owner chose there. The question names them (`/api/files/settings`) | no chosen project holds work, or is linked anywhere else |
| 2 The project stays and leaves the group | `--keep` | not connected any more, for everybody | one of the projects is in a group |
| 3 Only this computer lets go | `--here` | the folder leaves **Devices** | always |

### No project with work goes to the Bin from the terminal

`staysFor` asks `GET /api/projects/{id}/contents`, which counts and lists nothing. Every doubt keeps the project:

- a card, a note, a changed step of the SOP, an entry in Memory or the Roadmap, a file, a text such as the description, or something that somebody set up
- a number that this `phd` does not know, so a newer dashboard can count more
- an answer without the numbers, as an older dashboard gives it
- a page or picture that this folder does not have in the same words (`pagesOnlyThere` in `lib/documentation.mjs`). A page about one app of a bench is one of them, because it is only in the dashboard. The question does not name this computer: the dashboard would refuse one that has no folder for the project, as after a run that was cut off
- another computer that has the project linked, or a second clone on this one

Pages that the folder has too and the entries of **Activity** go along. Conversations with Claude stay in the dashboard, because nothing deletes them. The question names all three. All of it is asked a second time right before the project goes, because somebody can write a card while the person reads the question. Between that answer and the deletion a moment remains. Only a condition in the dashboard's own route could close it.

### What goes from the disk, and what stays

`written` names it in the plan: `.phd.json`, `.phd/SOP.md`, the lines of `phd` in `CLAUDE.md` (the whole file when `phd` made it alone) and the empty folders of `phd documentation`. What `state.json` and the copy of the project know about the folder goes too.

- **A file is told by its content.** `.phd/SOP.md` goes only with the first line that the dashboard writes. Keys that a person added to `.phd.json` stay, and so does everything else in `CLAUDE.md`. Nothing is touched through a link.
- **What `phd` may not change is said first** (`whyLocked`): a `.phd.json` that is a link itself, a folder or a file that is locked. The dashboard has not heard of anything then, and the project stays where it is. `phd link --unlink` asks the same.
- **`.gitignore`, `.ignore` and the Git repository stay,** also one that `phd` made. In a bench they keep the passwords of the databases out of Git.
- **A `.phd.json` that is committed** comes back with the next checkout until the change is committed. The plan says so.

### The order, and a run that is cut off

First the dashboard, then the disk, and there `.phd.json` last. So a refusal leaves the folder as it is, and the next run finds a folder where the last one was cut off. The folder leaves **Devices** before its project goes to the Bin, because the dashboard does not take a path for a project that is not there. When a folder around it or a second clone has the same project, that one gets the place (`heirOf`).

The same command once more finishes a run. Folders that are done already are said and left out. One folder that fails does not stop the others.

A worker of a session that ended a moment ago can come after it. It looks at `.phd.json` when it starts, and the automatic sync looks again when it has the lock (`runWorker`, `syncDocs`), so nothing comes back.

### It stays taken out

`noteTakenOut` writes the day into the memory of the folder around: `leftOut` at its link in `state.json`, the same one that keeps a service from being called new (above). `phd link --all` then says "left out: you took it out on 28 Dec 2026". Its number takes it back, with the same project, and connects it again. An app of a bench has no number there, so `phd` names `phd link --project` for one that had a project of its own. Where nothing in the folder is linked any more, the next run begins anew.

While its project is in the Bin, the number would make a second one with the same name. Only the day is kept, not the project, so `phd` cannot name it. The list says before the question what to do: answer `n`, press **Restore** in the **Bin**, run the command again.

A project can also be disconnected on the page ([Table of services](Table%20of%20services.md#disconnecting-projects)). `connected` beside `leftOut` holds the projects that were connected after the last run. One that is in no group now was taken out by somebody. The list says so, and `phd link --all` connects it again only when its number is typed. A computer that never ran the command does not know it and says "joins the group" in its plan.

## A bench reports itself

A bench changes without anybody telling `phd`: an app is fetched, a branch or a version changes, a site is made. And a newer `phd` can read more than the one before. The list of the bench and the code index waited for a `phd index` by hand, and nobody ran one (#card1668). `lib/upkeep.mjs` compares what the dashboard was told with what is there, and sends what is missing.

| What is missing | How it is known | What goes up |
| --- | --- | --- |
| The list of the bench: apps, versions, branches, addresses, sites | A mark of everything `scanBench` reads (`benchMark`) differs from the one of the last list | The list, one request |
| The code index | A newer `phd` than the one that sent it, when no other computer sent it since. In a bench also: an app of one's own came or went, or somebody chose another project app in the dashboard | The code index, and in a bench the list with it |

The marks are `told` in `state.json`: `{ root, bench, phd, own, app }`. Every command that sends something leaves them (`lib/push.mjs`), so nothing goes up twice. The file is a cache. Without it everything goes up once more.

**When it looks:**

- At a session start, after the pages. After an answer, with the state of Git, so once a minute at most. Both in the worker that the hooks start anyway.
- At the end of `phd setup --update`, which the command on **Connect** runs. There each linked folder gets one line, and a person sees what was sent. After three folders in a row without an answer it says so and leaves the others, as each would wait for its whole time.
- A session in the folder of a product also looks after the benches in it (`lookedAfter`). Nobody opens a session in the bench then. After an answer it sends the state of Git of its apps too, for the table, once a minute at most and only when something changed (`changedOnly` in `pushGit`, #card1715). Without a change the look takes 0.2 s for four apps with 13,000 files on a very busy computer, in the worker, and sends nothing.
- **Which app is the project app,** a computer hears in the answer to the state of Git of the bench, so with the next answer of Claude in the bench. From the folder of a product that state goes up only when something changed. Without a change the question about the Git accounts names it (`askAccounts`), which goes out for each service once a day anyway. So a choice in the dashboard counts there from the next change in the bench on, at the latest from the first session of the next day, or at once after `phd index` in the bench.

**What must stay so:**

- **No timer, no process that stays,** nothing that starts background sync. When nothing changed, there is not one request more than before. When something did, a list costs the server three rows and a code index four.
- **A bench that is not there at the moment is never reported as empty.** That is a folder without apps, with `sites/apps.txt` in it or with a link that leads nowhere, as when a disk is not plugged in (`away`).
- **One folder speaks for a project.** With two on a computer, such as a second clone, by turns each would send its own report. The one that sent last goes on, until somebody runs `phd index` in the other (`speaker`). A worktree speaks only when somebody ran `phd link` in it (`placeOf`): the index that an older `phd` sent from one is replaced with the next session in the repository's own folder. Up to 0.3.7 the marks named no folder. There the newest import cache tells where `phd index` ran last.
- **Only a newer `phd` sends the index again,** never an older one. The hooks can run from an older copy than the command, and by turns both would send.
- **An index that does not get through** is tried again after a day, or by hand (`indexTriedAt`). Else every answer would walk the code again. So is a list that the dashboard refuses, as for a project in the Bin (`refusedAt`). A list that only got lost goes with the next look.
- **A folder that never sent a code index** gets none by itself.
- **On two computers the last change wins,** and a newer `phd` is no change. Before the index goes up only for that, the dashboard is asked once which computer sent the last one (`sentLater`, `GET /api/projects/ID/index`). When another one did after this one, nothing goes up. Else the update of a computer at home, with an old copy, took the place of the newest code from the office, and no answer in the office brought that back. What changes in a bench here still goes up, and so does what `phd index` sends.

**What only a person decides is said, never done** (`openPoints`): passwords that are in the repository of the bench, a repository that would take them, and a `.phd.json` that is left over in an app. The line names `phd link --all`. It stands in `phd status`, in `phd doctor`, after `phd setup --update`, and once a day at a session start. A session in the folder of a product says it for each bench in it (#card1715), and the bench itself does not repeat it that day. That last look runs beside the brief and stops when the time of the hook is over, so it never holds up a session. On a [branch from before the link](#a-branch-from-before-the-link) a repository that would take the passwords is not said, because `phd link --all` writes nothing there.

## A Frappe project is a bench or one app

`phd link` in `apps/sales_app` makes a project that is that app alone. Its computer reports no list of apps, and one repository without an app name (`pushGit` and `indexTarget` in the agent's `lib/push.mjs`). Before #card1579 three pages took such a project for a bench.

| Page | A bench | One app alone |
| --- | --- | --- |
| **Overview → Connected projects** | Not shown: connections belong to each app. Shown when somebody connected the bench as a whole, so that a person sees it and can end it | Shown, as for every other project |
| **Code → Frappe** | The apps, the sites, the connections of the project app, and [what each own app offers](What%20a%20Frappe%20app%20offers.md) | What the app offers. Before its first `phd index` it says how to send that, and where the connections are |
| **Code → Git** | The repository of the project app | Its one repository |

- A folder is known as one Frappe app by the `app_name` in the `hooks.py` of its package, whatever the folder is called (`isFrappeAppDir`). Until agent 0.3.6 the package had to have the name of the folder. A clone in `shop-backend` with the package `shop_api` was linked as **Python** or **Other**, so its project had no page **Code → Frappe**, and Claude in a connected phone app was not told where the functions are. A project that was linked like that before gets **Frappe** by hand: **Overview → Edit → Built on**.
- `OverviewTab.tsx` decides by the list of apps the computers reported. An empty list means one app alone.
- `repoIn` in `src/lib/deviceData.ts` finds the project's own repository by the app's name, then the one without a name. It never takes the first one: on a bench whose project app nobody had chosen, that was Frappe's own repository with its pull requests. Such a bench now shows none and says where to choose the app (`needsApp` in the answer of `GET /api/projects/ID/git`).

## One app never takes the place of its bench

Somebody links the bench, then runs `phd link`, `phd index` or `phd git` in `apps/hr_tools`. Until agent 0.3.6 that folder then stood for the whole bench: in **Devices**, in the Git report, which went from four repositories to one, and in the index (#card1657). `phd link` in such an app stops now. Older versions go on, and the `.phd.json` that one of them wrote into the app is still read, so the server decides too (`src/lib/benchReports.ts`). That file can be in the repository of the app. Then every clone and every worktree of it names the project of the bench, and the hooks send what is in the first two lines of this table as soon as somebody opens Claude there.

| What comes from the app | How the server knows it | What it does |
| --- | --- | --- |
| Its folder (`POST /api/agent/link`) | This computer's folder for the project is the bench, and the new one is `apps/<app>` in it. Or it is a clone or a worktree in any other place: its address, or else the name of its folder, is that of an app in the last Git report of this bench (`appOfBench`) | Keeps the bench. The answer has a sentence for the person, which every version of `phd` prints. The address of the app does not become the one of the project |
| Its Git report | One repository without an app name, in such a folder | Keeps the report of the bench and answers with 200 and `kept`. An error would stop the hooks of an older `phd` before they send the documentation |
| Its index | `root` is `apps/<app>` in this computer's bench. On another computer: that folder has the name of an app the bench reported, or the code lies in a folder with such a name. And it is not the app that the project shows | Refuses it with 409 and says where to run `phd index`. Only a person or Claude runs that command, and both read the answer |

- **An app that is the project stays as it is.** Its computer never named a bench as the folder of the project, and nobody reported a list of apps. Without such a list every index is taken.
- **A bench with one app of one's own is that app** until somebody chooses the project app. That holds also when the last report of the bench is from before the app was made. An older `phd` sends its list of the apps after the index, so a refusal would keep that list old and refuse for good. When the list has another app of one's own, the two cannot be told apart. The sentence then says to update `phd`.
- **A folder called `apps` alone proves nothing.** A bench can lie in one (`/srv/apps/frappe-bench`), and so can a clone of the project app under another name (`~/apps/sales`). Both report as before.
- **`phd index --app hr_tools` in the bench still shows that app.** `phd` sends the bench with it (`bench`). An older version does not, and its index is refused: choose **Set as project app** instead. An older version also goes on with the project app that it heard at its last `phd link`. After another choice it is refused in the bench too, so the sentence names both commands: `phd link`, then `phd index`.
- **`phd index --app shpo` in a bench without that app sends nothing** (#card1797). Before, it indexed the whole bench, and that took the place of the index of the shop. The answer names the apps of the bench, and Claude’s tool `phd_index_project` gets the same sentence. Only a name that was given is checked (`notAnApp` in `lib/push.mjs`). The project app that this computer remembers can be gone, and then the index falls back as before.
- **Somebody who deleted the bench and kept a clone** runs `phd link --unlink` in the clone, then `phd link --project proj7`. The answer to `phd link` says so. A bench that was moved takes its new place at once, because it is no clone of an app.
- **A computer that this happened to before** has the app's folder in Devices until somebody runs `phd link` in the bench once. The same holds for a computer that never sent a Git report of its bench: nothing tells the server there that the folder is one.
- **An app that is a link** (`bench get-app --soft-link`) is in no report, because `phd` follows no link. `phd index` names it.
- **Another computer that has only a clone of `hr_tools`** reports one repository without a name. `listGitSnapshots` gives it the name when the bench of any computer has an app from the same address, or an app of that name while the clone lies in `apps/hr_tools`. So it is no longer shown as the project app. When two apps of the bench have one address, it says nothing.

`phd index` and `phd git` follow **Set as project app** at once: the answers to their reports name the project app (`heardApp` in the agent's `lib/push.mjs`, #card1659).

## Tests

`the-phd-engineer/test/linkAll.test.mjs` covers `phd link --all`. "a run that is cut off at any moment …" ends the run before and after every single write, and lets the next run finish it. "a folder's name can be longer than a project's" is there for `phd link --all` and in `test/cli.test.mjs` for `phd link`. `test/projectNames.test.ts` in the dashboard covers the names.

`the-phd-engineer/test/unlink.test.mjs` covers `phd unlink`: every reason for which a project stays out of the Bin, the files of the person byte for byte, a run that is killed before and after every single write for each answer, and that a folder stays taken out. `test/questions.test.mjs` has Ctrl+C and Ctrl+D at its questions.

`the-phd-engineer/test/older-branch.test.mjs` covers a branch from before the link, with real repositories: the hooks, `phd sync`, every command, a client's folder, a bench, a worktree, a branch that only the server has, a link that somebody took out, also on the usual branch only, a Git that does not answer, and that no Git runs for a folder without a note, for a worktree of Claude Code, and for the folders of another product.

`the-phd-engineer/test/new-service.test.mjs` covers a service that comes later: what is new and what is not, who hears it and how often, what Claude is told, a slow Git, and a `state.json` that is gone.

`the-phd-engineer/test/upkeep.test.mjs` covers what a bench reports by itself: what is sent after which change and that nothing is sent without one, two folders of one project, a bench that is not there, no connection, a project in the Bin, signed out, an older `phd` after a newer one, two sessions at once, the folder of a product, and what is said to the person.

`the-phd-engineer/test/cli.test.mjs`: "inside a repository, phd link never moves all of it to another project" covers two folders of one repository, a folder two levels down, a refresh, a folder that gets its own repository, and the move on purpose. "login → link → …" covers the first link from a folder inside, and "a Frappe bench …" the bench.

`test/benchReports.test.ts` in the dashboard covers what one app reports from its bench, from a clone on the same computer and on another one, and as a project of its own, with the requests of an older `phd`. `the-phd-engineer/test/bench-index.test.mjs` covers what `phd` sends and says.

`test/benchApp.test.ts` in the dashboard covers which repository belongs to one app alone, to a bench with a project app and to a bench without one: on the Git page, for pull requests and in what Claude is told.
