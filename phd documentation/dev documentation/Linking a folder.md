# Linking a folder

A link ties a Git repository on a computer to one project of the dashboard. `phd link` writes it to `.phd.json` in the top folder of the repository, where it is committed. Hooks, the documentation sync and every `phd` command find the project by the nearest `.phd.json` at or above the folder they run in (`findLink` in `the-phd-engineer/lib/project.mjs`).

| Folder | Where the link is written |
| --- | --- |
| A folder in a Git repository | The top folder of that repository, also when the command runs deeper inside |
| The main folder of a Frappe bench | That folder. It needs a Git repository of its own, although its apps have theirs |
| An app of a bench | The top folder of the app's repository. It is then a project of its own beside the bench |
| A repository inside another one | The inner repository. The outer one keeps its own link |

A conversation belongs to the project of the folder in which Claude Code was started (`CLAUDE_PROJECT_DIR`), then to the folder it works in.

## A folder inside a repository never moves the link

One repository has one link. Somebody with a backend and a website in one repository runs `phd link --create` in each folder. Until agent 0.3.6 every run moved the whole repository to the newest project, and only a grey line said so (#card1578).

`keepLink` in `lib/commands/link.mjs` now stops that. It stops when all of these are true:

1. The command runs in a folder inside the repository, not in its top folder.
2. The repository is linked already.
3. The project that is named or created is another one.

Nothing is written and no project is made. The message names the project that the repository belongs to and both ways on: give the folder a repository of its own, or run the same command in the top folder. There the link still moves, because a person who stands there means all of it.

The first link from a folder inside is still made for the whole repository, as before, and the answer now says so.

The two folders are compared by their number on the disk, not by name. A Mac opens the same folder as `Desktop` and `desktop`.

## Several services of one product

The user chapter `13-several-services.md` has the steps for a master folder with several services, and for bench apps with different GitHub accounts. They rest on two rules of the dashboard.

- **An account belongs to one repository.** An owner chooses it for a project, or for one app of a bench, and the address is saved with it. Pull requests then go to that address and to no other, whatever a computer reports. An app in another repository than the project needs an account of its own, and the answer says so ([Table of services](Table%20of%20services.md)).
- **Connected projects are one group.** Each member is told about all the others (`src/lib/connections.ts`). An app of a bench has its own connections under **Code → Frappe**.

## A Frappe project is a bench or one app

`phd link` in `apps/sales_app` makes a project that is that app alone. Its computer reports no list of apps, and one repository without an app name (`pushGit` and `indexTarget` in the agent's `lib/push.mjs`). Before #card1579 three pages took such a project for a bench.

| Page | A bench | One app alone |
| --- | --- | --- |
| **Overview → Connected projects** | Not shown: connections belong to each app. Shown when somebody connected the bench as a whole, so that a person sees it and can end it | Shown, as for every other project |
| **Code → Frappe** | The apps, the sites, the connections of the project app | Says that there is no list, and where the connections are |
| **Code → Git** | The repository of the project app | Its one repository |

- `OverviewTab.tsx` decides by the list of apps the computers reported. An empty list means one app alone.
- `repoIn` in `src/lib/deviceData.ts` finds the project's own repository by the app's name, then the one without a name. It never takes the first one: on a bench whose project app nobody had chosen, that was Frappe's own repository with its pull requests. Such a bench now shows none and says where to choose the app (`needsApp` in the answer of `GET /api/projects/ID/git`).

## Tests

`the-phd-engineer/test/cli.test.mjs`: "inside a repository, phd link never moves all of it to another project" covers two folders of one repository, a folder two levels down, a refresh, a folder that gets its own repository, and the move on purpose. "login → link → …" covers the first link from a folder inside, and "a Frappe bench …" the bench.

`test/benchApp.test.ts` in the dashboard covers which repository belongs to one app alone, to a bench with a project app and to a bench without one: on the Git page, for pull requests and in what Claude is told.
