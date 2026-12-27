# `src/lib/docs/` — cloud docs and the `.claude` folders

**What this folder is.** A project's documentation lives in the dashboard, not in git: a tree of files
(Markdown, `.docx`, `.pdf`, images) per project, with versions, search and a bin. The same tree holds
each scope's `.claude` folder (`CLAUDE.md`, `memory/`, `skills/`), which `phd` mirrors into the
repository. A **scope** is the project root (`""`, shown as "Whole project") or one confirmed
sub-project ("part") such as `frontend/`.

What stays in the repository and never comes here: code, config, tests, `.claude/settings.json`,
`.mcp.json`, `.phd.json`, and the short component docs a new developer needs on clone — every folder's
`README.md` and a `<name>.md` beside a non-trivial code file (like this file). Only bulky documentation
moves to the cloud: guides, ADRs, design notes, research, `.docx` / `.pdf`, screenshots.

The full design is the build spec (SPEC §2 to §6); this README is the map.

## Files

| File | What it does | Who imports it |
|------|--------------|----------------|
| `contract.ts` | **The contract.** Types of every request and answer (`DocNode`, `DocVersion`, `WriteResult`, `Manifest`, `Part`, `DocsPolicy`, …), every error code with its HTTP status and a plain message (`DocError`), every limit (`LIMITS`), the `.claude` shape helpers (`isManagedClaudePath`, `isGenerated`, `isProtected`, `holdsProtected`, `scopeOf`), the generated skill path, the reserved skill names, and the managed-block markers. Imports nothing. | `paths.ts`, `pageTree.ts`, `links.ts`; the tests |
| `paths.ts` | `cleanDocPath(input, {folder?, scopes?})` — turns any input into a clean docs path or throws `DocError(400, bad_path / reserved / claude_path)`. `checkDocPath` is the same without the throw. Small helpers: `parentOf`, `ancestorsOf`, `isWithin`. | `pageTree.ts`, `projectSync.ts`; `lib/fileName.ts`; the tests |
| `pageTree.ts` | Documentation pages as the folders they are kept in: `buildPageTree`, reading order, folder names in plain words, `findPages`, `firstPage`. Pure, no React. Imports only `contract.ts` and `paths.ts`. | `DocPageList.tsx`, `DocsTab.tsx`, `SharedReader.tsx`; `lib/sharing.ts` for `pagePath`; `test/docsPageTree.test.ts` |
| `links.ts` | Links between documentation pages: `linksBetween` finds the page a relative link leads to among the pages the reader was given, `headingSlug` names a heading the way GitHub does. Pure, imports only `contract.ts`. | `PageText.tsx`, `MarkdownViewer.tsx`; `images.ts` for `pathFrom`; `test/docsLinks.test.ts` |
| `projectSync.ts` | What `phd docs sync` and the page agree on: which files are pages or pictures (`parseFile`), a page's path and id (`docPath`, `fileId`, `pathTaken`), the list with its fingerprints (`manifest`), and removing a page that nobody changed meanwhile (`removePage`). Server only. | the routes `projects/[id]/docs/sync` and `docs/[id]`; `lib/projectContext.ts`, `download.ts`; `test/projectSync.test.ts` |
| `download.ts` | The pages of one choice (`selected`, `docsFor`, `withText`), their pictures and pasted files, and all of it as one ZIP. Server only. | the route `projects/[id]/docs/download`; `lib/sharing.ts` for a guest |
| `images.ts` | `rewriteScreenshots` gives each picture of a page the address this reader may open. Only a picture of the same documentation counts. Imports only `links.ts`. | `DocsTab.tsx`; `lib/sharing.ts`, `download.ts` |
| `rules.ts` | The sentences that tell Claude to keep both documentations current. | `lib/standingRules.ts`, `agentBriefing.ts`, `projectContext.ts`, `promptTemplate.ts`, `mcp/rpc.ts`; `api/mcp/tools.ts` |
| `README.md` | this map | — |

**Not built yet:** the `.claude` folder of each scope, versions and memory as files. `contract.ts` and
`paths.ts` are the first part of that design ([cloud-docs.md](../../../docs/designs/cloud-docs.md) §14), so they
hold rules that nothing uses today. Add each new file to the table above when it lands.

## The shared test vectors

| File | Covers | Run by |
|------|--------|--------|
| `test/fixtures/docs-paths.json` | every path rule (SPEC §2.3), NFC/NFD pairs, the Turkish I, case collisions, and the `.claude` shapes with nested and read-only parts | `test/docsPaths.test.ts`; the agent's `test/claudeSync.test.mjs` (it keeps its own copy of the `.claude` rules in `lib/claudePaths.mjs`) |
| `test/fixtures/claude-content.json` | the content rules for `.claude` files (SPEC §4.4): text only, sizes, `SKILL.md` front matter, inline shell, `@` imports, credentials | nothing yet, it waits for the content rules; `test/docsPaths.test.ts` checks that the file is well formed |

Credential-shaped values in `claude-content.json` are fake and stored in pieces (the test joins them),
so no secret scanner flags the file. Non-ASCII characters in both files are written as `\uXXXX`, so an
editor can never silently change an NFD name into NFC or hide an invisible character.

## Rules

- **RULE: the contract is frozen.** The backend, the UI and the agent are built against it at the same
  time. Change it only when all three agree; adding an optional field is the one change that needs no
  meeting. A change to a `.claude` rule also needs the agent's `lib/claudePaths.mjs` and the vectors.
- **RESTRICTION: `contract.ts` imports nothing, and `paths.ts` imports only `contract.ts`.** A client
  component loads them, and the agent copies the `.claude` rules line for line. Anything that needs
  crypto, a store or the network goes in another module. A test enforces this.
- **RULE: every path from outside is cleaned first** — `path`, `from`, `to`, `under` — with
  `cleanDocPath`, before it reaches a row id, an object key or a log line. Pass `scopes` for a WRITE
  target only: a removed part's `.claude` files must stay readable and deletable, while writes to them
  are refused until the part is confirmed again.
- **RULE: the root scope is `""`.** `scopeOf` returns `""` for the root and `null` for "not in any
  `.claude`", so always test it with `!== null`.
- **RULE: sizes are decimal** (1 MB = 1,000,000 bytes), the same unit as the request body limits in
  `lib/auth/policy.ts`. A test checks that the upload cap equals `MAX_UPLOAD_BODY`.
- **WHY names may not contain invisible characters** (stricter than SPEC §2.3, on purpose): a name is
  shown to people and to Claude. Direction overrides disguise an extension, zero-width characters make
  `.git` look-alikes (and on a macOS HFS+ disk, real `.git` names), and tag characters hide text from a
  person while a model still reads it. The cost: a zero-width joiner cannot be used in a name.
- **WHY `_conflicts/` is exempt from the `.claude` shape rule:** when the same `.claude` file changed in
  two places, `phd` uploads the local copy to `_conflicts/<path>.<device>-<time>`. That copy is an
  ordinary doc for a person to compare; it is never mirrored back into a checkout.
- **WHY a folder that holds a `.claude` folder cannot be deleted whole (`holdsProtected`):** otherwise
  "never delete a `.claude` folder" could be side-stepped by deleting its parent.
