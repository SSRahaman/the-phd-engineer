# Deploying to Google Cloud

One command creates everything and can be run again at any time:

```bash
./deploy/deploy.sh
```

It asks which project and region, shows what it will create, and then:

| # | What | Detail |
|---|---|---|
| 1 | APIs | Cloud Run, Firestore, Cloud Storage, Secret Manager, Cloud Build, Artifact Registry, Cloud Scheduler, IAM, and the Firebase Rules API (only read, to check the database's security rules) |
| 2 | Firestore | a Native-mode database, the composite indexes and the TTL policies listed in [`firestore.indexes.json`](firestore.indexes.json). A database, existing or about to be created, is used only if no Firebase security rules open it ([below](#an-existing-firebase-project)) |
| 3 | Cloud Storage | one private bucket (`<project>-phd-files`, or `<project>-<service>-files` for [a second dashboard](#a-second-dashboard-in-the-same-project)) with uniform access and public access prevented. An existing bucket of that name is used only if it belongs to this project and has both settings |
| 4 | Service account | `phd-engineer@<project>` — read/write in that one Firestore database (an IAM condition on its name), object access to that one bucket, and read access to its own secrets. The script grants it nothing else. After [a move](#moving-to-another-database) it can still use the old database, until you take that away |
| 5 | Secrets | the encryption secret, a one-time setup code, the scheduler's secret — in Secret Manager |
| 6 | Cloud Run | builds this folder with the `Dockerfile` and deploys it, wired to 2–5 |
| 7 | Cloud Scheduler | a call to the clean-up every day at 03:17 UTC (old unused pasted files, expired bin entries). **Settings → Cloud** says when it last ran. The script itself never starts it, and neither does somebody who opens **Files** on that day: what it removes is gone for good, so you can look first whether everything is there |

Its last step calls the running service, which creates its folders in the bucket and proves it
can reach its database and its bucket. The script stops with the reason if it cannot.

**The app on Google Cloud and the files in Utho object storage:** the same command with three
more flags. **[GOOGLE-UTHO.md](GOOGLE-UTHO.md)** is that architecture's page.

Not on Google Cloud at all, or files in Amazon S3? **[CLOUDS.md](CLOUDS.md)** is the
guide to choosing Google Cloud, AWS or Utho for the files, for serverless hosting and for a
server you rent. On your own Mac mini, with no cloud at all: **[macmini/README.md](macmini/README.md)**.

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
`provision`, then `finish`. A step run on its own (`release`, `configure`, `finish`) checks the
database and the bucket the same way first, and stops if either is missing or cannot be used.

[![Run on Google Cloud](https://deploy.cloud.run/button.svg)](https://deploy.cloud.run/?git_repo=https://github.com/SSRahaman/the-phd-engineer&dir=the-phd-engineer-project-dashboard)

## What you need

- A Google Cloud project with **billing enabled**. With no traffic the app stays inside the
  free tier: Cloud Run scales to zero, and Firestore and Cloud Storage charge for what is stored
  and read.
- Permission to create resources in it (Owner or Editor is enough).

## An existing Firebase project

Firebase web and mobile apps reach Firestore directly, through the **security rules** published
for the database. The dashboard does not use those rules: it reaches the database with its own
service account and signs people in itself. So if the project's rules let clients in (for example
test mode, or `allow read, write: if request.auth != null` on `/{document=**}`), anyone they let in
could read the workspace or make themselves its owner without going through the dashboard.

Before it uses a database, and before it creates one, the script reads the rules published for
that database's id (through the Firebase Rules API, with your own gcloud sign-in). A new database
is checked too: rules are kept under the database's id by that separate service, so if a database
with the same id was deleted (for example to move it), its rules can still be there and apply to
the new one. The script goes on only if no rules are published, or if every rule is
`allow …: if false`. Otherwise it stops before writing or creating anything, shows the rule, and
offers ways forward:

- **A separate database for a new dashboard**: run again with `--database phd-engineer`. The script
  checks that database's rules in the same way. Only one database of a project has Firestore's free
  daily quota, the first one that was made. A later one is billed from its first read.
- **Closed rules**, when no web or mobile app uses this database: publish rules that let nobody in
  (`allow read, write: if false;`) in the Firebase console, under **Databases & Storage**, **Firestore**, **Rules**,
  and run again. They would lock out an app that uses it.
- **Keep the database**, also when an app of yours uses it: once you have checked that none of your rules
  match collections that start with `phd_` (a rule on `/{document=**}` does), run again with
  `--accept-existing-rules`. With this flag the script does not check the rules. So look at them again before
  each later update.
- **A dashboard that runs already** has its data in this database, and everyone whom these rules let in can read
  it now. So narrow them first: each rule names the collections of your own app, and none that starts with `phd_`.
  Then run again with `--accept-existing-rules`. [Moving to another database](#moving-to-another-database) does not
  close this by itself, because what the old one holds stays there.
- **Rules left from a deleted database** (the stop message says so, and prints this command with
  your project filled in): if no web or mobile app uses them, delete them and run again. The
  Firebase console shows rules under a database, so it may not offer rules whose database is
  gone. The rules are named `cloud.firestore` for the `(default)` database and `cloud.firestore/<id>` for a
  named one; your sign-in is passed to `curl` on its standard input, never on its command line:

  ```bash
  gcloud auth print-access-token | sed 's/^/Authorization: Bearer /' \
    | curl -sS -X DELETE -H @- -H 'x-goog-user-project: YOUR_PROJECT' \
      https://firebaserules.googleapis.com/v1/projects/YOUR_PROJECT/releases/cloud.firestore
  ```

If the script cannot tell whether the database exists (for example gcloud has no permission to
see it), or cannot read its rules, it stops too: not knowing is never taken as "nothing there".

The Firebase Rules API being off is not taken as "no rules" either: rules published before it was
turned off may still apply. Step 1 turns it on (a step run on its own does it when it finds it
off), and the script asks again for about a minute while Google spreads the change. If it cannot
turn it on, for example because an organization policy keeps it off, it stops and says so: turn
it on, or use `--accept-existing-rules` once you have checked the rules yourself. The same short
wait applies to the Firestore API right after step 1 turns it on.

Never publish Firebase security rules that open the dashboard's database to web or mobile apps.

## Options

```text
--project ID             the project (default: the one gcloud is set to)
--region REGION          Cloud Run region: asia-south1, us-central1, europe-west1 …
                         (default: where the dashboard runs. For a new one the region that gcloud
                         is set to, or it asks)
--firestore-location L   where the database lives, when it is not the region (nam5, eur3 …)
--bucket NAME            Cloud Storage bucket name (default: the service's own; for a new service
                         <project>-phd-files, or <project>-<service>-files when the project has a
                         dashboard already; names are global)
--objects gcs|s3         where the files live (default: where the running service keeps them,
                         gcs for a new one). s3: Utho object storage, Amazon S3 (GOOGLE-UTHO.md)
--s3-bucket NAME         with --objects s3: the bucket's name
--s3-endpoint URL        with --objects s3: the storage's address (Utho: https://innoida.utho.io)
--s3-region NAME         with --objects s3 on Amazon: the bucket's region
--s3-addressing path|virtual   only if the storage refuses the default
--files-copied           the files are in the store this run names: point the service at it. A Cloud
                         Storage bucket that is not there stops the run. Without this option the
                         deploy refuses to move a running service's files
--database ID            Firestore database id (default "(default)", or the service's name when the
                         project has a dashboard already)
--data-copied            the data is in the database this run names: point the service at it. A database
                         that is not there stops the run. Without this option the deploy refuses to
                         leave the data of a running service behind ("Moving to another database")
--service NAME           Cloud Run service name (default phd-engineer), 6 to 30 characters. Another
                         name makes a second dashboard ("A second dashboard in the same project")
--url https://…          the address people use, when you map your own domain (default: the one
                         that Cloud Run gives the service)
--allowed-emails a@x,b@y who may sign in with Google or GitHub without an invitation
                         (--allowed-emails "" removes the list from the service)
--remove-sign-in P       turn off sign-in with P (google or github) on the service
--identity firebase|app  who keeps the passwords ("Sign-in with Firebase Authentication"). Default:
                         what the running service has, app for a new one
--firebase-project ID    with --identity firebase: the Firebase project, when it is not --project
--accept-existing-rules  use the database although Firebase rules are published for it,
                         once you have checked that none match collections starting with phd_
--min-instances N        keep N instances warm (default 0)
--max-instances N        at most N instances (default 3)
--memory SIZE            memory of each instance (default 1Gi)
--concurrency N          requests one instance serves at a time (default 40)
--yes                    do not ask for confirmation
```

**Left out, a running service keeps what it has.** The defaults are for a new one.

Most can also be given as an environment variable (see the top of `deploy.sh`). For
`--accept-existing-rules` that is `PHD_ACCEPT_EXISTING_RULES=1`: only the value `1` turns the
rules check off. These have none on purpose, because a value left in a shell must not move data or change who
can sign in: `--files-copied`, `--data-copied`, `--identity`, `--firebase-project` and `--remove-sign-in`. An S3
bucket's access key is no option at all: the deploy asks for it on the terminal and keeps it in Secret Manager.

### Memory and requests at a time

Each request that carries a large upload can make the server hold up to 32 MiB of it in memory
until the upload ends, before the app's own checks run, and the upload then reads it into a
second copy: about 64 MiB at the peak. So for upload-heavy use the memory of an instance should
cover `--concurrency` × 64 MiB, plus room for the app itself: for example `--concurrency 12` at
`1Gi`, or `--memory 4Gi` with the default `--concurrency 40` (4Gi is the most Cloud Run allows
with the one CPU that a new service gets. For more, give the service a second CPU in the Cloud Run
console: later runs keep it). The defaults (`1Gi`, 40) suit ordinary use: most requests are
small, and only signed-in people can send large uploads. With live updates on
(`PHD_LIVE_UPDATES=1`, off by default) each open browser tab also keeps one long-lived request, so a
much lower concurrency starts more instances.
The confirmation screen shows both numbers.

## Updating

```bash
git pull
./deploy/deploy.sh --project YOUR_PROJECT --region YOUR_REGION --yes
```

Nothing is recreated. Secrets are never rotated by the script: the encryption secret protects
sign-in sessions and stored git credentials, and replacing it would invalidate both.

**An update keeps what the dashboard has.** Settings are added to the service, never taken away by
leaving a flag out: the region, the database and the prefix of its collections, the place of the
files, the address people use, the memory, the CPUs and the number of instances, the allow-list and the
sign-in providers. Without `--region` the script finds the region where the dashboard runs, also when gcloud on
your computer is set to another one. Each run checks the database that the service uses. The confirmation screen
shows all of this before anything changes. When the service is there but cannot be read, for example because your
account may not see it, the run stops: it is never taken for a new one.

**It goes by the version that people use.** The newest one can be another, for example when it did not start. The
script then names the version that people use and starts from the settings of that one.

**People still see the old version after an update?** Then somebody has fixed the traffic to a version by its name,
and a new one gets none. The script says so before the question and at the end, with the command that gives
everybody the newest version.

**A setting that the service reads from a secret** is one that the script cannot see. Where it matters, the run
stops before anything changes and says which setting to make a plain one.

To change one of the settings, name it. To go back to the start:

| Command | What it does |
|---|---|
| `./deploy/deploy.sh --allowed-emails ""` | Empties the allow-list: only invited people can join |
| `./deploy/deploy.sh --remove-sign-in github` | Takes the sign-in with GitHub away |
| `./deploy/deploy.sh --remove-sign-in google` | Takes the sign-in with Google away. With [Firebase](#sign-in-with-firebase-authentication) you turn Google off in the Firebase console instead |

The database and the place of the files are the two that do not change that easily, because what is in them
would stay behind: [Moving to another database](#moving-to-another-database), and for the files
[GOOGLE-UTHO.md](GOOGLE-UTHO.md#moving-a-dashboard-that-already-has-files).

A deploy made with an earlier version of the script gave the service account Firestore access on
the whole project. Running this version replaces that with access to the dashboard's database only.

## Moving to another database

For example when another app of the project needs the `(default)` one. The files stay in their bucket, and the
daily clean-up deletes files that the database in use does not know, for good. So the data goes first. A run that
would leave it behind stops and changes nothing.

Do all steps at a quiet time and in one go: what people and `phd` save after step 4 began is not copied. Write
these names in place of the words in capitals:

- `SERVICE_NAME`: `phd-engineer`, or the name that you gave with `--service`. If you gave one, add
  `--service SERVICE_NAME` to every deploy command of this section, also to the one for `OLD_NAME`. Without it the
  command is about the dashboard called `phd-engineer`, and you would copy the wrong data.
- `OLD_NAME`: the database that the dashboard uses now. The deploy names it in its line **Database**: run it without
  `--database`, read that line, and answer `n`. It is `(default)` unless the line says something else.
- `NEW_NAME`: a name of your own for the new one, with small letters, digits and hyphens.

**Is this dashboard at [two addresses](#a-second-dashboard-in-the-same-project)?** Step 5 moves only the address that
its command is for. The output then shows the command for the other one. Run it right after that. What people save at
an address that has not moved stays in the old database, and its clean-up deletes new skill files for good.

1. See where the old database is. The new one and the bucket for the copy go to the same place. Write the answer in
   place of `OLD_PLACE` in the next two steps:

   ```bash
   gcloud firestore databases describe --project YOUR_PROJECT --database='OLD_NAME' --format='value(locationId)'
   ```

2. Make the new database, with its indexes. The dashboard keeps using the old one:

   ```bash
   ./deploy/deploy.sh provision --project YOUR_PROJECT --region YOUR_REGION --database NEW_NAME \
     --firestore-location OLD_PLACE
   ```

3. Make a bucket that is only for the copy. If the answer of step 1 was `nam5`, write `us` here, and for `eur3`
   write `eu`:

   ```bash
   gcloud storage buckets create gs://YOUR_PROJECT-move --project YOUR_PROJECT --location=OLD_PLACE \
     --uniform-bucket-level-access --public-access-prevention
   ```

4. Copy the data through it. The copy takes the whole old database, also what another app keeps in it. For each
   document Google bills one read and one write:

   ```bash
   gcloud firestore export gs://YOUR_PROJECT-move/data --project YOUR_PROJECT --database='OLD_NAME' &&
     gcloud firestore import gs://YOUR_PROJECT-move/data --project YOUR_PROJECT --database=NEW_NAME
   ```

   If it breaks off, run it again at once, with another word in place of `data` in both lines.

5. Point the dashboard at the new database, right after that:

   ```bash
   ./deploy/deploy.sh --project YOUR_PROJECT --region YOUR_REGION --database NEW_NAME --data-copied
   ```

   If it stops with an error, put right what it says and run it again at once. Has somebody worked in the dashboard
   meanwhile? Then look at the line **Database** once more, as for `OLD_NAME`. If it still names the old one, the copy
   is too old: begin again at step 2 with another new name. In this one, what was deleted meanwhile would stay.

6. Open the dashboard and look at your projects, a board and a picture.
7. Delete the bucket of step 3, because the whole database is in it:
   `gcloud storage rm --recursive gs://YOUR_PROJECT-move`. If you had switched on a daily copy of the old database, or
   the way back to any minute ([Backups](#backups)), do that for the new one too.
8. When you are sure that you stay, take the dashboard's access to the old database away. Until then its service
   account can read and change everything there, also what another app keeps in it. Step 5 ended with this command and
   your own names in it:

   ```bash
   gcloud projects remove-iam-policy-binding YOUR_PROJECT \
     --member=serviceAccount:SERVICE_NAME@YOUR_PROJECT.iam.gserviceaccount.com --role=roles/datastore.user \
     --condition='expression=resource.name=="projects/YOUR_PROJECT/databases/OLD_NAME",title=phd: database OLD_NAME only'
   ```

   A second address has an account of its own. Run the command once more for it, with the name of its service.

9. The old database still holds what the dashboard had on the day of the move. If no other app uses that database,
   delete it. This is for good:

   ```bash
   gcloud firestore databases delete --project YOUR_PROJECT --database='OLD_NAME'
   ```

   If another app uses it, see that none of its Firebase rules matches a collection that starts with `phd_`
   ([An existing Firebase project](#an-existing-firebase-project)). Whoever such a rule lets in can read people,
   projects and conversations there. Google's page on
   [bulk deletion](https://docs.cloud.google.com/firestore/docs/manage-data/bulk-delete) says how to delete those
   collections alone.

**To go back to the old name later**, delete the old database first, as in step 9. Then do all steps with the two
names the other way round. Never copy into the old one as it is: what you deleted since the move is still in it and
would come back, also the access of people, guests and computers that you took away. If another app uses the old
database, stay with the new one. The copy would put that app's data back to the day of the move.

These steps come from Google's
[page on export and import](https://docs.cloud.google.com/firestore/docs/manage-data/export-import) (read
29 December 2026). They have not been run on a real project yet.

## A second dashboard in the same project

Give it a name of its own, with 6 to 30 small letters, digits and hyphens:

```bash
./deploy/deploy.sh --project YOUR_PROJECT --region YOUR_REGION --service second
```

It is a dashboard of its own, with its own address, people, setup code, database (`second`) and bucket
(`YOUR_PROJECT-second-files`). What is in the one is not in the other. Only the first database of
a project has Firestore's free daily quota, so the second one is billed from its first read.

Add `--service second` to every later command for it, also to an update. Without it the command is about the
dashboard called `phd-engineer`.

**Two dashboards share their database and their files, or neither.** The clean-up of each deletes the files
that its own database does not know. With one bucket and two databases they would delete each other's pictures
and skill files, for good and without an error. The script stops before it makes such a pair. It looks at the
Cloud Run services of the project, in every region. A dashboard on another server that uses the same bucket is
not among them.

**One dashboard at a second address** needs no second service: [your own domain](#your-own-domain) leads to the
same one. If you do want another service for it, for example in another region, name both places of the first one:

```bash
./deploy/deploy.sh --project YOUR_PROJECT --region YOUR_REGION --service second \
  --database "(default)" --bucket YOUR_PROJECT-phd-files
```

It gets the encryption secret of the first one, so a saved Git account works at both addresses. Its sign-in
options are its own: name the ones that the first one has.

### Two that share a bucket already

Until 29 December 2026 a second dashboard got the bucket of the first. The script says so at each update.
Give the second one a bucket of its own. Do all steps on one day, before 03:17 UTC, when the clean-up runs, and at a
quiet time.

**Pictures or skills that are gone already** come back first. Google keeps a deleted file for seven days, unless
somebody changed that for the bucket. Run the three commands one by one. One that finds nothing ends with an
error: go on with the next.

```bash
gcloud storage restore "gs://YOUR_PROJECT-phd-files/rich/**"
gcloud storage restore "gs://YOUR_PROJECT-phd-files/skills/blobs/**"
gcloud storage restore "gs://YOUR_PROJECT-phd-files/skills/manifests/**"
```

The clean-up deletes from these three folders only. **Do not restore the whole bucket:** the command puts the last
deleted version over the file that is there now, so work prompts, feature notes and product notes would go back
to older words.

**Did you switch versions on** for the bucket ([Backups](#backups))? Then the three commands find nothing, and yet
the files are there, as older versions. This lists them: when each one was deleted, and its address with a number
at the end. A warning that names `noncurrent_time` means that there are none:

```bash
gcloud storage objects list "gs://YOUR_PROJECT-phd-files/rich/**" \
  "gs://YOUR_PROJECT-phd-files/skills/blobs/**" "gs://YOUR_PROJECT-phd-files/skills/manifests/**" \
  --filter="noncurrent_time>1970-01-01" --format="value(noncurrent_time,storage_url)"
```

Copy each one back to the same address without `#` and the number. `--no-clobber` leaves a file alone that is there
now:

```bash
gcloud storage cp --no-clobber "gs://YOUR_PROJECT-phd-files/rich/NAME#NUMBER" "gs://YOUR_PROJECT-phd-files/rich/NAME"
```

1. Make the bucket:

   ```bash
   gcloud storage buckets create gs://YOUR_PROJECT-second-files --project YOUR_PROJECT --location=YOUR_REGION \
     --uniform-bucket-level-access --public-access-prevention
   ```

2. Copy all files, with their names:

   ```bash
   gcloud storage rsync --recursive gs://YOUR_PROJECT-phd-files gs://YOUR_PROJECT-second-files
   ```

3. Point the second dashboard at it:

   ```bash
   ./deploy/deploy.sh --project YOUR_PROJECT --region YOUR_REGION --service second \
     --bucket YOUR_PROJECT-second-files --files-copied
   ```

4. Copy once more, right after step 3. Until that was done the second dashboard still wrote to the old bucket. This
   brings what is new or newer there, and leaves alone what is newer in the new one. Do not do it later: the first
   dashboard goes on writing to the old bucket, and its newer notes would come along:

   ```bash
   gcloud storage rsync --recursive --skip-if-dest-has-newer-mtime \
     gs://YOUR_PROJECT-phd-files gs://YOUR_PROJECT-second-files
   ```

5. Open a project in each of the two and look at its pictures.

Each bucket then holds files of the other dashboard too. The clean-up takes away its pictures and skill files. The
rest stays: nobody sees it, and Google bills the space.

### Two with the same data and different buckets

They are one dashboard at two addresses, and only one of them was moved to another bucket. Each misses the pictures
and files that came in at the other. The script says so at each update, and names both buckets. Give the second one
the bucket of the first. Write the names in place of `FIRST_BUCKET` and `SECOND_BUCKET`:

1. Copy the files of the second one. What is newer in the bucket of the first stays as it is:

   ```bash
   gcloud storage rsync --recursive --skip-if-dest-has-newer-mtime gs://SECOND_BUCKET gs://FIRST_BUCKET
   ```

2. Point the second one at that bucket:

   ```bash
   ./deploy/deploy.sh --project YOUR_PROJECT --region YOUR_REGION --service second \
     --bucket FIRST_BUCKET --files-copied
   ```

3. Run the command of step 1 once more. It brings what came in at the second address while you did step 2.

4. Open a project at each of the two addresses and look at its pictures.

## The daily clean-up without Cloud Scheduler

Some regions of Cloud Run have no Cloud Scheduler. The script then puts the job in a region nearby and says so.
The job only calls your address, so nothing else changes.

If the script says **Could not make the job**, for example because an organization policy forbids it, the clean-up
runs only on days when someone opens **Files**, and not on the day of a deploy. A computer that is always on can
start it instead, once a day:

```bash
curl -fsS -X POST -H "Authorization: Bearer YOUR_CRON_SECRET" https://YOUR_ADDRESS/api/cron/housekeeping
```

The secret is in Secret Manager under `phd-engineer-cron-secret` (with another `--service`, that name comes first).

## GitHub through Firebase Authentication

To enable **Log in with GitHub** and **Connect GitHub** on a Firebase dashboard, follow [Firebase's setup steps](https://firebase.google.com/docs/auth/web/github-auth). Enable GitHub in Firebase Authentication, add the dashboard hostname to Authorized domains and register `https://PROJECT_ID.firebaseapp.com/__/auth/handler` in the GitHub OAuth app. Keep the client secret in Firebase.

Set `PHD_FIREBASE_GITHUB_WEB_KEY` on the running service to a separate Web SDK key for the same project. Restrict the key to the dashboard and Firebase auth handler origins and the Identity Toolkit and Secure Token APIs. The browser receives this key. The server's `PHD_FIREBASE_API_KEY` remains private. The dashboard rejects a duplicate key. Leave the direct GitHub client variables unset for the Firebase popup. The direct OAuth flow below takes precedence when configured.

The key stays on the service when you run the script again. `./deploy/deploy.sh --remove-sign-in github` takes it off, and then nobody signs in with GitHub. `--identity app` takes it off as well, because it works only with Firebase. Set it again if you go back to Firebase later.

**Access → Sign-in** controls new workspace sign-ins. Signing in does not save an account for pull requests. An administrator can connect an account from the project editor or **Code → Git** and confirm the repository. Review [GitHub OAuth permissions](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/scopes-for-oauth-apps) before authorizing. Use a fine-grained token for a single repository.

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
To turn a provider off again: `./deploy/deploy.sh --remove-sign-in google` (the secret stays in
Secret Manager until you delete it).

## Sign-in with Firebase Authentication

```bash
./deploy/deploy.sh --project YOUR_PROJECT --region YOUR_REGION --identity firebase
```

**What it is.** Firebase Authentication keeps the passwords and runs "Continue with Google". The app
still decides who comes in: the owner's claim with the setup code, invitations, roles, browser
sessions, API tokens, `phd login` and Claude's connection stay the app's own. A Firebase account is
not an invitation. [GOOGLE-UTHO.md](GOOGLE-UTHO.md) shows how this fits with the files in Utho.

**The deploy only reads Firebase's settings. It never changes them.** Turning Authentication on in a
project upgrades that project for good, and there is no way back. A person should decide that, so a
person does it, once, in the Firebase console:

1. Open [console.firebase.google.com](https://console.firebase.google.com). If your Google Cloud
   project is not listed, **Add project** and choose it. Do not make a new one.
2. **Build → Authentication → Get started.**
3. **Sign-in method → Email/Password → Enable → Save.**
4. For Google: **Sign-in method → Add new provider → Google → Enable → Save.** Firebase makes the
   Google client for you.
5. **Settings → Authorized domains → Add domain**: the dashboard's address without `https://` (the
   deploy prints it). Without it Google sign-in is refused, and the link in a password reset email
   does not lead back to the dashboard.
6. **Settings → User actions → Email enumeration protection: on.** With it on, Firebase never tells
   anyone whether an address has an account.
7. **Project settings (the gear) → General → Web API key**: copy it. The deploy asks for it.
8. For Google: **Google Cloud console → APIs & Services → Credentials →** the OAuth client the
   deploy names **→ Authorized redirect URIs → Add URI**:
   `https://<the dashboard's address>/api/auth/google/callback`. The deploy prints the exact line.

**The flags.**

| Flag | What it does |
|---|---|
| `--identity firebase` | Firebase keeps the passwords |
| `--identity app` | the app keeps them again (see [switching back](#switching-back-to-the-apps-own-passwords)) |
| left out | the running service keeps its choice. A new service gets `app` |
| `--firebase-project ID` | the Firebase project, when it is not `--project` |

`GOOGLE_OAUTH_CLIENT_ID` in the shell together with `--identity firebase` stops the deploy: Google
sign-in goes through Firebase, not through a client of the app's own. GitHub sign-in works as before.
There is no environment variable for `--identity`: a value left in a shell must not switch how a
service signs people in.

**What is read**, right after step 1, before anything is created. Each request goes to
`identitytoolkit.googleapis.com` with your own gcloud sign-in. The sign-in is handed to `curl` on its
standard input, never on its command line.

| Read | Then |
|---|---|
| Email/Password is on | if it is off, or Authentication is not set up in the project, the deploy **stops**, says which console step is missing, and creates nothing |
| The dashboard's address is an authorized domain | a **warning** with the console step when it is not. The deploy goes on |
| Email enumeration protection is on | a **warning** with the console step when it is off |
| Google is on | prints the redirect address to add (step 8) and the OAuth client's id. When Google is off, it says how to turn it on. The deploy goes on |
| Anything it does not understand | the deploy **stops**. Not knowing is never taken as "fine" |

The answer about Google also holds the OAuth client's **secret**. The deploy keeps only two things
from it, whether Google is on and the client's id. The secret is never printed, never on a command
line, and the answer's file is removed at once.

`configure`, `release` and `finish` read the settings again, because `PHD_FIREBASE_GOOGLE` is set only
from what that run read. `status` and `uploads` do not read them.

**What is stored where.**

| What | Where |
|---|---|
| `PHD_IDENTITY=firebase`, `PHD_FIREBASE_PROJECT=<project>` | the Cloud Run service's settings |
| `PHD_FIREBASE_GOOGLE=1` | the service's settings, only while Google is on in Firebase. Removed when it is off |
| The Web API key | Secret Manager, `<service>-firebase-api-key`, given to the service as `PHD_FIREBASE_API_KEY`. The service may read that one secret |

The Web API key is asked for once, on the terminal, hidden, and kept as it is on the next run. It is
never a flag. Firebase says this key is not a secret, because it only names the project. It is kept
as one here anyway: a key with no API restrictions can be spent against your project's quota by
anyone who has it. Restrict it (**Google Cloud console → APIs & Services → Credentials → the Browser
key → API restrictions**: Identity Toolkit API and Token Service API).

No terminal, for example in a pipeline? Store the key first, then run the deploy:

```bash
read -rs V && printf '%s' "$V" | gcloud secrets create phd-engineer-firebase-api-key --data-file=- --project YOUR_PROJECT && unset V
```

Another key than before? The deploy keeps the one that is stored. Store the new one, then run the deploy again, so that
the service reads it:

```bash
read -rs V && printf '%s' "$V" | gcloud secrets versions add phd-engineer-firebase-api-key --data-file=- --project YOUR_PROJECT && unset V
```

### Switching back to the app's own passwords

```bash
./deploy/deploy.sh --project YOUR_PROJECT --region YOUR_REGION --identity app
```

This takes `PHD_IDENTITY`, `PHD_FIREBASE_PROJECT`, `PHD_FIREBASE_GOOGLE`, `PHD_FIREBASE_GITHUB_WEB_KEY` and the
`PHD_FIREBASE_API_KEY` secret setting off the service. **No secret is deleted.** Passwords Firebase kept are not copied
back, because the app never sees them. Plan the switch before you make it:
[GOOGLE-UTHO.md](GOOGLE-UTHO.md) says how people sign in afterwards.

## Your own domain

Map the domain to the service in the Cloud Run console. When `https://your.domain/api/health` shows
`"ok":true` in your browser, run the deploy once more with `--url https://your.domain`, so that sign-in
links and the scheduler use it. The same run tells the bucket that pages on the new address may send
it files (see the next section). Later runs keep the address without being told.

- **The dashboard does not answer at the new address yet**, or another website does: the script says so and
  leaves the dashboard at the address it had. Run it again later.
- **Another dashboard answers there**, for example on a server that you are leaving: lead the domain to the new
  service first. If you ran the deploy before that, it stops at its check and shows the command that gives the
  dashboard its own address back.
- **An address that the dashboard already uses does not answer:** the script says so and changes
  nothing about it. Look at the domain, because people sign in there.

## Big skill files

A skill can hold files of hundreds of megabytes. Those do not pass through the app: the app signs
an address for one file, of one exact size, good for half an hour, and the browser (or
`phd skills push`) sends the file straight to the bucket. The deploy sets up what that needs:

| What | Where | Why |
|---|---|---|
| the IAM Credentials API | the project | Cloud Run holds no key file, so the app signs through this API |
| `roles/iam.serviceAccountTokenCreator` | on the app's service account, granted to that same account | lets the app sign as itself. It is never granted on the project, where it would reach every service account the project has |
| a CORS entry: `PUT` from the dashboard's address, with the headers `Content-Type` and `x-goog-content-length-range` | the bucket | a browser sends a file to another site only when that site says pages on this address may |
| a lifecycle rule: delete what is older than one day under `skills/staging/` | the bucket | clears upload parts nobody finished, on a day the app's own daily clean-up cannot run |

- **None of them opens the bucket.** CORS tells a browser which pages may try. The bucket still
  refuses every upload that does not come to an address the app signed, and it stays private.
- **None of them is required.** Without any one of them, big files pass through the app in parts
  of 8 MB: slower, and nothing else. So a refusal (an organization policy, a missing permission)
  is a warning with the command to run later, and the deploy goes on.
- **Your own bucket settings are kept.** CORS entries the bucket already has stay as they are, in
  front of the new one. If the bucket already has lifecycle rules, the script changes none of
  them — setting a lifecycle replaces every rule a bucket has, and rules that delete files are
  not something to send back and forth — and prints the one rule for you to add.
- **The clean-up rule covers one folder.** An upload lives for an hour at most, so a day-old
  object in `skills/staging/` belongs to nobody. With `PHD_GCS_PREFIX` set on the service the
  rule names the folder under that prefix. Google applies a new rule within about a day.
- **The settings are read back.** The script says "set" only after reading the bucket again and
  finding the setting in it.
- **You can see whether the app can sign.** Settings → Cloud, and `./deploy/deploy.sh status`,
  show a **Big files** line (see "Checking a deployment"). It covers the first two rows of the
  table. It cannot see the bucket's CORS entry: only a browser's own upload shows that one, and
  when a browser is refused the dashboard sends the file through the app instead.

To set only these two bucket settings, after mapping a domain or after a warning. For an address of your own
add `--url https://YOUR_DOMAIN`:

```bash
./deploy/deploy.sh uploads --project YOUR_PROJECT --region YOUR_REGION
```

To see what the bucket holds:

```bash
gcloud storage buckets describe gs://YOUR_BUCKET --raw --format="json(cors,lifecycle)"
```

An entry for an address you no longer use is never removed by the script. It can stay: by itself
it lets nobody send anything.

## Checking a deployment

```bash
./deploy/deploy.sh status --project YOUR_PROJECT --region YOUR_REGION
```

or, signed in as the owner, **Settings → Cloud**. Both run the same check
(`src/lib/cloudStatus.ts`): it writes and reads a document, writes and reads a file, runs each
query that needs an index, and lists the bucket's folders. A folder that is not there yet is no
warning, because it comes with its first file. On Cloud Storage it also asks the app
to sign one upload address, which it throws away, and shows the answer as **Big files**: fine
when the app can sign, and a warning with the fix when it cannot. That line is never a failure,
because without signing big skill files pass through the app in parts and everything works.

When the script stops here, its last line says which of the two it is: a check that is marked
with ✗ above, or an answer that holds no checks, such as an error page. That answer is shown,
with the command for the logs.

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

**A copy of your own.** **Settings → Backup** in the dashboard downloads everything, the database and
the files, as one checked file, and the credentials as a second one behind a passphrase. An owner makes
it by hand, it lies outside Google Cloud, and it is the same from every database this app runs on. Each
download reads every row and every file once, which Google bills. It can be loaded into a dashboard on
[a Mac mini](macmini/README.md#load-a-downloaded-backup), not into one on Google Cloud. Steps:
[the user guide](../../phd%20documentation/user%20documentation/12-backup.md).

**Google Cloud's own copies** are made without you and stay in the same project, so they do not help
when the project itself is lost. The deploy does not turn them on — each one stores extra data and is
billed by Google Cloud, so the retention is yours to choose. All three can be run at any time (replace
the names with the ones the deploy printed; the database is `(default)` unless it told you otherwise).

A daily copy of the database, kept for a week:

```sh
gcloud firestore backups schedules create --project YOUR_PROJECT --database='(default)' \
  --recurrence=daily --retention=7d
```

Every change of the last 7 days, so that the database can go back to any minute of them. This only switches
that on. It restores nothing:

```sh
gcloud firestore databases update --project YOUR_PROJECT --database='(default)' --enable-pitr
```

Earlier versions of the files in the bucket:

```sh
gcloud storage buckets update gs://YOUR_PROJECT-phd-files --versioning
```

Inside the app, almost everything a person deletes goes to the **Bin** first and can be restored
from there; a downloaded backup and the commands above protect against losing the database or the bucket itself.

## Known limits

- **The rules check is made when the deploy runs.** Rules published later are not checked, so
  never publish rules that open the dashboard's database (see above). Someone who may publish
  rules in the project can always open it; the check guards against rules that are already there.
- **The rules are read as text, not compiled.** The script looks for every `allow` and accepts
  only `allow …: if false`. It errs towards "open": anything it cannot read as closed stops the
  deploy, and `--accept-existing-rules` is the way past once you have checked by hand.
- **For `(default)`, only the rules named `cloud.firestore` are read.** That is the name the
  Firebase CLI and console use for the `(default)` database (the Firebase CLI maps `(default)` to
  it explicitly); a release named `cloud.firestore/(default)` is not looked for.
- **Not checked against Google Cloud itself:** that rules left from a deleted database apply to a
  new one with the same id (the script assumes they can), and the exact wording of every gcloud
  error it reads (taken from the gcloud source).
- **The settings for big skill files have not been run against Google Cloud either.** The flags
  (`--cors-file`, `--lifecycle-file`), the two file formats, the header rule for CORS and the role
  that lets a service account sign as itself are taken from Google's documentation (December
  2026), and the tests run the script against a stand-in `gcloud` that refuses a file of the wrong
  shape. A first real deploy shows the result in the step "Big skill files: the bucket's
  settings"; if an upload still passes through the app, the dashboard keeps working.
- **Many large uploads at once can use more memory than one instance has** with the defaults
  (`1Gi`, 40 at a time; see [Memory and requests at a time](#memory-and-requests-at-a-time)). Only
  signed-in people can send large uploads, and Cloud Run replaces an instance that runs out of
  memory.

## Removing it

The script never deletes data, buckets or secrets (the one rule it gives the bucket clears
unfinished upload parts, a day old, in `skills/staging/`). To remove a deployment, delete the Cloud Run service, the
scheduler job, the bucket, the secrets and the service account in the console — or delete the
project. Deleting the bucket or the database deletes your data.

## Files here

| File | What it is |
|---|---|
| `deploy.sh` | the deploy |
| `firestore.indexes.json` | indexes and TTL policies. Generated — edit `src/lib/store/firestore/indexes.ts`, then `npm run indexes`. Also valid for `firebase deploy --only firestore:indexes`. |
| `TUTORIAL.md` | the Cloud Shell walkthrough |
| `GOOGLE-UTHO.md` | Google Cloud + Utho: the app on Cloud Run, the database in Firestore, the files in a Utho bucket (`--objects s3`) |
| `CLOUDS.md` | the other clouds: files in Cloud Storage, Amazon S3 or Utho; Cloud Run or Amazon ECS; a server on Compute Engine, EC2 or Utho; Firestore credentials on each |
| `server/` | the kit for a rented server: Docker Compose with the app and Caddy for HTTPS (`server/README.md`) |
| `../Dockerfile`, `../.dockerignore`, `../.gcloudignore` | the container |
| `../app.json` | the Cloud Run button's settings |
