# Stack support — how to stay current, and what to do when there is no skill

Every stack skill is dated. Treat its version facts as true only inside its review window; outside it, or for a stack with no skill, use the live sources below, in this order.

**Start here in any project:** run `phd skills which` in the project folder (add `--json` for a
machine-readable answer). It reads the manifests on this machine, sends nothing anywhere, and prints:

| It prints | What it means | What you do |
|---|---|---|
| **Read before writing code here** | A skill for this stack is on this machine. The path is the file to open. | Open that `SKILL.md`, then the one reference file you need (section 1). |
| **No guide file yet** | The stack table names a skill for this stack, and the skill has not been written yet, or is not in this copy of the package. | Follow the fallback protocol (section 2). |
| **No guide of its own** | The stack is recognised and has no skill planned. The line names the nearest skills. | Follow the fallback protocol; borrow from the nearest skills. |
| **Caution** | The project declares a version below a security floor, or a risky pairing. | Read section 3 before you touch the code. |

The same table, with every stack and every skill written so far, is
[`stack-skills.md`](stack-skills.md). That file is generated, and it exists once the first stack
skill has been written. The source of both is `stacks/registry.json`.

## 1. Is the skill current?

- Open `<family>/<skill>/references/versions.md`. Its front matter says `checked:` (the date its
  versions were read from the official registries) and `review-days:` (how long to trust that date).
- **Inside the window, and the project's major version matches:** use the skill.
- **Outside the window, a different major, or the skill disagrees with what you see in the code:**
  check the package's page on its official registry and the official changelog first. The live
  docs win. Write in the log what you checked and the date.
- A version written as `verify` in that file was not pinned on purpose: look it up every time.

## 2. No skill for this stack — the fallback protocol

1. **Pin the facts.** Read the manifest and the lockfile for the exact versions in use. Never
   assume "latest". `phd skills which` names the stack and its nearest skills.
2. **Go to the primary sources for that major.** The official docs, the release notes and the
   migration guide from the version in use to the current one, and the project's security
   advisories.
3. **Check advisories with the ecosystem's own tool:** `npm audit`, `pip-audit`, `cargo audit`,
   `govulncheck`, `bundle exec bundler-audit`, `composer audit`,
   `dotnet list package --vulnerable`, and OSV-Scanner for the rest.
4. **Follow the project's own precedent.** Its existing code is the specification (see
   "Consistency is not negotiable" in `SKILL.md`).
5. **Borrow from the nearest skill** the stack table names (for example Astro: html, css,
   javascript; Remix: react; Kotlin Multiplatform: kotlin-android), and from this skill's craft and
   the two books.
6. **Say what you relied on.** In the log: "No bundled skill for X <version>; used <URLs> as of
   <date>." Never present a remembered API as current.
7. **If the stack keeps coming back, propose a skill:** a card "Add stack skill <x>", written from
   [`stack-skill-template.md`](stack-skill-template.md), plus one row in `stacks/registry.json`.
   `stacks/README.md` has the steps.

## 3. Security floors

A row of the stack table may carry advisory floors: the lowest patched release of a package for
each major (for example, the lowest patched Next.js 16). `phd skills which` prints a caution when a
project declares a lower version. A floor carries the date it was checked. More than 30 days after
that date, re-check the project's advisory page before you quote the floor: a newer advisory may
have raised it.

A caution names what was declared in the manifest. The installed version can differ, so read the
lockfile before you tell anyone their project is exposed.

## 4. The Claude API

For architecture, key handling and reliability, read the `llm-api-integration` skill when it is
present. For model ids, parameters and SDK signatures, use Claude Code's built-in `/claude-api`
skill or the live Anthropic docs. Never write a model id from memory. A key lives on a server, in a
secret manager: never in a client app, never in the repository, never in the chat.
