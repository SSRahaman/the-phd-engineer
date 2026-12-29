# scripts/

Maintenance scripts for the package itself. None of them is part of the `phd` command line.

| File | What it does |
|---|---|
| `sync-skills.mjs` | Copies the **mirrored** skill families (`devops/`, `programming/`, `databases/`) from `~/.claude/skills` into this package, fits each copy's description to Claude's limits, and writes one router per family under `references/`. It also writes the routers of the families **written here** (`stacks/`, `frappe/`) from the package's own folders, and `--check` says whether the package agrees with itself. |
| `description-edits.mjs` | Hand edits to the descriptions of mirrored skills, applied by the sync to the bundled copies only. |
| `vendor-design-skills.mjs` | Copies the UI/UX Pro Max skill set from a checkout of its upstream repository into `design/`. |
| `read_book.sh` | Pulls text from the two reference books by printed page number. |

## The skills sync, and what it may touch

| Command | What it does |
|---|---|
| `npm run sync-skills` | Refreshes every mirrored family from `~/.claude/skills` |
| `node scripts/sync-skills.mjs --family devops` | Refreshes only one family |
| `node scripts/sync-skills.mjs --from-package` | Copies nothing. It writes the routers again from the bundled folders |
| `node scripts/sync-skills.mjs --family stacks` | Writes only the router of one family written here. It needs no `~/.claude/skills` |
| `npm run check-skills` | Writes nothing. It says whether every router and marker is in step |

Exit code: `0` done, `1` this machine has no `~/.claude/skills` (or `--check` found a problem),
`2` refused and nothing changed.

The sync also runs unattended: `bin/postinstall.mjs` starts it on every `npm install` on a machine
that has a skills folder, and so does `phd setup --refresh-families`. So its rules are strict.

- **It plans first.** Every reason to refuse is found across all families before anything changes.
  A refused run changes nothing at all.
- **It writes only into a mirrored family's own folder.** The folders this package owns are listed
  in `skills.manifest.json` (`stacks/`, `frappe/`, `design/`). The sync never writes there.
- **It removes only what it wrote.** Each mirrored folder holds a record, `.mirrored.json`, of the
  folders the sync copied in. It removes a folder only when it is about to copy it again, or when
  the record names it and the skill is no longer installed. A folder nobody recorded is left alone
  and reported.
- **It never touches a skill written here.** A folder that holds an `.authored` file, or that the
  manifest lists under `authoredInMirrored`, is kept. If an installed skill has the same name as one
  written here, the run stops: `name collision: … Rename one.`
- **A transferred name** (`transferred` in the manifest) is skipped, and its old recorded copy is
  removed, only once the replacement's `SKILL.md` exists.
- **A copy that `phd setup` itself installed** (it carries `.phd-bundled`, or its name is in
  `installTopLevel`) is never mirrored back in.
- **Links are never followed.** A family folder that is a link stops the run. A recorded child that
  is a link is unlinked.
- **An argument it does not know stops it.** A mistyped flag must not fall through to a real run.
- **Your originals are only read.** Nothing under `~/.claude/skills` is ever changed.

## Routers

Every router under `references/` is generated, except the design one, which
`vendor-design-skills.mjs` writes with the vendored copy. Do not edit a router by hand:
`test/sync-skills.test.mjs` fails when a committed router differs from what the sync writes.

| Family | Its router is made from | Carries a date |
|---|---|---|
| mirrored (`devops`, `programming`, `databases`) | the bundled copies in the family's folder | yes, the day of the sync |
| written here (`stacks`, `frappe`) | the family's own folders and `stacks/registry.json` | no |

A router of a family written here:

- opens with **"Which skill for which stack"** (the `stacks` family only): one row per stack of the
  registry, its skills in reading order, and the nearest skills to use while its own are not
  written. A skill that has no folder in the package yet is marked _not written yet_;
- groups its skills as `stacks/registry.json` groups them. A skill the registry does not list comes
  last, under "More";
- says that this package is the source of truth, where a mirrored router says to prefer the copy
  on the machine;
- is **not written at all** while the family has no skill, or while the registry does not validate.
  A broken registry stops the whole run before anything changes;
- is written only to a real file. A link or a folder in its place stops the run.

The programming router ends its introduction with links to the routers written here, and only to
the ones that exist. So after the first guide of a family is written, run the sync once with
`--from-package`: it writes the new router first and the link after it.

## `--check`

`node scripts/sync-skills.mjs --check` writes nothing and needs no `~/.claude/skills`. It exits `1`
and names each problem when:

- `skills.manifest.json` and the folders disagree (a skill written here with no `.authored` file,
  a folder with no `SKILL.md`, a family with skills and no router, and the other rules of
  `lib/skillsManifest.mjs`);
- a router of a family written here differs from what the sync would write now, or is left behind
  by a family that has no skill;
- the design router is missing;
- `stacks/registry.json` cannot be read while a family written here has a skill.

It does not look at the mirrored routers: what they should say depends on the machine's skills
folder. `test/sync-skills.test.mjs` compares the committed ones with a `--from-package` run instead.

## Testing it

No test runs the real script. `test/helpers/syncPkg.mjs` copies it into a temp package and runs
that copy with a made-up home folder, so a mistake in the script or in a test can only change the
temp copy.
