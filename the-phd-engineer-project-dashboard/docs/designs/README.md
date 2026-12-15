# Designs for the work in progress

Each file is a reviewed design for something listed under "In progress" in `../../ROADMAP.md`.
None of it is built yet. A build follows the design's "Build groups" section, and each design's
"Critic notes" or "Verifier notes" at the end override its body.

| File | What it designs |
|---|---|
| `cloud-docs.md`, `cloud-docs-amendments.md` | Docs kept in the dashboard, with a `.claude` folder per project and sub-project; the SOP in cloud sessions; component `.md` files beside the code (amendment A1) |
| `stacks.md` | Native guides for every stack, plus the Claude API; the stack registry (already built) |
| `code-map.md`, `code-map-spike.md` | The code reference map: parsing, ranking, the six lookup tools, and the test run on this code |
| `deploy-ci-git.md` | Deploys to Google Cloud, AWS, Utho and bare metal; CI/CD; git authentication |
| `drive-backup.md` | The daily encrypted backup to Google Drive |
| `local-data.md` | SQLite and PostgreSQL stores, and the S3 file store, for self-hosting |
| `macmini.md` | The one-command Mac mini setup on your own domain, without Docker |
| `skills-library.md` | The skills library: big skills kept in the bucket, read by Claude on demand, published by a person in one click. Its contract is built (`src/lib/skills/contract.ts`) |
| `macmini-prototype/` | The prototype of `deploy/macmini/` (setup script, launchd jobs, Linux test harness). Not yet wired into the app |

The strings that look like token prefixes in these files (for example `ghp_`) are the patterns the
designs teach the code to block. The AWS key in `deploy-ci-git.md` is AWS's own published example.
