# Deploy PhD Engineer

<walkthrough-tutorial-duration duration="10"></walkthrough-tutorial-duration>

This puts the dashboard on Cloud Run, with Firestore for its data and a Cloud Storage bucket for
files. One command creates everything; it is safe to run again.

## Pick the project

<walkthrough-project-setup billing="true"></walkthrough-project-setup>

The project needs billing enabled. With no traffic the app stays within the free tier.

## Deploy

Run this in the terminal. It shows what it will create and asks before doing anything.

```sh
./deploy/deploy.sh --project <walkthrough-project-id/>
```

It asks for a region (choose the one nearest you, for example `asia-south1`). The first build
takes a few minutes.

If Firebase security rules that could let web or mobile apps in are published for the database
(in an existing Firebase project, or left from a deleted database with the same id), the script
stops before writing or creating anything and explains the ways forward (for example a separate
database with `--database phd-engineer`, or `--accept-existing-rules` once you have checked the
rules). See "An existing Firebase project" in `deploy/README.md`.

## Claim your workspace

When the script finishes it prints an address and a **setup code**.

1. Open the address.
2. Enter the setup code, then your name, email and a password. You are now the owner.

## Connect Claude

On each computer where you use Claude Code, from a clone of this repository (the script printed
these with your address filled in):

```sh
npm install -g ./the-phd-engineer          # the phd agent — the folder next to the dashboard
phd login --url https://YOUR-ADDRESS       # shows a code; approve it in the browser
phd setup                                  # the skill, the hooks and the MCP server
cd ~/code/my-project && phd link           # once per project folder
```

`phd setup` gives Claude the dashboard's tools, keeps each project's SOP in front of Claude, and
syncs your Claude Code sessions so you can read them from any device — and continue one on
another computer with `phd pull`.

To use only the tools from a client where nothing can be installed:

```sh
claude mcp add --transport http phd https://YOUR-ADDRESS/api/mcp
```

## Done

<walkthrough-conclusion-trophy></walkthrough-conclusion-trophy>

To update later, pull the repository and run the same command again.
