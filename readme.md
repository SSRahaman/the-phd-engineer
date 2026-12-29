# the-phd-engineer

Two packages that work as one:

| Folder | What it is |
|--------|------------|
| [`the-phd-engineer-project-dashboard/`](the-phd-engineer-project-dashboard) | The dashboard — the single source of truth for your projects and your work with Claude. Next.js on Google Cloud Run, Firestore, Cloud Storage. Start with its [START-HERE](the-phd-engineer-project-dashboard/START-HERE.md). |
| [`the-phd-engineer/`](the-phd-engineer) | The Claude skill, and `phd` — the small agent that connects each computer to the dashboard, keeps a project's SOP in front of Claude Code and syncs its sessions. See its [README](the-phd-engineer/README.md). |

New here? Read the **[plain-language guide](GUIDE.md)** first. It covers everything from setup to daily use.

## In short

1. **Put the dashboard online.** In Cloud Shell, or on a computer where `gcloud` is signed in, run this in the root of this
   repository:

   ```sh
   cd the-phd-engineer-project-dashboard && ./deploy/deploy.sh --project YOUR-PROJECT --region YOUR-REGION
   ```

2. **Connect each computer where you use Claude Code.** Open **Connect** in your dashboard there, and run its commands one after
   the other. A clone of this repository works too. In its root:

   ```sh
   npm install -g ./the-phd-engineer && phd login --url https://YOUR-DASHBOARD && phd setup
   ```

3. **Link each project.** Run `phd link` in its folder.

Done trying it on a Mac? `bash clean-mac.sh` shows everything this project added there (packages,
builds, test leftovers, test data, the `phd` command) and asks before removing it. It backs up
your databases first, into `~/PhDEngineer-backups`, and never uninstalls, changes or downgrades a
program you have (Node.js, Homebrew, git and the rest stay as they are). `--dry-run` only shows.
Section 9 of the [guide](GUIDE.md#cleaning-up-after-trying-it-on-a-mac) explains it.
