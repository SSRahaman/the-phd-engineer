# A Frappe project that stays up to date, and a mobile app in front of it

**State:** built on 28 Dec 2026 (#card1668 to #card1671), on top of `services.md`. This is the plan as it was. What was built, with its reasons, is in the developer
pages `Linking a folder.md` and `What a Frappe app offers.md`. Two wishes that came later belong to it: a service that is added later (#card1715) and `phd unlink` (#card1716).

The owner asked for two things:

1. "make sure the existing frappe project auto manage if any update coms from phd end": a Frappe project that is linked already adapts by itself.
2. "suppose i have mobile app which back end is frappe custome app, so plan as per this": a phone app, and behind it one app of a bench.

## What came by itself before, and what did not

| What | When it arrives |
|---|---|
| SOP, standing rules, memory, notes on cards | At each start of a session, and after a compaction |
| Pages of the documentation | At the start and after each answer |
| Published skills | At the start of a session |
| The state of Git of each app | After an answer, once a minute at most |
| **Apps, versions, branches and sites of a bench** | **Only after `phd index` or `phd link --all`** |
| **The code index** | **Only after `phd index` or `phd link --all`** |
| **Open passwords, a left-over `.phd.json` in an app** | **Only `phd link --all` looks** |
| `phd` itself | By hand, from **Connect**. The owner's rule: no update is installed from outside, and no background sync is switched on by a release |

The bold lines are the gap. A release of the dashboard needs nothing from an existing project: a rule that every project follows belongs into `src/lib/standingRules.ts`
and reaches all of them at the next start of a session, and a new column is made when the server starts.

## 1. A bench reports itself (agent, #card1668)

New module `lib/upkeep.mjs`. It answers "does the dashboard know this folder as it is, and as this `phd` reads it?" and sends what is missing.

- **What is compared:** what `scanBench` reads (names, versions, branches, addresses, folders of the apps, sites), as one hash, and the version of `phd` that sent it last.
  Both lie in `state.json`, which is a cache: without it everything is sent once more.
- **What is sent:** the list of the bench when the hash differs. The code index as well when `phd` is another version than last time, or when an own app came or
  went. For a folder that is no bench: the code index after an update of `phd`, if it was sent from here before.
- **When:** in the worker that the hooks start already, at the start of a session and after an answer (together with the state of Git), and at the end of `phd setup --update`,
  which the command on **Connect** runs. There every linked folder gets one line. `phd index`, `phd link` and `phd link --all` leave the same marks, so nothing goes up twice.
- >>> RULE: no timer, no new process that stays, nothing that starts background sync. Nothing is sent when nothing changed.
- >>> RULE: it never holds up a session. The hook only starts the worker. An index that did not get through is tried again after a day, or by hand.

**What only a person decides** is said, never done: passwords that lie in the repository of the bench, a `.gitignore` that lets them in, a `.phd.json` in an app
that is left over. One line with the command (`phd link --all`): in `phd doctor`, in `phd status`, at the end of `phd setup --update`, and at the start of a session once a day.

## 2. One command for a product with a bench in it (agent, #card1669)

Today `phd link --all` in the folder of a product leaves a bench out: "Run phd link --all in it first, then here again".

- A bench below the folder is a service like the others. Its line says that it is a bench and names the own apps. One question covers everything.
- What happens to the bench is what its own run does, with the same code: first the `.gitignore` that lets in nothing but the files of PhD Engineer, then the repository, the project,
  the link, the state of Git and the index.
- With one own app, that app is the project app. With several, the question names them, and Return leaves the whole bench.
- When the projects are connected, the group remembers the app (`groupAppRef`), so the table, the brief and the prompt of the mobile app name the folder of that app and not the bench.
- A bench somewhere else on the computer is connected in the dashboard: **Overview → Connect a project**. That exists.

## 3. What a Frappe app offers (agent and dashboard, #card1670)

### What is read

`phd` reads the own apps of a bench (never a stock app, never a site, never the database), and a Frappe app that is linked without a bench:

- **Functions:** each function with `@frappe.whitelist()` at the top level of a module: its address (`shop_api.api.orders.create_order`), its arguments with type and default, who may call it (`allow_guest`),
  which HTTP methods, the first line of its description, file and line. A default that is a text is shown as `"…"`: somebody may have put a key there.
- **DocTypes:** name, module, whether it is a single one or a table inside another, and its fields: name, type, what it points to, required.
- Limits for each app: 300 functions, 200 DocTypes, 80 fields each. What is left out is counted and said.

### Where it goes

One document for each app beside the other reports of a computer (`projectFacets`). The report of the bench only holds the two numbers. So no page and no brief that
exists today reads more than before.

- **Code → Frappe** shows it for each own app: functions with their arguments and an address to copy, DocTypes with their fields.
- **For Claude:** `phd_app_api` answers as text, for a project and an app, with a word to look for. The brief of a connected project names it in one line. It also works when the bench is on another computer.

### When it changes

The new list is compared with the last one **of the same branch**, so two people on two branches do not send each other messages. Then each connected project gets one entry in its log: what is new, what
changed (with the argument), what is gone. The brief shows the newest entries, so Claude in the mobile app hears of it at its next start. The first list of an app is no change.

### The rule for both sides

A phone keeps an old version of an app for weeks. So in an app of a bench that others are connected to, the brief says: add, do not rename or remove, and say it when something must go. In the connected project it says: read what
is there before you call it, and never put an API secret into the app.

## 4. The guide (#card1671)

A section of the Guide and a user page, "A mobile app with a Frappe app behind it", with pictures, tried on a real bench: the folders, linking, connecting, how a phone or an emulator reaches the bench on this computer,
how a person signs in, one change on both sides, and which side goes live first.

## Not in this plan

- `phd` starts no bench, calls no function and reads no data of a site.
- No code for the phone is written or generated by `phd`. That is Claude's work in the project of the app.
- No update of `phd` without the person.

## Build groups

| Part | Cards | Where |
|---|---|---|
| F | #card1668, #card1669 | the agent |
| A | #card1670 | the agent's index, the dashboard, the MCP server |
| G | #card1671 | the Guide and the user pages, after F and A |
