# scripts/

Maintenance scripts for the package itself. None of them is part of the `phd` command line.

| File | What it does |
|---|---|
| `sync-skills.mjs` | Copies the **mirrored** skill families (`devops/`, `programming/`, `databases/`) from `~/.claude/skills` into this package, fits each copy's description to Claude's limits, and writes one router per family under `references/`. |
| `description-edits.mjs` | Hand edits to the descriptions of mirrored skills, applied by the sync to the bundled copies only. |
| `vendor-design-skills.mjs` | Copies the UI/UX Pro Max skill set from a checkout of its upstream repository into `design/`. |
| `read_book.sh` | Pulls text from the two reference books by printed page number. |

## The skills sync, and what it may touch

```sh
npm run sync-skills                              # refresh every mirrored family from ~/.claude/skills
node scripts/sync-skills.mjs --family devops     # only one family
node scripts/sync-skills.mjs --from-package      # copy nothing: regenerate the routers from the bundled folders
```

Exit code: `0` done, `1` this machine has no `~/.claude/skills`, `2` refused and nothing changed.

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

The routers of the mirrored families are generated. Do not edit them by hand:
`test/sync-skills.test.mjs` fails when a committed router differs from what the sync writes.
Routers for the owned families are not generated yet.

## Testing it

No test runs the real script. `test/helpers/syncPkg.mjs` copies it into a temp package and runs
that copy with a made-up home folder, so a mistake in the script or in a test can only change the
temp copy.
