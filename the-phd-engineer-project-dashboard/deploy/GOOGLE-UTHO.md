# Google Cloud + Utho: the app on Cloud Run, the files in Utho

**One command deploys the dashboard to Google Cloud and keeps every file in a Utho object storage
bucket.** The app and the database are on Google Cloud, where an idle app costs nothing to run. The
files, which grow the most, are in Utho's storage.

```bash
./deploy/deploy.sh --project YOUR_PROJECT --region asia-south1 \
  --objects s3 --s3-bucket YOUR_BUCKET --s3-endpoint https://innoida.utho.io
```

It is the same script as the all-Google deploy ([README.md](README.md)), with three more flags.
[What was not run](#what-was-not-run) says plainly what has only been tested against stand-ins.

## What runs where

| Part | Where | Billed by |
|---|---|---|
| The app | Cloud Run. It stops when nobody uses it and starts in a few seconds | Google |
| The database (projects, boards, people, logs) | Firestore | Google |
| Secrets: the encryption secret, the setup code, **the bucket's access key** | Secret Manager | Google |
| The daily clean-up | Cloud Scheduler | Google |
| **Files**: uploads, attachments, skill files | **one private bucket in Utho object storage** | Utho |
| Sign-in | the app's own: email and password, and optionally Google or GitHub ([README.md](README.md#sign-in-with-google-or-github-optional)) | nobody |

**Sign-in with Firebase Authentication is not built yet.** It is the next piece of work
([docs/build/README.md](../docs/build/README.md)). Until then people sign in with the app's own
email and password, which need no other service.

### How a file travels

1. **A normal upload or download** goes through the app: browser → Cloud Run → the Utho bucket,
   and back the same way. The app checks who is signed in on every request. The bucket never
   answers a browser directly.
2. **A big skill file** can go straight between the browser and the bucket, to an address the app
   signed for that one file. That needs one rule on the bucket ([below](#big-files-straight-to-the-bucket-optional)).
   Without the rule the file goes through the app in parts, which works and is slower.

Bytes that go through the app leave Google's network on their way to Utho or to the reader, and
Google bills data that leaves its network (the Cloud Run pricing page has the current rate). For a
workspace of documents and screenshots this is small. If you store many large files, set the rule
for big files.

## Before you start

1. **A Google Cloud project with billing turned on.** [README.md](README.md#what-you-need) lists
   what else the deploy needs. Cloud Shell has all of it.
2. **In Utho's panel:**
   - create a bucket for the dashboard alone;
   - keep its access **Private** (Utho's choices are Private, Public and Upload);
   - make an access key and link it to the bucket. It has two halves, an access key and a secret
     key. You paste them once, into the deploy;
   - note the storage's address. Utho's own pages show `innoida.utho.io`. Use the one your panel
     shows, with `https://` in front and nothing after the host.

Pick the Cloud Run region nearest the bucket, so files travel a short way. For a bucket in India
that is `asia-south1` (Mumbai).

## What the deploy does

| # | What | With `--objects s3` |
|---|---|---|
| 1 | APIs | the same, without the IAM Credentials API (the bucket's own key signs the addresses for big files) |
| | **The bucket's key** | asked for here, **hidden**, and stored in Secret Manager as `<service>-s3-access-key-id` and `<service>-s3-secret-access-key`. It is never a flag, never a plain setting of the service, and never printed |
| 2 | Firestore | the same: the database is created and its security rules are checked |
| 3 | Files | **nothing is created.** The script does not make, read or change any bucket |
| 4 | Service account | Firestore and its own secrets. No access to any Cloud Storage bucket |
| 5 | Secrets | the usual three, and the service may read the bucket's key |
| 6 | Cloud Run | built and deployed with `PHD_OBJECTS_BACKEND=s3`, the bucket's name and address |
| 7 | Cloud Scheduler | the same |

The key is asked for right after step 1, so every question comes before the minutes the deploy
runs by itself.

**No terminal** (a pipeline)? Store the two halves first, then run the deploy:

```bash
read -rs V && printf '%s' "$V" | gcloud secrets create phd-engineer-s3-access-key-id --data-file=- --project YOUR_PROJECT && unset V
read -rs V && printf '%s' "$V" | gcloud secrets create phd-engineer-s3-secret-access-key --data-file=- --project YOUR_PROJECT && unset V
```

`read -rs` keeps what you paste out of the shell's history and off the screen.

## Checking it

The deploy's last step asks the running app to prove four things, and stops if one fails.
**Settings → Cloud** shows the same lines at any time, and so does `./deploy/deploy.sh status`.

| Line | What the app did |
|---|---|
| **File storage** | wrote, read back and deleted a small file in the Utho bucket |
| **File privacy** | wrote a small file, then asked for it, for a list of the bucket, and to store a file, **with no key at all**, the way a stranger would. All three must be refused |
| **Bucket folders** | created the folders it keeps files in |
| **Big files** | signed one upload address with the bucket's key |

### If "File privacy" is red

The bucket answers people who do not have its key. Anyone who has, or guesses, a file's address
can read it, and the app itself looks perfectly well. Set the bucket's access to **Private** in
Utho's panel and open Settings → Cloud again. Treat files that were stored while it was open as
seen by others.

## Big files straight to the bucket (optional)

A browser sends a file straight to a bucket only if the bucket says pages on the dashboard's
address may. That is a CORS rule. It is the same rule as for Amazon S3
([CLOUDS.md](CLOUDS.md#amazon-s3), step 4), sent to Utho's address:

```bash
aws s3api put-bucket-cors --endpoint-url https://innoida.utho.io \
  --bucket YOUR_BUCKET --cors-configuration file://cors.json
```

**This was not run against Utho**, and Utho's pages do not say whether its storage accepts a CORS
rule. If it refuses, nothing breaks: big files keep going through the app in parts. The rule does
not open the bucket. It only tells a browser which page may try, and the bucket still refuses every
upload that is not to an address the app signed.

## Updating

```bash
git pull
./deploy/deploy.sh --project YOUR_PROJECT --region YOUR_REGION --yes
```

**The files stay where they are.** A run that names no store keeps the one the running service
uses, so the update needs none of the storage flags.

### A new access key

Add a version to both secrets, then deploy again. Cloud Run reads a secret when an instance
starts, and a deploy starts new ones.

```bash
read -rs V && printf '%s' "$V" | gcloud secrets versions add phd-engineer-s3-access-key-id --data-file=- --project YOUR_PROJECT && unset V
read -rs V && printf '%s' "$V" | gcloud secrets versions add phd-engineer-s3-secret-access-key --data-file=- --project YOUR_PROJECT && unset V
./deploy/deploy.sh --project YOUR_PROJECT --region YOUR_REGION --yes
```

## Moving a dashboard that already has files

The app finds a file by its name in **one** store. Pointed at another bucket, every upload,
attachment and skill file it has would show as missing. So the deploy **refuses** to point a
running service at another store (another cloud, another bucket, another address) and changes
nothing:

```text
The running service keeps its files in gs://my-project-phd-files. This run would point it at
s3://my-files at https://innoida.utho.io, where those files are not: …
```

To move from Cloud Storage to Utho:

1. Copy **every** object from the old bucket to the new one, **keeping each name exactly**. The
   app has no button for this yet. Any tool that copies from Cloud Storage to an S3 bucket does it.
2. Run the deploy with the new store and `--files-copied`:

   ```bash
   ./deploy/deploy.sh --project YOUR_PROJECT --region YOUR_REGION \
     --objects s3 --s3-bucket YOUR_BUCKET --s3-endpoint https://innoida.utho.io --files-copied
   ```

   `--files-copied` is only a flag. No environment variable sets it, so a value left in a shell
   cannot move a service off its files.
3. Open Settings → Cloud, then open a project and one of its attachments.
4. Keep the old bucket until you have seen your files from the new one.

The same guard works in the other direction, from Utho back to Cloud Storage.

## Moving to a Mac mini later

**Not built yet.** The plan is one download of everything the workspace holds (the database and
the files, checked by SHA-256) and one command on the Mac that restores it
([docs/build/README.md](../docs/build/README.md), item 1). Until it exists, this deployment has
Firestore's own backups ([README.md](README.md#backups)) and whatever copies of the bucket you
make in Utho.

## What was not run

- **No real Google Cloud project and no real Utho bucket.** The script's tests
  (`test/secDeployUtho.test.ts`) run it against a stand-in `gcloud` that writes down every call.
  They check that no Cloud Storage bucket is made or granted, that the key reaches Secret Manager
  on `gcloud`'s standard input and is on no command line, that an update keeps the store, and that
  a store is never changed without `--files-copied`.
- **The storage driver** is tested against a stand-in S3 server that checks every signature
  ([CLOUDS.md](CLOUDS.md#what-was-not-run)). Whether Utho takes the bucket's name in the path of
  the address (the default) is unknown: if the first self-check fails on the address, add
  `--s3-addressing virtual`.
- **The privacy check** is tested against that stand-in, set to answer strangers the three ways a
  public bucket can. What Utho's "Public" and "Upload" settings answer exactly was not seen.
- **The script does not read the Utho bucket's settings.** It holds no tool that could. The
  running app proves what matters: that it can use the bucket, and that nobody else can.
