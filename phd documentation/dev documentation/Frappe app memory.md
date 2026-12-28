# Claude memory on a Frappe bench

On a Frappe bench, `apps/<app>/.claude` holds in-depth memory of one app and the bench’s own `.claude` holds what all apps share. The dashboard states the rule, the `phd` agent says what is missing on a computer, and Claude writes the notes.

## Who does what

| Part | Where | What it does |
| --- | --- | --- |
| The rule | `src/lib/standingRules.ts` in the dashboard, `benchRule` | Says where memory lives, when to read it, how to create it and what to cover. It names the app somebody works in, and the project app in the bench folder |
| The reminder | `benchReminder` in the same file | One line in the digest that comes with every prompt. It names the same app, and says that the path begins at the bench: a session can run in the folder of the app itself. It stays this short, because it gives way to the steps of the SOP. How to create the folder is in the rule |
| The check | `lib/benchMemory.mjs` in the agent, `missingMemory` | Looks for `.claude/memory/MEMORY.md` in the app and in the bench at session start and on `phd link` |
| The notes | Claude, in the session | Reads the code, writes the memory and commits it in the app’s repository |

**Set as project app** changes only the project record. The next brief in the bench folder names the new app, and `sopHashOf` covers the rule, so each computer rewrites `.phd/SOP.md` at its next session, link or context sync.

## Which app the rule names

| Where the session is | What Claude is told |
| --- | --- |
| In `apps/hr_tools`, also when an older `phd link` left a `.phd.json` there that names the project of the bench, and in a second working copy of it (`git worktree`) in `apps/hr_fix` (`benchScope` in `lib/project.mjs`) | The memory of `hr_tools` |
| In the bench folder, with a project app | The memory of the project app |
| In the bench folder, without one | `apps/<app>/.claude`, and no name |
| In an app that is a project of its own | The memory of that app |
| In a stock app that the dashboard knows by name (`isCoreApp`) | `apps/<app>/.claude`, and no name |
| At a prompt in a clone outside a bench, or of an older `phd` that does not say where it is | `apps/<app>/.claude`, and no name |

`phd` says it with each prompt: the name of the app whose folder this is, or `null` where the project app counts. In a clone outside a bench it leaves `app` out, because the clone can be of any app. Up to 0.3.6 it also left `null` out. That was also so in an app with a leftover `.phd.json`, so the dashboard cannot take silence for the bench folder.

Until #card1658 it was always the project app. Every prompt in `apps/hr_tools` then said to keep the memory in `apps/sales_app/.claude`. A caller that knows the app hands it to `benchRule`, `benchReminder`, `standingRules` or `withStandingRules`: the brief, the digest, the project context, the copied briefing, the prompts, and the **SOP** and **Prompt** tabs with the app that is chosen there. `sopFile` and `sopHashOf` never do, because one file serves all apps.

## Reasons to keep

- **The rule is not an SOP step.** Seeding never overwrites an SOP, so a step would reach new projects only. `standingRules` adds the documentation rule and this one to the brief, `.phd/SOP.md`, the standing prompt and the project context of every project. Add a rule for everyone there and nowhere else.
- **`phd` creates no folder.** Each app is its own Git repository. `bench update` stops on any uncommitted file in one ([`bench/app.py`](https://github.com/frappe/bench/blob/develop/bench/app.py)). A starter file on two computers would also make `git pull` fail on the second.
- **The check is on the index file, not the folder.** Claude Code creates `.claude/settings.local.json` in a folder where someone allows a command. That is a `.claude` folder with no memory in it.
- **A stock app is never named.** `isStockApp` looks at the Git remotes first and the name second. It follows a `.git` file, so a submodule or a worktree is recognised too.
- **The rule says to read `MEMORY.md`.** From the bench folder, Claude Code loads an app’s own `CLAUDE.md` only after it opens a file in that app ([memory](https://code.claude.com/docs/en/memory)). The rule does not wait for that.

## The SOP inside an app

An app can add SOP steps of its own. `sopInForce` (`src/lib/projectSop.ts`) returns the bench's steps first, then the app's, and lists a copied step once. The brief, the reminder with each prompt, the copied briefing, the project context and `phd_list_sop` all use it.

- **`.phd/SOP.md` holds the bench's steps only.** It is one file at the bench root, and every app reads it. If a session in one app wrote that app's view, the next session elsewhere would follow the wrong steps.
- **A failed read is an error.** An empty list would say that the project has no SOP, and `phd` would write that over the file.
- **The agent sends the app with each prompt from version 0.3.3.** An older agent gets the bench's steps in the reminder. It gets all steps when a session starts.
- **The SOP tab edits one scope at a time.** It reads `/api/projects/ID/sop?app=APP`. Add `&all=1` to get the steps in force.

## The dashboard's memory inside an app

A note in **Knowledge → Memory** belongs to the bench or to one app. `memoryInForce` (`src/lib/projectMemory.ts`) returns the app's notes and the bench's. The brief, the project context, the prompt's note count and `phd_list_memory` use it, with the app's notes first.

- **The brief shows up to twelve notes, and four places are kept for the bench's.** Without that, an app with many notes would hide what holds for every app. When long steps, feedback and cards leave little room, the app's older notes give way first, then the bench's. The app's newest note goes last of all, and a line at the end says how many notes were left out. The labels **For APP only** and **For the whole bench** appear when both kinds are listed.
- **The Memory tab edits one scope at a time.** It reads `/api/projects/ID/memory?app=APP`. Add `&all=1` to get both.
- **The snapshot that `phd context show` reads keeps them apart.** The bench's notes are at its top level and each app lists only its own, so nothing is stored twice.

## A project that is one app

A project can be one Frappe app: somebody chose `phd link --create` in the folder of that app, and no computer has reported a bench for it. There the name of the app and the project itself are one place. `textScope` (`src/lib/appScope.ts`) decides that, and every reader of steps, notes, plans, assets and saved prompts asks there. `scopeOf` is the same for a route, which has the project's id only.

- **Both names are read as one.** The pages store what a person writes under the app. A session in that folder names no app, and Claude's own notes carry none. Until #card1666 Claude never heard of the person's rules, and the pages hid what Claude had noted.
- **`.phd/SOP.md` holds every step.** No other app reads that file.
- **Of two saved prompts the later one counts,** and that is the one an edit changes. **Reset to generated** removes both.
- **A report that cannot be read is an error.** A bench taken for one app would write that app's steps into the file that all its apps read.
- **Cards and Docs stay as they are.** A card says its app itself. A share of the docs covers one scope, so joining two would show a guest more than the person shared.
- **When a computer reports a bench later,** each text belongs to its app or to the bench again, by the name it carries.

## Limits

- The digest holds 900 characters. The reminder is left out when it would shorten the SOP steps below 40 characters each or push out new feedback. `.phd/SOP.md` still holds the whole rule.
- A bench and an app with many steps share that room. Each step keeps at least its first words. If even those do not fit, the digest ends with the numbers of the steps to read with `phd_list_sop`.
- A hook may add 10,000 characters. The brief is cut to make room for the note, never the other way round.
- A computer with an older agent gets the rule and the reminder, without the note about what is missing. The note is also left out when the brief does not carry the rule, for example when **Built on** does not name Frappe.
- An app linked as its own project is checked alone. The bench around it is outside the linked folder.

## Check a change

```sh
cd the-phd-engineer-project-dashboard && node --no-warnings --import ./test/resolve-ts.mjs --test test/standingRules.test.ts test/oneApp.test.ts
cd ../the-phd-engineer && node --test test/bench-memory.test.mjs
```
