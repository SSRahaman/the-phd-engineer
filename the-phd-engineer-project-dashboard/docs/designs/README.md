# Designs for the work in progress

Each file is a reviewed design for something in `../../ROADMAP.md`. Some are built or being
built (the State column); the rest are not built yet. A build follows the design's "Build groups"
section, and each design's "Critic notes" or "Verifier notes" at the end override its body.

| File | What it designs | State |
|---|---|---|
| `cloud-docs.md`, `cloud-docs-amendments.md` | Docs kept in the dashboard, with a `.claude` folder per project and sub-project; the SOP in cloud sessions; component `.md` files beside the code (amendment A1) | Not built |
| `stacks.md` | Native guides for every stack, plus the Claude API; the stack registry (already built) | The registry is built; the guides are not |
| `code-map.md`, `code-map-spike.md` | The code reference map: parsing, ranking, the six lookup tools, and the test run on this code | Not built |
| `deploy-ci-git.md` | Deploys to Google Cloud, AWS, Utho and bare metal; CI/CD; git authentication | Not built |
| `drive-backup.md` | The daily encrypted backup to Google Drive | The archive is built, as a file the owner downloads (ADR-021). The daily copy to Google Drive and the restore are not |
| `client-first.md` | Whether each computer should keep a copy and sync later: the answer for the pages, for `phd` and for Claude's tools, and the order of the steps that help | Checked, nothing built |
| `local-data.md` | SQLite and PostgreSQL stores, and the S3 file store, for self-hosting | The S3 file store, both SQLite stores (rows and documents) and the setting that selects them (`PHD_DB_BACKEND=sqlite`) are built; PostgreSQL, the backup script and the self-check extras are not |
| `macmini-remote.md` | The dashboard hosted on a Mac mini and watched from a phone: what public projects do, private network or public name, the machine view, the build plan | Steps 1 to 5 of 6 are built: the dashboard can run on a local SQLite file, `src/lib/host/` reads the machine's figures, `GET /api/host` serves them to a signed-in admin (never to a token, and only where sign-in is required), and `/machine` shows them, phone first. Not seen in a browser and not run on a Mac. The Mac kit and its guide are not |
| `macmini.md` | The one-command Mac mini setup on your own domain, without Docker | Not built |
| `skills-library.md` | The skills library: big skills kept in the bucket, read by Claude on demand, published by a person in one click | Built (see ROADMAP, "Skills library") |
| `services.md` | One product with several services, and a bench with several apps: one command that links them all, one table with their GitHub accounts, and the Git account of each folder | Being built (27 Dec 2026) |
| `search.md` | One search across the workspace: the command palette on Ctrl K, `GET /api/search`, and Claude's `phd_search` | In progress: the matching and ranking rules are built (`src/lib/search/`) |
| `macmini-prototype/` | Removed on 19 Dec 2026: it became `deploy/macmini/` (see that folder's README) | Built |

The strings that look like token prefixes in these files (for example `ghp_`) are the patterns the
designs teach the code to block. The AWS key in `deploy-ci-git.md` is AWS's own published example.
