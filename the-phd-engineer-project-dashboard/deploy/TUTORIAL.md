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

## Claim your workspace

When the script finishes it prints an address and a **setup code**.

1. Open the address.
2. Enter the setup code, then your name, email and a password. You are now the owner.

## Connect Claude

On any computer where you use Claude Code (the script printed these with your address filled in):

```sh
claude mcp add --transport http phd https://YOUR-ADDRESS/api/mcp
npx the-phd-engineer login https://YOUR-ADDRESS
```

The first gives Claude the dashboard's tools. The second syncs your Claude Code sessions and
keeps each project's SOP in front of Claude on that computer.

## Done

<walkthrough-conclusion-trophy></walkthrough-conclusion-trophy>

To update later, pull the repository and run the same command again.
