# Google Cloud + Utho: Cloud Run, Firestore, Firebase sign-in, files in Utho

**One command deploys the dashboard to Google Cloud, signs people in with Firebase Authentication
(email and password, and Google), and keeps every file in a Utho object storage bucket.** The app
and the database are on Google Cloud, where an idle app costs nothing to run. The files, which grow
the most, are in Utho's storage.

```bash
./deploy/deploy.sh --project YOUR_PROJECT --region asia-south1 \
  --objects s3 --s3-bucket YOUR_BUCKET --s3-endpoint https://innoida.utho.io \
  --identity firebase
```

It is the same script as the all-Google deploy ([README.md](README.md)), with four more flags.
Each half can be used alone: leave out `--identity firebase` and the app keeps its own passwords;
leave out `--objects s3` and its two bucket flags, and the files go to a Google bucket.
[What was not run](#what-was-not-run) says plainly what has only been tested against stand-ins.

The order of this guide is the order to do things in:

1. [What runs where](#what-runs-where): the four parts, and who bills for each.
2. [Before you start](#before-you-start): Firebase Authentication and the Utho bucket, made once by
   hand, in their consoles.
3. [Run the deploy](#what-the-deploy-does).
4. [Check it](#checking-it), then [claim the workspace](#the-first-sign-in).

## What runs where

| Part | Where | Billed by |
|---|---|---|
| The app | Cloud Run. It stops when nobody uses it and starts in a few seconds | Google |
| The database (projects, boards, people, logs) | Firestore | Google |
| **Sign-in**: who someone is, their password, Google sign-in | **Firebase Authentication** of the same project | Google (free for email and Google sign-in up to Firebase's own limits; its pricing page has them) |
| Who may come in, roles, invitations, browser sessions, API tokens, `phd login` | the app, in Firestore | Google |
| Secrets: the encryption secret, the setup code, **the bucket's access key**, **Firebase's Web API key** | Secret Manager | Google |
| The daily clean-up | Cloud Scheduler | Google |
| **Files**: uploads, attachments, skill files | **one private bucket in Utho object storage** | Utho |

### What Firebase does, and what the app still does

**Firebase proves who someone is. The app decides who comes in.**

- **Firebase keeps the passwords.** When someone signs in, the app sends the email and password to
  Firebase and believes only the answer Google has signed (an ID token, checked by the rules
  Firebase publishes). No password and no password hash is kept in the app's database.
- **"Continue with Google" goes through Firebase.** Google is turned on in Firebase's console, not
  with a client of the app's own.
- **"Forgot your password?"** appears on the sign-in page. Firebase sends the email and shows the
  page where the new password is chosen. The app never sees it.
- **Everything else stays the app's:** the one-time owner claim with the setup code, invitations,
  roles, Access → Sign-in (which ways in are on, browsers per person, how long a sign-in lasts),
  browser sessions, API tokens, `phd login` on each computer, and Claude's connection (MCP).
- **A Firebase account is not an invitation.** Someone who signs up in Firebase, for another app of
  the same project, gets the same answer as a wrong password. Only people the owner invites (or the
  allow-list admits) come in.
- **An account is matched by its Firebase uid**, and by its email only when Firebase says that
  email is verified. A stranger who signs up in Firebase with the owner's address cannot become the
  owner.

People who already have a password in the app (from before the switch) sign in with it as usual:
the first time, the app gives the same password to Firebase and deletes its own copy. Nobody has to
choose a new password on the day of the switch. Someone who signed in with Google before is the
same person after it.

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
2. **Firebase Authentication in that project** (about five minutes, once). The deploy only READS
   these settings and stops, saying which step is missing, when one is. It never changes them:
   turning Authentication on upgrades the project for good, which a person should decide.
   1. Open [console.firebase.google.com](https://console.firebase.google.com), **Add project**, and
      choose your existing Google Cloud project (do not make a new one).
   2. **Build → Authentication → Get started.**
   3. **Sign-in method → Email/Password → Enable → Save.** Leave "Email link" off.
   4. **Sign-in method → Add new provider → Google → Enable**, choose a support email, **Save**.
      Firebase makes the Google client for you.
   5. **Settings → User actions → Email enumeration protection: on** (Firebase's default for new
      projects). With it on, Firebase never says whether an address has an account.
   6. **Settings → Authorized domains → Add domain**: the dashboard's address without `https://`,
      e.g. `phd-engineer-123456789012.asia-south1.run.app` (the deploy prints it, and warns until it
      is there), and your own domain if you map one. Google sign-in is refused from any other.
   7. **Project settings (the gear) → General → Web API key**: copy it. The deploy asks for it once,
      hidden, and keeps it in Secret Manager.
   8. **Google Cloud console → APIs & Services → Credentials → the OAuth client "Web client (auto
      created by Google Service)" → Authorized redirect URIs → Add URI**:
      `https://<the dashboard's address>/api/auth/google/callback`. The deploy prints the exact line.
   9. Optional, recommended: **Google Cloud console → APIs & Services → Credentials → the Browser
      key → API restrictions → Restrict key**, and keep only **Identity Toolkit API** and **Token
      Service API**. A Firebase Web API key is not a password (it only names the project), but a key
      with no restrictions can be spent against your quota by anyone who has it.
3. **In Utho's panel:**
   - create a bucket for the dashboard alone;
   - keep its access **Private** (Utho's choices are Private, Public and Upload);
   - make an access key and link it to the bucket. It has two halves, an access key and a secret
     key. You paste them once, into the deploy;
   - note the storage's address. Utho's own pages show `innoida.utho.io`. Use the one your panel
     shows, with `https://` in front and nothing after the host.

Pick the Cloud Run region nearest the bucket, so files travel a short way. For a bucket in India
that is `asia-south1` (Mumbai).

## What the deploy does

| # | What | With `--objects s3` and `--identity firebase` |
|---|---|---|
| 1 | APIs | the same, without the IAM Credentials API (the bucket's own key signs the addresses for big files) |
| | **The bucket's key** | asked for here, **hidden**, and stored in Secret Manager as `<service>-s3-access-key-id` and `<service>-s3-secret-access-key`. It is never a flag, never a plain setting of the service, and never printed |
| | **Firebase's Web API key** | asked for here, **hidden**, and stored in Secret Manager as `<service>-firebase-api-key`; kept as it is on the next run |
| | **Firebase's settings, read** | email sign-in must be on (or the deploy stops before it creates anything); Google on or off; the dashboard's address among the authorized domains (a warning when it is not); email enumeration protection (a warning when it is off). Nothing is changed. [README.md](README.md#sign-in-with-firebase-authentication) has the details |
| 2 | Firestore | the same: the database is created and its security rules are checked |
| 3 | Files | **nothing is created.** The script does not make, read or change any bucket |
| 4 | Service account | Firestore and its own secrets. No access to any Cloud Storage bucket |
| 5 | Secrets | the usual three, and the service may read the bucket's key and Firebase's key |
| 6 | Cloud Run | built and deployed with `PHD_OBJECTS_BACKEND=s3`, the bucket's name and address, and `PHD_IDENTITY=firebase`, `PHD_FIREBASE_PROJECT`, and `PHD_FIREBASE_GOOGLE=1` when Google is on in Firebase |
| 7 | Cloud Scheduler | the same |

The keys are asked for right after step 1, so every question comes before the minutes the deploy
runs by itself.

**No terminal** (a pipeline)? Store the keys first, then run the deploy:

```bash
read -rs V && printf '%s' "$V" | gcloud secrets create phd-engineer-s3-access-key-id --data-file=- --project YOUR_PROJECT && unset V
read -rs V && printf '%s' "$V" | gcloud secrets create phd-engineer-s3-secret-access-key --data-file=- --project YOUR_PROJECT && unset V
read -rs V && printf '%s' "$V" | gcloud secrets create phd-engineer-firebase-api-key --data-file=- --project YOUR_PROJECT && unset V
```

`read -rs` keeps what you paste out of the shell's history and off the screen.

## Checking it

The deploy's last step asks the running app to prove what it depends on, and stops if one fails.
**Settings → Cloud** shows the same lines at any time, and so does `./deploy/deploy.sh status`. When the answers
take very long, the page has no time for all of them. Its last line, **Not checked**, then names the rest.

| Line | What the app did |
|---|---|
| **File storage** | wrote, read back and deleted a small file in the Utho bucket |
| **File privacy** | wrote a small file, then asked for it, for a list of the bucket, and to store a file, **with no key at all**, the way a stranger would. All three must be refused. Yellow: the storage gave no clear answer, for example because it was busy. That is never read as private. Look at the bucket's access in Utho's panel and open the page again. It asks at the top level of the bucket: a rule that opens only one folder is not seen |
| **Bucket folders** | created the folders it keeps files in |
| **Big files** | signed one upload address with the bucket's key |
| **Passwords (Firebase)** | asked Firebase for the project's public sign-in settings with the Web API key. Red: nobody can sign in with a password until it is fixed (the line says how). Yellow: Google sign-in is on but the dashboard's address is not an authorized domain |
| **Sign-in** | which ways in are on (email and password, Google, GitHub) |

## The first sign-in

1. Open the address the deploy printed. It shows **Set up this workspace**.
2. Type the **setup code** the deploy printed, your name, your email and a password, or press
   **Claim with Google**. You are the owner. Your account is made in Firebase at the same moment.
3. Invite people under **Access → People → Invite**. They choose a password on the invitation page
   (Firebase keeps it), or continue with Google with the invited address.
4. Under **Access → Sign-in** you choose which ways in are on, as without Firebase.

Firebase's own password rules apply on top of the app's (at least 10 characters). If you set a
stricter policy in Firebase (**Authentication → Settings → Password policy**), a password it refuses
is refused with Firebase's words.

### If the sign-in page says "Sign-in through Firebase is not working"

The app could not ask Firebase (a wrong or restricted API key, email sign-in switched off in
Firebase, or Authentication not set up). **It does not fall back to its own passwords**: you chose
Firebase, and an old password left in the database must not open the door. Open Settings → Cloud as
the owner (an open browser session keeps working) and follow the **Passwords (Firebase)** line.
To replace the key: add a version to the secret, then deploy again.

```bash
read -rs V && printf '%s' "$V" | gcloud secrets versions add phd-engineer-firebase-api-key --data-file=- --project YOUR_PROJECT && unset V
./deploy/deploy.sh --project YOUR_PROJECT --region YOUR_REGION --yes
```

### Switching back to the app's own passwords

`./deploy/deploy.sh --identity app …` takes the Firebase settings off the service; no secret is
deleted. Passwords Firebase kept are NOT copied back (the app never sees them). After the switch, a
person whose password Firebase kept has no password in the app: they sign in with Google or GitHub
if those are set up, or with another way in the owner leaves on, then set a password under
**Access → Password** (an account with none may set one without a current password). Plan the
switch back before you make it: an owner with no other way in would lock themself out.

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

1. At a quiet time, copy **every** object from the old bucket to the new one, **keeping each name exactly**. The
   app has no button for this yet. Any tool that copies from Cloud Storage to an S3 bucket does it.
2. Run the deploy with the new store and `--files-copied`:

   ```bash
   ./deploy/deploy.sh --project YOUR_PROJECT --region YOUR_REGION \
     --objects s3 --s3-bucket YOUR_BUCKET --s3-endpoint https://innoida.utho.io --files-copied
   ```

   `--files-copied` is only a flag. No environment variable sets it, so a value left in a shell
   cannot move a service off its files.
3. Right after that, copy once more: what the new bucket does not have, and what is newer in the old one. Until
   step 2 was done the dashboard still wrote there: pictures, notes, and a piece of the conversation after each
   answer of Claude Code. A file that is newer in the new bucket must stay as it is.
4. Open Settings → Cloud, then open a project and one of its attachments.
5. Keep the old bucket until you have seen your files from the new one.

The same guard works in the other direction, from Utho back to Cloud Storage.

## Moving to a Mac mini later

**Settings → Backup** downloads everything the workspace holds, the database and the files in Utho, as one
checked file, and the credentials as a second one behind a passphrase. The setup on the Mac mini loads both:
[Load a downloaded backup](macmini/README.md#load-a-downloaded-backup). There is no way back with it: a backup cannot be
loaded into a dashboard on Google Cloud. So keep the old dashboard until you are sure that you stay on the Mac. It has
everything as it was on the day of the move.

## What was not run

- **No real Firebase project.** The app's side is tested (`test/firebaseAuth.test.ts`) against a
  stand-in Identity Toolkit that answers in the shapes its REST reference and discovery document
  give, and signs its tokens with a key made in the test; the token check itself is the real one.
  The deploy's read of the settings is tested against a stand-in admin API
  (`test/secDeployFirebase.test.ts`). Not seen: Firebase's real answers for a restricted key, the
  real Google sign-in page through Firebase's client, and the reset email.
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
