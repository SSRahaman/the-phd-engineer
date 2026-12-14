# Where `design/` comes from

The seven skills in this folder are a filtered copy of **UI/UX Pro Max**
(https://github.com/nextlevelbuilder/ui-ux-pro-max-skill), taken from its `.claude/skills/`
folder. `VENDORED.json` beside this file records the exact commit, the upstream version, the
date, every file copied with its sha256, and every path left out.

| | |
|---|---|
| Upstream | nextlevelbuilder/ui-ux-pro-max-skill |
| Commit | `dc798091282c826f85948d65968ac75492e62b9d` |
| Version | 2.15.0 |
| Copied | 2026-12-14 |
| Skills | ui-ux-pro-max, design-system, ui-styling, design, brand, banner-design, slides |

## Licences

- The project is MIT, copyright (c) 2024 Next Level Builder: [`LICENSE.ui-ux-pro-max`](LICENSE.ui-ux-pro-max).
- `ui-styling/` carries its own Apache License 2.0: [`ui-styling/LICENSE.txt`](ui-styling/LICENSE.txt).
- The fonts in `ui-styling/canvas-fonts/` are under the SIL Open Font License; each font's
  `*-OFL.txt` sits next to it.

Keep these files with the copy. Do not edit the vendored skills in place: a refresh overwrites
them. Put PhD Engineer guidance about them in [`../references/design-skills.md`](../references/design-skills.md).

## What is left out

Only what a skill needs at run time is copied: instructions (`.md`), data (`.csv`, `.json`),
helper scripts (`.py`, `.cjs`), fonts and licence texts. Left out: the upstream test suites
(`scripts/tests/`), coverage files, caches, symbolic links, `.env` files, and any file type not
on that list. The exact list for this copy is `skipped` in `VENDORED.json`.

## How to refresh

```bash
git clone --depth 1 https://github.com/nextlevelbuilder/ui-ux-pro-max-skill /tmp/uupm
node scripts/vendor-design-skills.mjs /tmp/uupm
git diff --stat design/
```

Then read the diff before committing: the upstream is third-party code that Claude may run on
a user's machine. Look in particular at any new or changed script that reads environment
variables, `.env` files or the network. Update the table above with the new commit, version
and date.

The script only reads the checkout. It does not run git, Python or npm there, never follows a
symbolic link, and replaces only the seven skill folders, so this file and `README.md` survive.
