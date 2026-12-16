# Stack skill template — the files every stack skill starts from

Copy the three blocks below into a new folder, `stacks/<name>/`, and fill them in. `stacks/README.md` has the full steps, and [`stacks.md`](stacks.md) says how a finished skill is used.

**Before you write a word:**

1. Add the skill to `stacks/registry.json`: name it in the stack's `skills` list and give it an
   entry in the `skills` map at the bottom (`label`, `family`, `group`, `purpose`).
2. Create the folder and an empty file named `.authored` in it. The marker says the skill is
   written here, so the skills sync never replaces or deletes it.
3. Read every version you are about to write from the official registry **today**. A version you
   remember is a guess. If you cannot check one, write `verify` in its place.

**Fill in every `«…»`.** The marks are chosen because no programming language uses them, so one
left behind is always a mistake: the catalogue test (`test/skills-catalogue.test.mjs`) fails a
skill that still holds one. The four that repeat:

| Placeholder | Write |
|---|---|
| `«name»` | The folder name: 2–64 lowercase letters, digits and hyphens, starting with a letter. |
| `«Label»` | The stack's name as people write it, exactly as the registry's `label` has it. |
| `«date»` | The day you read the versions from the registries, as `YYYY-MM-DD`. |
| `«review-days»` | How many days to trust that date: 45, or 30 for a stack with frequent security releases, or 90 for one that moves slowly (the catalogue test names the exceptions). |

## Block 1 — `SKILL.md`

Aim for 150–250 lines. The description is what Claude reads to decide whether to open the skill,
so it carries the trigger words; it must be 200–1,024 characters, in the third person, with no
angle brackets, and it must name the stack in its first 250 characters.

````markdown
---
name: «name»
description: >-
  Covers «Label» as it is written today: «what it covers, with the trigger words — framework
  and package names, file names, commands, error phrases». Use whenever the project has
  «the manifest or files that mark this stack» or the user mentions «Label», even if they do not
  say best practice. «Why it beats memory: what changed recently, in one sentence.»
---

# «Label» — «a one-line promise»

> **Versions checked «date».** APIs and defaults in this stack move. Before you rely on a
> version, a default or an API shape from this skill, open
> [`references/versions.md`](references/versions.md). If it is more than «review-days» days old,
> or the project pins another major, check the official registry and the official changelog first.
> When this skill and the live docs disagree, the live docs win, and you say so in the log.

«Scope, in two or three sentences: what this skill covers, what it does not, and which sibling
skill takes over. A skill for something people see adds the line: Visual design decisions: consult
`ui-ux-pro-max`. The project's own design system, house components and tokens win over both.»

## The mental models that prevent the expensive bugs

1. «Four to seven numbered models. Each is one idea that, once held, prevents a class of bug.»

## The rules that matter most

1. «Eight to twelve numbered rules. Each one ends with its why: what goes wrong without it.»

## Workflow: «the most common change in this stack»

1. «Numbered steps. The last step is "Verify", with the exact commands to run.»

## Security checklist

- [ ] «The stack's top risks, as boxes to tick.»

## Testing

«The usual test tools for this ecosystem, and what to test first.»

## Reference files

- [`references/versions.md`](references/versions.md) — current versions, what changed, and how to
  re-check them.
- [`references/«topic».md`](references/«topic».md) — «the question this file answers».

## Scope note

«What is deliberately left out, and where to go for it.»
````

## Block 2 — `references/versions.md`

The lines between the two `---` are read by tools, so keep their shape exactly: `checked` and
`review-days`, then `packages` as `<ecosystem>:<name>: <version or verify>` (ecosystems: `npm`,
`pypi`, `crates`, `go`, `maven`, `gmaven`, `pub`, `nuget`, `packagist`, `rubygems`), `runtimes` as
free text, and `docs` as `https://` links only.

````markdown
---
checked: «date»
review-days: «review-days»
packages:
  «ecosystem»:«package»: «version»
runtimes:
  «runtime»: «version, or verify»
docs:
  - «https link to the official release notes»
---
# «Label» — current versions and what changed

«One sentence saying what this page holds, because the router quotes the first plain sentence.»

> **Checked «date».** Before you rely on a version, default or API below, check the official
> registry and the changelog linked at the end. Past «review-days» days, or when the project pins
> another major, treat this file as a lead, not a fact.

| Package | Registry | Version (checked «date») | Notes |
|---|---|---|---|
| «package» | «registry» | «version» | «what a reader must know about it» |

## What changed recently

«The changes since the previous major that break remembered habits.»

## Refresh protocol

1. «Where to read each version, and the command or page that shows it.»

## Sources of truth

- «https link to the official release notes»
````

## Block 3 — every other file in `references/`

One file per question, 80–250 lines. The second line is the blurb the router quotes, so make it one
plain sentence of at least 25 characters. The last section is the list of official pages the file
relied on.

````markdown
# «Label» — «the topic»

«One sentence saying which question this file answers.»

## «First topic»

«The answer, with the why.»

## Sources

- «https link to the official page»
````
