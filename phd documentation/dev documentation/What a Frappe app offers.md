# What a Frappe app offers

A phone app or a web page calls the functions of a Frappe app and reads its DocTypes. `phd` reads both from the code, and the dashboard keeps a list for each app (#card1670). So the page **Code → Frappe** and Claude know them on every computer, also where there is no bench. A project that is connected to the app hears what changed.

## The parts

| Part | Where | What it does |
| --- | --- | --- |
| The reader | `lib/index/frappeApi.mjs` in the agent | Reads the Python and DocType files of one app. No bench runs and no site is asked |
| The sender | `pushAppApis` in `lib/push.mjs` | Sends one list for each app of one's own |
| The store | `src/lib/appApi.ts` in the dashboard | Cleans a list, keeps it, compares it with the last one and tells the connected projects |
| The words | `src/lib/appApiText.ts` | What changed, what a search finds, and the answer for Claude. The page uses it too |
| The address | `GET` and `PUT /api/projects/ID/app-api` | `?app=` and `?branch=` choose one of several lists |
| The page | `AppApiPanel.tsx` under **Code → Frappe** | Also for a project that is one app without a bench. When the chosen list is gone, it shows the newest one of the same app, or else the one it shows first (`stillThere` in `appApiText.ts`) |
| The tool | `phd_app_api` | The list as text for Claude, with `find` for some words |

## What is in a list

- **Functions:** each one with `@frappe.whitelist()` at the top level of a module, also in an `if`, a `try` or a `with` there. Its address, its arguments with types and defaults, who may call it (`allow_guest`), the HTTP methods, the first line of its description (without one, of the comment above it), file and line.
- **DocTypes:** the name, the module, whether it is a single record or a table inside another DocType, and the fields that hold a value: name, type, what a link points to, the choices, required.
- **Not in it:** Frappe's own apps, methods of a class, and what somebody made on a site alone, such as a custom field or a server script.

A list has room for 300 functions, 200 DocTypes with 80 fields each, and 40 choices for a field. The whole list has room for 450,000 bytes, because the store takes no larger document: a longer one loses the last fields of its DocTypes first. What has no room is counted, and the page and Claude say so.

The reader was compared with Python's own parser on Frappe 16 on 28 Dec 2026. All 653 functions agreed, with their names, arguments, types, defaults and lines. So did the forms that Frappe itself does not use, in a made-up file (#card1717): `def first[T](rows)`, a function in an `if`, a default that is a `lambda` with several parameters. So did the 334 DocTypes that lie in the folder of a DocType.

## When a list is sent

- **Always** with `phd index`, `phd link --all` and the local tool `phd_index_project`. That tool tells Claude in `offers` what became of each list: sent, kept back for the one of another computer (`kept`, `from`), or not sent (`failed`).
- **With the first code index of a bench** that a hook sends (`upkeep`), an app whose list went up a moment ago is not sent again (#card1717).
- **At the end of a session,** also when the last look was less than a minute ago, so that the last quick change is not left out.
- **After an answer of Claude,** at most once a minute, when a file of the app changed or there is a new commit. `mark` in the agent's `state.json` stands for the names, sizes and times of the files and for the last commit. Where nobody touched the app, no file is opened and nothing is sent. For an app with 2,000 files this look takes about 40 milliseconds.
- **Not after an answer in a second working copy** (`git worktree`), but after the merge, from the app's own folder (#card1674). Who asks for an app without naming a branch gets the newest list, so everybody would read functions that nobody merged. And each worktree has a branch of its own, while the lists of ten branches are kept.
- **From the folder of a product** as well. A session there looks at the apps of the benches in it (`lookedAfter` in `lib/upkeep.mjs`, #card1715): who works on the phone app and the bench together opens no session in the bench.

An app of the bench with a project of its own, or with one on another dashboard, is not in the lists of the bench. Its code index is not there either (`hasOwnProject` in `lib/push.mjs`). When it got its project later, `phd` says so once with `apart: true`, and the dashboard takes the old lists of the app out of the project of the bench. The connected projects hear nothing of it, because nothing is gone.

A dashboard from before that knows no such address answers 404. `phd` then goes on without a word.

## Which list stays

There is one list for each branch of an app, for the last ten branches. A project keeps 60 lists, and always the newest one of each app. Lists of two branches are never compared: two people on two branches would tell everybody that functions come and go, all day.

On one branch, two computers can have different code. `phd` sends its last 50 commits with a list, and the server decides by them (`saveAppApi`):

| The computer that sends | What happens |
| --- | --- |
| Is the one that sent the last list, from the same folder | Its list is taken |
| Has the last commit of the other computer, and newer ones | Its list is taken. What is missing in it was removed |
| Is on the same commit, or has newer ones without that of the other computer | Its list is taken when nothing is missing in it. Else the other one stays, for a day at most |
| Has an older commit | The other one stays |

Without this rule each commit of one person told the phone app that the new function of the other one is gone. The day is there for work that was never pushed from a computer that nobody uses any more. A commit from the future counts as one of now (`notAfterNow`), or a computer with a wrong clock would hold its list until that day comes. When a list is not taken, `phd index` says which computer has more, and what to do.

A second copy of the app on one computer, for example in another bench, counts like another computer. `folder` tells the two apart: a short hash of the path, and never the path. Without it the phone app heard after each answer of Claude in one bench that a function is gone, and after each answer in the other one that it is new.

The page, and Claude when it names no app, start with the project's own app. When that one offers nothing yet, they start with an app of the bench that does, and Claude reads which other apps there are.

## Who hears of a change

Each project that is connected to the app gets **one** entry in its log, however much changed. It names eight changes and the number of the others. First comes what breaks a program that calls the old form: something is gone, an argument is needed now, another type. The first list of an app is no change, and neither is a new description.

The next session in that project reads three of these entries in its brief, up to 30 days old: the last one, then those that break something, then the others. So a function that is gone does not disappear behind three new ones. Both sides hear their half of the rule there:

- **In the project that calls:** where the list is, to read it before calling something, and never to put an API secret into code that runs on a phone or in a browser.
- **In the app that is called:** to add, and not to rename or remove. A phone keeps an old version of an app for weeks.

A bench with several apps tells only the projects that build on the app that changed (`buildsOn`).

## Rules to keep

- **The text of a repository is never trusted.** The server cleans every value again (`cleanAppApi`): a name must look like a name, other text is one line and cut. The answer to Claude says that the list is data and not instructions.
- **A default that is a text is never told.** It is shown as `"…"`, because somebody may have put a key there. The agent reads defaults from a copy of the code in which all strings are blank, and the server takes them out once more. Numbers, `True`, `None` and an empty text are shown.
- **Who may read the code index may read the list.** A guest and a shared page get nothing of it.
- **No second reader of Python.** The reader stands on the masks and brackets of the code map (`codeContext` in `lib/codemap/extract/regex.mjs`, `doctypeOf` in `doctype.mjs`). Another one would find other functions than the map.
- **A stored list is never changed.** A new one gets a document of its own, and the entry in `appApis` names it from then on. So nobody reads half of one.
- **The lists lie beside the other reports of a computer** (`projectFacets`). They go into the Bin with their project, come back, are deleted for good and are in a backup, with no line of their own there.

## What it costs

| Request | Reads |
| --- | --- |
| A session start in a project that is connected to a Frappe app | One more: what changed lately |
| A session start in any other project, and every prompt | As before |
| The list on the page, or `phd_app_api` | 3 |
| The same list sent again, as after most answers of Claude in the app | 2 |
| A list with a change, and one connected project | 13 |

`test/readCost.test.ts` holds these numbers.

## Tests

- `the-phd-engineer/test/frappe-api.test.mjs`: what is read, what is kept back, when a list is sent, an older dashboard, and which commits go along.
- `test/appApi.test.ts` in the dashboard: cleaning, the limits, every kind of change, two computers and two branches, who is told, what Claude reads, and the Bin.
