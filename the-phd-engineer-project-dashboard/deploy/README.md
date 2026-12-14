# Deploying to Google Cloud

One command creates everything and can be run again at any time:

```bash
./deploy/deploy.sh
```

It asks which project and region, shows what it will create, and then:

| # | What | Detail |
|---|---|---|
| 1 | APIs | Cloud Run, Firestore, Cloud Storage, Secret Manager, Cloud Build, Artifact Registry, Cloud Scheduler |
| 2 | Firestore | a Native-mode database, the composite indexes and the TTL policies listed in [`firestore.indexes.json`](firestore.indexes.json) |
| 3 | Cloud Storage | one private bucket (`<project>-phd-files`) with uniform access and public access prevented |
| 4 | Service account | `phd-engineer@<project>` — Firestore read/write and object access to that one bucket, nothing else |
| 5 | Secrets | the encryption secret, a one-time setup code, the scheduler's secret — in Secret Manager |
| 6 | Cloud Run | builds this folder with the `Dockerfile` and deploys it, wired to 2–5 |
| 7 | Cloud Scheduler | a daily call to the clean-up (old unused pasted files, expired bin entries) |

Its last step calls the running service, which creates its folders in the bucket and proves it
can reach its database and its bucket. The script stops with the reason if it cannot.

At the end it prints the address and the **setup code**. Open the address, enter the code, and
choose your email and password: you are the owner. The code is not needed again.

## The quickest way: Cloud Shell

Cloud Shell has `gcloud` installed and is already signed in as you.

[![Open in Cloud Shell](https://gstatic.com/cloudssh/images/open-btn.svg)](https://shell.cloud.google.com/cloudshell/editor?cloudshell_git_repo=https://github.com/SSRahaman/the-phd-engineer&cloudshell_workspace=the-phd-engineer-project-dashboard&cloudshell_tutorial=deploy/TUTORIAL.md&show=terminal)

The button clones the repository and opens a short walkthrough beside the terminal. Or, in any
terminal with the Google Cloud CLI:

```bash
git clone https://github.com/SSRahaman/the-phd-engineer
cd the-phd-engineer/the-phd-engineer-project-dashboard
./deploy/deploy.sh --project YOUR_PROJECT --region asia-south1
```

There is also a Cloud Run button, which runs the same script in two halves (`app.json`):

[![Run on Google Cloud](https://deploy.cloud.run/button.svg)](https://deploy.cloud.run/?git_repo=https://github.com/SSRahaman/the-phd-engineer&dir=the-phd-engineer-project-dashboard)

## What you need

- A Google Cloud project with **billing enabled**. With no traffic the app stays inside the
  free tier: Cloud Run scales to zero, and Firestore and Cloud Storage charge for what is stored
  and read.
- Permission to create resources in it (Owner or Editor is enough).

## Options

```text
--project ID             the project (default: the one gcloud is set to)
--region REGION          Cloud Run region: asia-south1, us-central1, europe-west1 …
--firestore-location L   where the database lives, when it is not the region (nam5, eur3 …)
--bucket NAME            bucket name (default <project>-phd-files; names are global)
--database ID            Firestore database id (default "(default)")
--service NAME           Cloud Run service name (default phd-engineer)
--url https://…          the address people use, when you map your own domain
--allowed-emails a@x,b@y who may sign in with Google or GitHub without an invitation
--min-instances N        keep N instances warm (default 0)
--yes                    do not ask for confirmation
```

Each can also be given as an environment variable (see the top of `deploy.sh`).

## Updating

```bash
git pull
./deploy/deploy.sh --project YOUR_PROJECT --region YOUR_REGION --yes
```

Nothing is recreated. Secrets are never rotated by the script: the encryption secret protects
sign-in sessions and stored git credentials, and replacing it would invalidate both.

## Sign in with Google or GitHub (optional)

Email and password works without any of this.

1. Create an OAuth client with the provider. The redirect address is
   `<your address>/api/auth/google/callback` (or `/github/callback`).
2. Store the client **secret** in Secret Manager under the name the script looks for. Run this
   in your own terminal; it reads the secret from the keyboard, so it is never written to a file
   or to your shell history:

   ```bash
   read -rs SECRET && printf '%s' "$SECRET" | gcloud secrets create phd-engineer-google-oauth-secret --data-file=- && unset SECRET
   ```

   (`phd-engineer-github-oauth-secret` for GitHub.)
3. Run the deploy again with the client **id** (which is not a secret):

   ```bash
   GOOGLE_OAUTH_CLIENT_ID=1234-abc.apps.googleusercontent.com ./deploy/deploy.sh --yes
   ```

Only people you invite (Access → People) or list in `--allowed-emails` can sign in this way.

## Your own domain

Map the domain to the service in the Cloud Run console, then run the deploy once more with
`--url https://your.domain` so sign-in links and the scheduler use it.

## Checking a deployment

```bash
./deploy/deploy.sh status --project YOUR_PROJECT --region YOUR_REGION
```

or, signed in as the owner, **Settings → Cloud**. Both run the same check
(`src/lib/cloudStatus.ts`): it writes and reads a document, writes and reads a file, runs each
query that needs an index, and lists the bucket's folders.

The setup code is only needed until the first person has used it. To read it again before then:

```bash
gcloud secrets versions access latest --secret=phd-engineer-setup-code --project YOUR_PROJECT
```

## What is where

| Thing | Where it lives |
|---|---|
| Projects, cards, SOP, memory, logs, sessions, tokens | Firestore, collections starting with `phd_` |
| Every uploaded file, raw Claude transcripts | the bucket, in the folders listed in `src/lib/store/bucketLayout.ts` |
| Secrets | Secret Manager: `phd-engineer-secret`, `-setup-code`, `-cron-secret` |
| The app | Cloud Run service `phd-engineer` |

## Backups

The deploy does not turn these on — each one stores extra data and is billed by Google Cloud, so
the retention is yours to choose. All three can be run at any time (replace the names with the
ones the deploy printed; the database is `(default)` unless it told you otherwise):

```sh
# A daily copy of the database, kept for a week
gcloud firestore backups schedules create --project PROJECT --database='(default)' \
  --recurrence=daily --retention=7d

# Or: restore to any minute of the last 7 days
gcloud firestore databases update --project PROJECT --database='(default)' --enable-pitr

# Keep earlier versions of files in the bucket
gcloud storage buckets update gs://PROJECT-phd-files --versioning
```

Inside the app, almost everything a person deletes goes to the **Bin** first and can be restored
from there; the commands above protect against losing the database or the bucket itself.

## Removing it

The script never deletes anything. To remove a deployment, delete the Cloud Run service, the
scheduler job, the bucket, the secrets and the service account in the console — or delete the
project. Deleting the bucket or the database deletes your data.

## Files here

| File | What it is |
|---|---|
| `deploy.sh` | the deploy |
| `firestore.indexes.json` | indexes and TTL policies. Generated — edit `src/lib/store/firestore/indexes.ts`, then `npm run indexes`. Also valid for `firebase deploy --only firestore:indexes`. |
| `TUTORIAL.md` | the Cloud Shell walkthrough |
| `../Dockerfile`, `../.dockerignore`, `../.gcloudignore` | the container |
| `../app.json` | the Cloud Run button's settings |
