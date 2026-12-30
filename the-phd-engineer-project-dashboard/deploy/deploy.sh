#!/usr/bin/env bash
#
# Deploy the PhD Engineer dashboard to Google Cloud — one command, safe to run again.
#
#     ./deploy/deploy.sh                         # asks for the project and region, then does everything
#     ./deploy/deploy.sh --project my-proj --region asia-south1 --yes
#     ./deploy/deploy.sh --objects s3 --s3-bucket my-files --s3-endpoint https://innoida.utho.io
#                                                # the same, with the files in Utho object storage
#                                                # (deploy/GOOGLE-UTHO.md)
#     ./deploy/deploy.sh --identity firebase     # sign-in by Firebase Authentication: email and
#                                                # password, and Google. Its settings are only read
#                                                # (deploy/README.md)
#
# What it creates (only what is missing — no data, bucket or secret is ever deleted or overwritten):
#   1. the Google Cloud APIs the app uses (with --identity firebase, then a read of the Firebase
#      project's sign-in settings: nothing in Firebase is ever created or changed)
#   2. a Firestore database, its composite indexes and its TTL policies   (deploy/firestore.indexes.json)
#   3. a Cloud Storage bucket, private, for every uploaded file — or, with --objects s3, nothing: the
#      bucket is made in the other cloud's panel (Utho, Amazon) and the app is pointed at it
#   4. a service account that can reach exactly that database and that bucket (during a move the old database too)
#   5. three secrets in Secret Manager: the encryption secret, the one-time setup code, the scheduler's secret
#      (with --objects s3 also the bucket's access key, and with --identity firebase the Firebase
#      project's Web API key: each asked for on the terminal, never a flag)
#   6. the Cloud Run service, built from this folder
#   7. a Cloud Scheduler job for the daily clean-up
# Then it asks the running service to create its folders in the bucket and to prove it can
# reach its database and its bucket, and prints the address and the setup code.
# Last it gives the bucket two settings for big skill files: a browser on the dashboard's own
# address may send a file straight to it, and upload parts nobody finished are cleared after a day.
# Nothing else may reach what the app uses: the database is used, or created, only when no Firebase
# security rules open it, and a bucket only when it is private and belongs to this project.
#
# Steps can be run on their own (the Cloud Run button uses this — see app.json):
#     ./deploy/deploy.sh provision     # 1–5
#     ./deploy/deploy.sh release       # 6
#     ./deploy/deploy.sh configure     # point an already-deployed service at what `provision` made
#     ./deploy/deploy.sh finish        # 7 + the self-check
#     ./deploy/deploy.sh status        # the self-check only
#     ./deploy/deploy.sh uploads       # only the bucket's two settings for big skill files
#
# >>> WHY a shell script and not Terraform: the whole deployment is one service, one database and
# one bucket. A person should be able to read every command that will run against their project
# in a few minutes, and need nothing installed beyond the gcloud CLI that Cloud Shell already has.
#
# >>> RULE: every step first asks "does it exist?" and only then creates. Re-running after a
# failure, or after pulling a new version, must never rotate a secret, empty a bucket or drop data.

set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="$(cd "$HERE/.." && pwd)"
INDEX_FILE="$HERE/firestore.indexes.json"

# ── settings (flags win over the environment, which wins over the defaults) ──────────────────
# What is left empty here and in the flags is taken from the running service (resolve_place, resolve_files, resolve_identity), and
# only a new service gets the default: running the deploy again keeps what the dashboard has.
PROJECT="${PHD_GCP_PROJECT:-${GOOGLE_CLOUD_PROJECT:-}}"
REGION="${PHD_REGION:-${GOOGLE_CLOUD_REGION:-}}"
SERVICE="${PHD_SERVICE:-${K_SERVICE:-phd-engineer}}"
BUCKET="${PHD_GCS_BUCKET:-}"
# Where the files live: gcs (a Cloud Storage bucket this script makes) or s3 (a bucket in another
# cloud that speaks the S3 protocol: Utho object storage, Amazon S3). Left empty: whatever the running
# service uses, and gcs for a new one — settings are merged, so an update never moves the files.
OBJECTS="${PHD_OBJECTS_BACKEND:-}"
S3_BUCKET="${PHD_S3_BUCKET:-}"
S3_ENDPOINT="${PHD_S3_ENDPOINT:-}"
S3_REGION="${PHD_S3_REGION:-}"
S3_ADDRESSING="${PHD_S3_ADDRESSING:-}"
# >>> RESTRICTION: only the flag says the files were copied (guard_files_store). There is no
# environment variable for it: a value left in a shell must never move a service off its files.
# The same holds for the data (guard_data).
FILES_COPIED=""
DATA_COPIED=""
DATABASE="${PHD_FIRESTORE_DATABASE:-}"
FIRESTORE_LOCATION="${PHD_FIRESTORE_LOCATION:-}"
PREFIX="${PHD_FIRESTORE_PREFIX:-}"
PUBLIC_URL="${PHD_PUBLIC_URL:-}"
# The address alone: sign-in, invitations and every redirect put their own path behind it.
URL_RE='^https?://[A-Za-z0-9.-]+(:[0-9]{1,5})?$'
ALLOWED_EMAILS="${PHD_ALLOWED_EMAILS:-}"
# >>> WHY a separate "given" flag: the service's settings are merged, so leaving --allowed-emails
# out keeps the list already on the service, and only an explicit empty value removes it.
ALLOWED_EMAILS_GIVEN="${ALLOWED_EMAILS:+1}"
GOOGLE_CLIENT_ID="${GOOGLE_OAUTH_CLIENT_ID:-}"
GITHUB_CLIENT_ID="${GITHUB_OAUTH_CLIENT_ID:-}"
REMOVE_GOOGLE=""
REMOVE_GITHUB=""
# Who keeps the passwords: app (the app itself) or firebase (Firebase Authentication, whose settings
# this script only reads). Left empty: whatever the running service uses, and app for a new one.
# >>> RESTRICTION: flags only, no environment variable. PHD_IDENTITY and PHD_FIREBASE_PROJECT are the
# app's own settings: a value left in a shell from running the app locally must never switch a
# service's sign-in, which can leave people with no password that works.
IDENTITY=""
IDENTITY_GIVEN=""
FIREBASE_PROJECT=""
# A Google Cloud project id, as the app checks it (src/lib/auth/firebase.ts): 6 to 30 lower-case
# letters, digits and hyphens, a letter first, no hyphen last.
PROJECT_ID_RE='^[a-z][a-z0-9-]{4,28}[a-z0-9]$'
GOOGLE_VIA_FIREBASE="With --identity firebase, Google sign-in goes through Firebase: it is turned on in the Firebase console (Authentication → Sign-in method → Google), not with a client of the app's own. Unset GOOGLE_OAUTH_CLIENT_ID (unset GOOGLE_OAUTH_CLIENT_ID) and run again. GitHub sign-in works as before."
# >>> RESTRICTION: only the value 1 turns the rules check off. A safety check must not be skipped
# by PHD_ACCEPT_EXISTING_RULES=0 or =false, which read as "do not accept".
ACCEPT_EXISTING_RULES="${PHD_ACCEPT_EXISTING_RULES:-}"
MEMORY="${PHD_MEMORY:-}"
CPU=""      # no flag: a new service gets one, and a running one keeps what it has
CONCURRENCY="${PHD_CONCURRENCY:-}"
CONCURRENCY_GIVEN="${CONCURRENCY:+1}"
MAX_INSTANCES="${PHD_MAX_INSTANCES:-}"
MIN_INSTANCES="${PHD_MIN_INSTANCES:-}"
ASSUME_YES="${PHD_YES:-}"
STEP="all"
# Seconds added to each wait for an API this run has just turned on (4: about a minute in all), and between two questions to the new service.
# >>> RESTRICTION: for test/secDeploy*.test.ts only, one digit. It changes how long the deploy waits,
# never whether a check runs: an API that still answers "off" after the last wait stops the deploy, and so does a service that is silent.
WAIT="${PHD_TEST_WAIT_SECONDS:-4}"; [[ "$WAIT" =~ ^[0-9]$ ]] || WAIT=4

usage() { sed -n '2,44p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; cat <<'EOF'

Options:
  (Left out, a running service keeps what it has. The defaults are for a new one.)
  --project ID             Google Cloud project (default: the gcloud configuration's)
  --region REGION          Cloud Run region, e.g. asia-south1, us-central1, europe-west1
                           (default: where the dashboard runs. For a new one the gcloud
                           configuration's, or asked for)
  --service NAME           Cloud Run service name (default: phd-engineer). With another name this makes a
                           second dashboard (deploy/README.md, "A second dashboard in the same project")
  --bucket NAME            Cloud Storage bucket name (default: <project>-phd-files, and for a second
                           dashboard <project>-<service>-files)
  --objects gcs|s3         where the files live (default: where the running service keeps them;
                           gcs for a new service). s3: a bucket in Utho object storage, Amazon S3
                           or another service that speaks the S3 protocol (deploy/GOOGLE-UTHO.md)
  --s3-bucket NAME         with --objects s3: the bucket's name
  --s3-endpoint URL        with --objects s3: the storage's address, for a service other than Amazon,
                           e.g. https://innoida.utho.io (Utho's panel shows the one for your bucket)
  --s3-region NAME         with --objects s3 on Amazon: the bucket's region, e.g. ap-south-1
  --s3-addressing path|virtual   only if the storage refuses the default (deploy/CLOUDS.md)
                           The bucket's access key is asked for on the terminal when Secret Manager
                           does not hold it yet — never as a flag.
  --files-copied           the files are now in the store this run names: point the running
                           service at it. A Cloud Storage bucket that is not there stops the run.
                           Without this flag the deploy refuses to move a service
                           to another bucket, where its files are not.
  --database ID            Firestore database id (default: (default), and for a second dashboard the
                           service's name)
  --data-copied            the data is now in the database this run names: point the running service at
                           it. A database that is not there stops the run.
                           Without this flag the deploy refuses to move a service to another
                           database, where its data is not.
  --firestore-location L   where the database lives, if not the region (e.g. nam5, eur3)
  --url https://…          the address people will use, if you map a custom domain
                           (default: the address that Cloud Run gives the service)
  --allowed-emails a@x,b@y who may sign in with Google / GitHub without an invitation;
                           --allowed-emails "" removes the list (left out: the service keeps its list)
  --remove-sign-in P       turn off sign-in with P (google or github) on the service
  --accept-existing-rules  use the database even though Firebase security rules are published
                           for it — only once you have checked that none of them match the
                           collections the app uses (they start with "phd_"). Env: =1 only
  --identity app|firebase  who keeps the passwords (default: the running service's choice; app for
                           a new service). firebase: Firebase Authentication, email and password,
                           and Google when it is on in Firebase. The deploy only reads Firebase's
                           settings; its Web API key is asked for on the terminal, never a flag
                           (deploy/README.md, "Sign-in with Firebase Authentication")
  --firebase-project ID    with --identity firebase: the Firebase project, when it is not --project
  --min-instances N        keep N instances warm (default 0: scale to zero, a few seconds to wake)
  --max-instances N        (default 3)
  --memory SIZE            (default 1Gi)
  --concurrency N          requests one instance serves at a time (default 40). Each request
                           with a large upload can hold up to about 64 MiB of memory, so for many
                           uploads at once the memory should cover N x 64 MiB (deploy/README.md)
  --yes                    do not ask for confirmation
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --project) PROJECT="$2"; shift 2 ;;
    --region) REGION="$2"; shift 2 ;;
    --service) SERVICE="$2"; shift 2 ;;
    --bucket) BUCKET="$2"; shift 2 ;;
    --objects) OBJECTS="$2"; shift 2 ;;
    --s3-bucket) S3_BUCKET="$2"; shift 2 ;;
    --s3-endpoint) S3_ENDPOINT="${2%/}"; shift 2 ;;
    --s3-region) S3_REGION="$2"; shift 2 ;;
    --s3-addressing) S3_ADDRESSING="$2"; shift 2 ;;
    --files-copied) FILES_COPIED=1; shift ;;
    --database) DATABASE="$2"; shift 2 ;;
    --data-copied) DATA_COPIED=1; shift ;;
    --firestore-location) FIRESTORE_LOCATION="$2"; shift 2 ;;
    --url) PUBLIC_URL="$2"; shift 2 ;;
    --allowed-emails) ALLOWED_EMAILS="$2"; ALLOWED_EMAILS_GIVEN=1; shift 2 ;;
    --remove-sign-in)
      case "$2" in
        google) REMOVE_GOOGLE=1 ;;
        github) REMOVE_GITHUB=1 ;;
        *) echo "--remove-sign-in takes google or github, not '$2'." >&2; exit 2 ;;
      esac
      shift 2 ;;
    --accept-existing-rules) ACCEPT_EXISTING_RULES=1; shift ;;
    --identity) IDENTITY="$2"; IDENTITY_GIVEN=1; shift 2 ;;
    --firebase-project) FIREBASE_PROJECT="$2"; shift 2 ;;
    --min-instances) MIN_INSTANCES="$2"; shift 2 ;;
    --max-instances) MAX_INSTANCES="$2"; shift 2 ;;
    --memory) MEMORY="$2"; shift 2 ;;
    --concurrency) CONCURRENCY="$2"; CONCURRENCY_GIVEN=1; shift 2 ;;
    --yes|-y) ASSUME_YES=1; shift ;;
    -h|--help) usage; exit 0 ;;
    provision|release|configure|finish|status|uploads|all) STEP="$1"; shift ;;
    *) echo "Unknown option: $1" >&2; echo "Try: $0 --help" >&2; exit 2 ;;
  esac
done
if [ -n "$REMOVE_GOOGLE" ] && [ -n "$GOOGLE_CLIENT_ID" ]; then
  echo "You asked to turn off Google sign-in, and GOOGLE_OAUTH_CLIENT_ID is also set. Unset it (unset GOOGLE_OAUTH_CLIENT_ID) or leave out --remove-sign-in google." >&2; exit 2
fi
if [ -n "$REMOVE_GITHUB" ] && [ -n "$GITHUB_CLIENT_ID" ]; then
  echo "You asked to turn off GitHub sign-in, and GITHUB_OAUTH_CLIENT_ID is also set. Unset it (unset GITHUB_OAUTH_CLIENT_ID) or leave out --remove-sign-in github." >&2; exit 2
fi
if [ -n "$CONCURRENCY_GIVEN" ] && { ! [[ "$CONCURRENCY" =~ ^[1-9][0-9]{0,3}$ ]] || [ "$CONCURRENCY" -gt 1000 ]; }; then
  echo "--concurrency takes a whole number from 1 to 1000, not '$CONCURRENCY'." >&2; exit 2
fi
# >>> RULE: every value below is written into the service's settings, whose list is split on "@@",
# and into commands. Each is checked for the one shape it may have, here, before anything runs.
# The service account takes the service's name, and Google wants 6 to 30 characters there, the same as in a project id.
if ! [[ "$SERVICE" =~ $PROJECT_ID_RE ]]; then
  echo "--service takes a name of 6 to 30 lower-case letters, digits and hyphens, a letter first and no hyphen last, not '$SERVICE'." >&2; exit 2
fi
PUBLIC_URL="${PUBLIC_URL%/}"
if [ -n "$PUBLIC_URL" ] && ! [[ "$PUBLIC_URL" =~ $URL_RE ]]; then
  echo "--url takes the address people use, with https:// in front and nothing after the name, such as https://phd.example.com, not '$PUBLIC_URL'." >&2; exit 2
fi
if [ -n "$PREFIX" ] && ! [[ "$PREFIX" =~ ^[A-Za-z][A-Za-z0-9]{0,30}$ ]]; then
  echo "PHD_FIRESTORE_PREFIX takes up to 31 letters and digits, a letter first, not '$PREFIX'." >&2; exit 2
fi
case "$OBJECTS" in ""|gcs|s3) ;; *) echo "--objects takes gcs or s3, not '$OBJECTS'." >&2; exit 2 ;; esac
if [ -n "$S3_BUCKET" ] && ! [[ "$S3_BUCKET" =~ ^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$ ]]; then
  echo "--s3-bucket takes a bucket name: 3 to 63 lower-case letters, digits, dots and hyphens, not '$S3_BUCKET'." >&2; exit 2
fi
if [ -n "$S3_ENDPOINT" ] && ! [[ "$S3_ENDPOINT" =~ ^https://[A-Za-z0-9.-]+(:[0-9]{1,5})?$ ]]; then
  echo "--s3-endpoint takes the storage's address with https:// and no path, such as https://innoida.utho.io, not '$S3_ENDPOINT'." >&2; exit 2
fi
if [ -n "$S3_REGION" ] && ! [[ "$S3_REGION" =~ ^[a-z0-9-]{2,40}$ ]]; then
  echo "--s3-region takes a region name such as ap-south-1, not '$S3_REGION'." >&2; exit 2
fi
case "$S3_ADDRESSING" in ""|path|virtual) ;; *) echo "--s3-addressing takes path or virtual, not '$S3_ADDRESSING'." >&2; exit 2 ;; esac
if [ "$OBJECTS" = gcs ] && [ -n "$S3_BUCKET$S3_ENDPOINT$S3_REGION$S3_ADDRESSING" ]; then
  echo "--s3-bucket and the other S3 settings are for --objects s3, and this run says --objects gcs. Leave one of them out." >&2; exit 2
fi
case "$IDENTITY" in ""|app|firebase) ;; *) echo "--identity takes app or firebase, not '$IDENTITY'." >&2; exit 2 ;; esac
if [ -n "$FIREBASE_PROJECT" ] && ! [[ "$FIREBASE_PROJECT" =~ $PROJECT_ID_RE ]]; then
  echo "--firebase-project takes a project id: 6 to 30 lower-case letters, digits and hyphens, a letter first and no hyphen last, not '$FIREBASE_PROJECT'." >&2; exit 2
fi
if [ -n "$FIREBASE_PROJECT" ] && [ "$IDENTITY" = app ]; then
  echo "--firebase-project is for --identity firebase, and this run says --identity app. Leave one of them out." >&2; exit 2
fi
if [ "$IDENTITY" = firebase ] && [ -n "$GOOGLE_CLIENT_ID" ]; then echo "$GOOGLE_VIA_FIREBASE" >&2; exit 2; fi

# ── small helpers ────────────────────────────────────────────────────────────────────────────
if [ -t 1 ]; then B=$'\033[1m'; DIM=$'\033[2m'; RED=$'\033[31m'; GRN=$'\033[32m'; YLW=$'\033[33m'; Z=$'\033[0m'; else B=""; DIM=""; RED=""; GRN=""; YLW=""; Z=""; fi
say()  { printf '\n%s%s%s\n' "$B" "$*" "$Z"; }
ok()   { printf '  %s✓%s %s\n' "$GRN" "$Z" "$*"; }
note() { printf '  %s·%s %s\n' "$DIM" "$Z" "$*"; }
warn() { printf '  %s!%s %s\n' "$YLW" "$Z" "$*" >&2; }
die()  { printf '\n%sStopped:%s %s\n' "$RED" "$Z" "$*" >&2; exit 1; }

need() { command -v "$1" >/dev/null 2>&1 || die "'$1' is not installed. $2"; }

# Run a gcloud command that may report "already exists" — that is success here.
create() {
  local out
  if out="$("$@" 2>&1)"; then return 0; fi
  if printf '%s' "$out" | grep -qiE 'already exists|ALREADY_EXISTS|already enabled|is already'; then return 0; fi
  printf '%s\n' "$out" >&2
  return 1
}

# A freshly created service account or secret can take a few seconds to be visible to IAM.
# (With the tests' PHD_TEST_WAIT_SECONDS=0 it tries as often and waits no time in between.)
retry() {
  local n=0
  until "$@"; do
    n=$((n + 1))
    [ "$n" -ge 6 ] && return 1
    [ "$WAIT" = 0 ] || sleep $((n * 3))
  done
}

exists() { "$@" >/dev/null 2>&1; }

# Whether the gcloud error text in file $1 says that API $2 is off in the project.
api_off() { grep -qE 'SERVICE_DISABLED|has not been used in project' "$1" && grep -qF "$2" "$1"; }
APIS_ENABLED=""

# Sets DB_KIND to the type of Firestore database $1 (FIRESTORE_NATIVE or DATASTORE_MODE), or to ""
# when there is no such database. With "api-may-be-off" as $2 (only before step 1 has turned the
# Firestore API on), an answer that the API is off also counts as "": the steps that use the
# database read it again, without that allowance.
# >>> RULE: fails closed. Any other failure stops the deploy: a permission or network error must
# never read as "there is no database", which would skip the check of its security rules.
# >>> WHY the waits: once step 1 has turned the API on, Google can take a minute to spread that,
# and until then it still answers "off". Only in that case is the question asked again.
db_kind() {
  local err tries=0 why; err="$(mktemp)"
  while ! DB_KIND="$("${G[@]}" firestore databases describe --database="$1" --format='value(type)' 2>"$err")"; do
    DB_KIND=""
    # gcloud prints a Google API error as "<status>: <message>", or "HTTPError <code>: …" when it has no status.
    if grep -qE '(^|[^A-Z_])NOT_FOUND:|HTTPError 404' "$err"; then rm -f "$err"; return 0; fi
    if api_off "$err" firestore.googleapis.com; then
      if [ "${2:-}" = api-may-be-off ]; then rm -f "$err"; return 0; fi
      if [ -n "$APIS_ENABLED" ] && [ "$tries" -lt 5 ]; then
        tries=$((tries + 1))
        note "the Firestore API was just turned on and does not answer yet; asking again in $((tries * WAIT))s"
        sleep $((tries * WAIT)); continue
      fi
    fi
    why="$(tr -s '[:space:]' ' ' <"$err" | sed 's/^ //; s/ $//' | cut -c1-300)"; rm -f "$err"
    die "Could not tell whether Firestore database \"$1\" exists (${why:-gcloud gave no reason}). The deploy does not go on without knowing, because it must check the security rules of the database it uses. Check that you can see it: gcloud firestore databases describe --database=\"$1\" --project $PROJECT"
  done
  rm -f "$err"; DB_KIND="${DB_KIND//[[:space:]]/}"
}

# ── what we are deploying to ─────────────────────────────────────────────────────────────────
# Settles the region: the one that the person names, then the one where the dashboard runs, then the one that gcloud is set to.
# >>> WHY gcloud's comes last: it is about the whole computer and may be the region of other work. The run then found no dashboard
# there and made a second, empty one, and the one that people use was not updated (#card1998).
resolve_region() {
  [ -z "$REGION" ] || return 0
  local set runs
  set="$(gcloud config get-value run/region 2>/dev/null || true)"; [ "$set" != "(unset)" ] || set=""
  runs="$(gcloud --project "$PROJECT" --quiet run services list --filter="metadata.name~^$SERVICE\$" --format='value(metadata.labels."cloud.googleapis.com/location")' 2>/dev/null || true)"
  case "$runs" in
    "") REGION="$set" ;;
    *$'\n'*)
      case $'\n'"$runs"$'\n' in
        *$'\n'"$set"$'\n'*) REGION="$set" ;;
        *) die "$SERVICE runs in more than one region: ${runs//$'\n'/, }. Say which one this run is for: --region." ;;
      esac ;;
    *) REGION="$runs"
      [ -z "$set" ] || [ "$set" = "$runs" ] || note "$SERVICE runs in $runs, so this run is about that one. gcloud on this computer is set to $set; to use that region, add --region $set." ;;
  esac
  if [ -z "$REGION" ]; then
    if [ -t 0 ] && [ -z "$ASSUME_YES" ]; then
      printf 'Region [us-central1] (pick the one nearest you, e.g. asia-south1, europe-west1): '; read -r REGION
    fi
    REGION="${REGION:-us-central1}"
  fi
}

resolve_settings() {
  need gcloud "Open https://shell.cloud.google.com (it is already there), or install the Google Cloud CLI."
  need python3 "It ships with Cloud Shell and with the Google Cloud CLI."
  need curl "Install curl."
  [ -f "$INDEX_FILE" ] || die "Missing $INDEX_FILE — run this from a complete checkout."

  [ -n "$PROJECT" ] || PROJECT="$(gcloud config get-value project 2>/dev/null || true)"
  if [ -z "$PROJECT" ] || [ "$PROJECT" = "(unset)" ]; then
    [ -t 0 ] || die "No project. Pass --project <id>."
    printf 'Google Cloud project id: '; read -r PROJECT
  fi
  [ -n "$PROJECT" ] || die "No project. Pass --project <id>."

  resolve_region
  FIRESTORE_LOCATION="${FIRESTORE_LOCATION:-$REGION}"
  SA_NAME="$SERVICE"
  SA="${SA_NAME}@${PROJECT}.iam.gserviceaccount.com"
  SECRET_SETUP="${SERVICE}-setup-code"
  SECRET_CRON="${SERVICE}-cron-secret"
  SECRET_GOOGLE="${SERVICE}-google-oauth-secret"
  SECRET_GITHUB="${SERVICE}-github-oauth-secret"
  # An S3 bucket's access key (--objects s3): both halves are kept as secrets, as on the Mac mini.
  SECRET_S3_ID="${SERVICE}-s3-access-key-id"
  SECRET_S3_KEY="${SERVICE}-s3-secret-access-key"
  JOB="${SERVICE}-housekeeping"

  gcloud projects describe "$PROJECT" --format='value(projectNumber)' >/dev/null 2>&1 \
    || die "Cannot open project '$PROJECT'. Check the id, and that you are signed in: gcloud auth login"
  PROJECT_NUMBER="$(gcloud projects describe "$PROJECT" --format='value(projectNumber)')"
  # Cloud Run gives every service this stable address; knowing it before the first deploy lets
  # sign-in links be right from the first request.
  STABLE_URL="https://${SERVICE}-${PROJECT_NUMBER}.${REGION}.run.app"
  G=(gcloud --project "$PROJECT" --quiet)
  read_service
  SECRET_KEPT="$(service_secret)"; SECRET_MAIN="${SECRET_KEPT:-${SERVICE}-secret:latest}"
  read_others
  guard_region
  resolve_place
  resolve_files
  resolve_identity

  # The default database of an older project can be in Datastore mode, which this app cannot use
  # and which cannot be converted once it holds data. A named database sits beside it instead.
  # Decided HERE, not in the Firestore step, so every step (and every re-run) agrees on the name.
  # (`status` does not touch the database, so it does not ask.)
  if [ "$DATABASE" = "(default)" ] && [ "$STEP" != status ]; then
    db_kind "(default)" api-may-be-off
    if [ "$DB_KIND" = "DATASTORE_MODE" ]; then
      DATABASE="$SERVICE"
      DATABASE_NOTE="the (default) database is in Datastore mode, so a separate one is used"
    fi
  fi
}

# Sets SERVICE_JSON to the running service as gcloud describes it, or to "" when there is none yet (also when step 1 has not turned
# the Cloud Run API on). Read once: every "what does it have now" below looks at the same answer.
# >>> RULE: fails closed, like db_kind. A permission or network error must never read as "a new service": the run would put the
# defaults in place of the database, the files and the address that the dashboard has (#card1998).
read_service() {
  local err why; err="$(mktemp)"
  if ! SERVICE_JSON="$("${G[@]}" run services describe "$SERVICE" --region "$REGION" --format=json 2>"$err")"; then
    SERVICE_JSON=""
    # `status` changes nothing and answers without knowing.
    if [ "$STEP" != status ] && ! grep -qF 'Cannot find service' "$err" && ! api_off "$err" run.googleapis.com; then
      why="$(tr -s '[:space:]' ' ' <"$err" | sed 's/^ //; s/ $//' | cut -c1-300)"; rm -f "$err"
      die "Could not read the service $SERVICE in $REGION (${why:-gcloud gave no reason}). The deploy does not go on without knowing whether there is one, because it keeps the database, the files and the address that a running dashboard has. Nothing was changed. Check that you can see it: gcloud run services describe $SERVICE --region $REGION --project $PROJECT"
    fi
  fi
  rm -f "$err"
  use_version
}

# gcloud describes a service with the settings of its newest version. This puts those of the version that people use in their place, in
# SERVICE_JSON, and sets
#   NEWEST_JSON  the service as gcloud describes it. An update puts its settings on top of these (service_settings)
#   SHARE        the percent of the traffic that a new version gets
#   OLDER        what a person has to know in the console when people use an older version. Empty when they use the newest one
# >>> WHY: the newest version may be one that never started, or one that gets no traffic. After a move of the data whose version did not
# start, the next plain update took the new place for the dashboard's and finished the move without a word. People found the data of days
# ago, and the clean-up deleted the files that had come in since (#card2010).
NEWEST_JSON="" SHARE="" UNDO="" RESTORE="" OLDER=""
use_version() {
  local used newest unused version all lost="" moved="" err why
  NEWEST_JSON="$SERVICE_JSON"
  { read -r SHARE; read -r used; read -r newest; read -r unused; } < <(service_versions || true) || true
  SHARE="${SHARE:-100}"
  [ -n "$used" ] || return 0
  err="$(mktemp)"
  if version="$("${G[@]}" run revisions describe "$used" --region "$REGION" --format=json 2>"$err")" && all="$(version_settings "$version" 2>"$err")"; then
    rm -f "$err"
    { IFS= read -r SERVICE_JSON; IFS= read -r UNDO; IFS= read -r RESTORE; read -r lost; read -r moved; } <<<"$all" || true
    note "People use version $used of $SERVICE. The newest one, $newest, $unused. So this run starts from what $used has: its database, its files, its address and its size."
    OLDER=" The console starts from the settings of the newest version, which people do not use. So give the other settings the values that $used has, too. This shows them: gcloud run revisions describe $used --region $REGION --project $PROJECT"
    case "$STEP" in status|uploads) return 0 ;; esac      # they write nothing on the service
    [ -z "$lost" ] || die "This script cannot write $lost into a new version of $SERVICE as $used has it. Nothing was changed. Open the service in the Cloud Run console, give $lost the value that $used has, then run this again.$OLDER"
    [ -z "$moved" ] || warn "$used has the encryption key as a plain setting (PHD_SECRET), and $newest reads it from a secret. A new version reads it from there too. Make sure first that the secret holds the same key. With another one everybody is signed out, and the saved Git accounts do not open."
    return 0
  fi
  why="$(tr -s '[:space:]' ' ' <"$err" | sed 's/^ //; s/ $//' | cut -c1-300)"; rm -f "$err"; why="${why:-gcloud gave no reason}"
  [ "$STEP" = status ] || die "Could not read version $used of $SERVICE, the one that people use ($why). The deploy does not go on without it, because it keeps the database, the files and the address that this version has. Nothing was changed. Check that you can see it: gcloud run revisions describe $used --region $REGION --project $PROJECT"
  warn "Could not read version $used of $SERVICE, the one that people use ($why). The check asks the address that the newest one, $newest, has."
}

# What the service says about its versions, one per line: the percent of the traffic that goes to the newest one, whichever that is (so
# also to the one that this run makes), the version that most people use, the newest one, and why people do not use that one. The last
# three are empty when people use the newest one, and when none has started yet: then its settings are the only ones.
service_versions() {
  SERVICE_JSON="$SERVICE_JSON" python3 - <<'PY'
import json, os
share, used, newest, unused = 100, "", "", ""
try:
    s = json.loads(os.environ["SERVICE_JSON"])
    if s["spec"].get("traffic"):
        share = sum(t.get("percent") or 0 for t in s["spec"]["traffic"] if t.get("latestRevision"))
    now, gets = s.get("status") or {}, {}
    ready, last = now.get("latestReadyRevisionName") or "", now.get("latestCreatedRevisionName") or ""
    for t in now.get("traffic") or []:
        name = t.get("revisionName") or ready
        gets[name] = gets.get(name, 0) + (t.get("percent") or 0)
    most = max(gets, key=lambda name: (gets[name], name == last)) if any(gets.values()) else ready
    if most and last and most != last:
        used, newest = most, last
        unused = "has not started" if last != ready else f"gets {gets.get(last, 0)} percent of the traffic"
except Exception:
    pass
print(share, used, newest, unused, sep="\n")
PY
}

# The service with the settings of version $1 (gcloud's description of it) in place of the newest one's. Then, one per line:
#   UNDO     what says where the files and the passwords are, and is different in the newest version: names to take off
#   RESTORE  those of them that this script never writes, as the version that people use has them
#   the name of a setting that an update would lose, because this script cannot write it as that version has it: one from a secret, or with
#   a sign that splits the list, and the encryption key when it is a plain setting (it would stand on a command line)
#   "1" when the encryption key is a plain setting there, and the newest version reads it from a secret, which an update then does too
# >>> WHY: an update puts its settings on top of the newest version's. After a move to S3 whose version did not start, the service would
# name two buckets, after a switch to Firebase the passwords would be looked for there, and with another key nobody's Git account opens.
version_settings() {
  SERVICE_JSON="$SERVICE_JSON" VERSION_JSON="$1" GITHUB_OFF="$REMOVE_GITHUB${IDENTITY%firebase}" python3 - <<'PY'
import json, os, sys
by_hand = ["PHD_DB_BACKEND", "PHD_GCS_PREFIX", "PHD_S3_PREFIX"]
places = by_hand + ["PHD_GCS_BUCKET", "PHD_S3_BUCKET", "PHD_S3_ENDPOINT", "PHD_S3_REGION", "PHD_S3_ADDRESSING", "AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY",
                    "PHD_IDENTITY", "PHD_FIREBASE_PROJECT", "PHD_FIREBASE_GOOGLE", "PHD_FIREBASE_API_KEY"]
notes = lambda of: (of.get("metadata") or {}).get("annotations") or {}
def settings(of):
    return {e["name"]: e for c in of["spec"]["containers"] for e in c.get("env") or [] if e.get("value") or "valueFrom" in e}
try:
    s, version = json.loads(os.environ["SERVICE_JSON"]), json.loads(os.environ["VERSION_JSON"])
    top = s["spec"]["template"]
    newest, used, restore, lost = settings(top), settings(version), [], ""
    undo = [name for name in places if name in newest and newest[name] != used.get(name)]
    # GitHub through Firebase works only while Firebase keeps the passwords. `--identity app` takes its key off together with Firebase, so
    # when Firebase goes back, the key goes back with it. A key that only --remove-sign-in took off stays off. It may stand on gcloud's
    # command line, because every browser that opens the sign-in page gets it (deploy/README.md).
    keeps = lambda of: str(of.get("PHD_IDENTITY", {}).get("value") or "").strip().lower() == "firebase"
    if keeps(used) and not keeps(newest) and not os.environ["GITHUB_OFF"]:
        by_hand.append("PHD_FIREBASE_GITHUB_WEB_KEY")
    for name in by_hand:
        if name in used and used[name] != newest.get(name):
            value = used[name].get("value") or ""
            if not value or "@@" in value or "\n" in value or "valueFrom" in newest.get(name, {}):
                lost = name
            else:
                restore.append(f"{name}={value}")
    key, now = used.get("PHD_SECRET", {}), newest.get("PHD_SECRET", {})
    moved = "1" if key.get("value") and "valueFrom" in now else ""
    if key.get("value") and key != now and "valueFrom" not in now:
        lost = "PHD_SECRET"
    # gcloud refuses a plain setting in place of one that the newest version reads from a secret. The checks for that have to see it.
    for name, e in used.items():
        if "valueFrom" in newest.get(name, {}) and "valueFrom" not in e:
            del e["value"]
            e["valueFrom"] = newest[name]["valueFrom"]
    aliases = ",".join(a for a in (notes(of).get("run.googleapis.com/secrets") for of in (top, version)) if a)
    s["spec"]["template"] = {"metadata": {"annotations": {**notes(version), "run.googleapis.com/secrets": aliases}}, "spec": version["spec"]}
except Exception:
    sys.exit("gcloud's answer is not a description of it")
print(json.dumps(s), ",".join(undo), "@@".join(restore), lost, moved, sep="\n")
PY
}

# From where a service reads PHD_SECRET, the key of the stored Git credentials and of the sign-in sessions, in the words of --update-secrets:
# NAME:VERSION, or projects/NUMBER/secrets/NAME:VERSION for a secret of another project (gcloud keeps an alias for one). "?": the key
# stands on the service itself, as a plain value. Empty: none, or no service yet.
# >>> WHY it is read, and not always SERVICE-secret: an update that names another secret, or another version of it, signs everybody out
# and makes the stored credentials unreadable. A dashboard at a second address uses the first one's (guard_others).
service_secret() {
  SERVICE_JSON="$SERVICE_JSON" python3 - "projects/$PROJECT_NUMBER/secrets/" <<'PY'
import json, os, sys
try:
    t = json.loads(os.environ["SERVICE_JSON"])["spec"]["template"]
    aliases = ((t.get("metadata") or {}).get("annotations") or {}).get("run.googleapis.com/secrets", "")
    aliases = dict(a.strip().split(":", 1) for a in aliases.split(",") if ":" in a)
    key = [e for c in t["spec"].get("containers", []) for e in c.get("env", []) or [] if e.get("name") == "PHD_SECRET"][0]
    if "valueFrom" in key:
        ref = key["valueFrom"]["secretKeyRef"]
        print(aliases.get(ref["name"], ref["name"]).replace(sys.argv[1], "") + ":" + (ref.get("key") or "latest"))
    elif str(key.get("value") or "").strip():
        print("?")
except Exception:
    pass
PY
}

# Whether the dashboard in $1 (gcloud's description of it) reads the encryption secret that this one reads. Then the two are one dashboard
# at two addresses, because a dashboard of its own has a secret of its own (guard_others). The version makes no difference. A key that
# stands on the service as a plain value ("?") is not compared.
same_key() { # json
  case "$SECRET_KEPT" in ""|"?") return 1 ;; esac
  local key; key="$(SERVICE_JSON="$1" service_secret)"
  [ "${key%:*}" = "${SECRET_KEPT%:*}" ]
}

# Sets OTHERS to the other dashboards of this project, in every region: the name of each, its region and gcloud's description of it (JSON),
# one per line. A service is a dashboard when it has PHD_MODE, which each run of this script writes, or a bucket. OTHERS_WHY is the reason
# when gcloud did not say, or not for every region (guard_others decides what that means). Then
#   OTHER      the first of them that has another name
#   SAME       the region of one that has this name, and SAME_JSON its description (guard_region)
#   OWN_NAMES  1 when the database and the bucket of a new dashboard get its name, because the short names belong to another one
OTHERS="" OTHER="" OTHERS_WHY="" SAME="" SAME_JSON="" OWN_NAMES=""
read_others() {
  # `uploads` needs the list only to say where the dashboard runs, when it is not here (guard_region).
  if [ "$STEP" = status ] || { [ "$STEP" = uploads ] && [ -n "$SERVICE_JSON" ]; }; then return 0; fi
  local all err name where json database prefix first=""; all="$(mktemp)"; err="$(mktemp)"
  if "${G[@]}" run services list --format=json >"$all" 2>"$err"; then
    OTHERS="$(python3 - "$SERVICE" "$REGION" "$all" 2>/dev/null <<'PY'
import json, sys
name, region, path = sys.argv[1:4]
for s in json.load(open(path, encoding="utf-8")):
    at = s["metadata"]
    where = (at.get("labels") or {}).get("cloud.googleapis.com/location", "")
    runs = ((s.get("spec") or {}).get("template") or {}).get("spec") or {}
    has = {e.get("name") for c in runs.get("containers") or [] for e in c.get("env") or []}
    if (at["name"], where) != (name, region) and has & {"PHD_MODE", "PHD_GCS_BUCKET", "PHD_S3_BUCKET"}:
        print(at["name"], where, json.dumps(s), sep="\n")
PY
)" || { OTHERS=""; OTHERS_WHY="gcloud's list of the services could not be read"; }
    # gcloud only warns when a region is silent, and ends well. A dashboard that is not on the list may be there.
    if grep -qF 'did not respond' "$err"; then OTHERS_WHY="$(tr -s '[:space:]' ' ' <"$err" | sed 's/^ //; s/ $//' | cut -c1-300)"; fi
  elif ! api_off "$err" run.googleapis.com; then
    OTHERS_WHY="$(tr -s '[:space:]' ' ' <"$err" | sed 's/^ //; s/ $//' | cut -c1-300)"; OTHERS_WHY="${OTHERS_WHY:-gcloud gave no reason}"
  fi
  rm -f "$all" "$err"
  while read -r name && read -r where && IFS= read -r json; do
    if [ "$name" = "$SERVICE" ]; then
      [ -n "$SAME" ] || { SAME="$where"; SAME_JSON="$json"; }
      continue
    fi
    OTHER="${OTHER:-$name}"
    { read -r database; read -r prefix; } < <(SERVICE_JSON="$json" service_place || true) || true
    [ "${database:-(default)}|${prefix:-phd}" != "(default)|phd" ] || first=1
  done <<<"$OTHERS"
  # >>> WHY phd-engineer is different: it is the usual first dashboard, and the short names are its places. Deleted and deployed again
  # beside a second one, it came up empty on new ones, and its data lay in "(default)" (#card1998).
  if [ -n "$OTHER" ] && { [ -n "$first" ] || [ "$SERVICE" != phd-engineer ]; }; then OWN_NAMES=1; fi
}

# The flags that say for which dashboard a command is. Without --service it is for the one called phd-engineer.
flags_for() { # service region
  printf -- '--project %s --region %s' "$PROJECT" "$2"; [ "$1" = phd-engineer ] || printf -- ' --service %s' "$1"
  # Somebody looked at the rules of this database by hand. Without this flag each later run stops there again.
  [ "$ACCEPT_EXISTING_RULES" != 1 ] || printf -- ' --accept-existing-rules'
}
# The flags that name a place for the files.
files_flags() { # store gcs-bucket s3-bucket s3-endpoint s3-region s3-addressing
  if [ "$1" != s3 ]; then printf -- ' --bucket %s' "$2"; return 0; fi
  printf -- ' --objects s3 --s3-bucket %s' "$3"
  [ -z "$4" ] || printf -- ' --s3-endpoint %s' "$4"
  [ -z "$5" ] || printf -- ' --s3-region %s' "$5"
  [ -z "$6" ] || printf -- ' --s3-addressing %s' "$6"
}

# Those of the settings that are read from a secret, so that this script cannot see them ("?"): "A", "A and B", or nothing.
from_secret() { # name value name value …
  local names=""
  while [ $# -gt 1 ]; do [ "$2" != "?" ] || names="${names:+$names and }$1"; shift 2; done
  printf '%s' "$names"
}
# What a person does about them.
make_plain() { # service names
  local as="a plain variable with the same value"; case "$2" in *" and "*) as="plain variables with the same values" ;; esac
  printf 'Open the service %s in the Cloud Run console, make %s %s, then run this again.' "$1" "$2" "$as"
}

# For guard_others and second_address, whose variables it sets: where the dashboard in $1 (gcloud's description of it) keeps its data.
# `project` is empty for this run's own, as CUR_PROJECT is.
# >>> WHY the project counts: a dashboard that somebody made by hand can have its data in another one. By the names alone it was the same
# dashboard, and a new one with an empty database was put on its files, which the clean-up of the new one then deletes (#card2010).
data_of() { # json
  local skipped
  { read -r database; read -r prefix; for skipped in address memory cpu requests min max; do read -r skipped; done; read -r project; } < <(SERVICE_JSON="$1" service_place || true) || true
  case "$project" in "$PROJECT"|"$PROJECT_NUMBER") project="" ;; esac
}

# How the dashboard in $1 (gcloud's description of it) is opened at a second address: $3 with the flags that name its places, or why
# this script cannot do it.
# >>> WHY not the flags in every case: the next run compares the places again (guard_others). No option names a folder inside the bucket
# or another project, and "?" is no name, so the flags led to the same refusal with the same flags (#card2010).
second_address() { # json "NAME (REGION)" "… run this again with "
  local store gcs s3 endpoint region addressing folder s3folder database prefix project names bucket cannot="This script cannot open the same dashboard at a second address"
  { read -r store; read -r gcs; read -r s3; read -r endpoint; read -r region; read -r addressing; read -r folder; read -r s3folder; } < <(SERVICE_JSON="$1" service_files || true) || true
  data_of "$1"
  local settings=(PHD_OBJECTS_BACKEND "$store" PHD_FIRESTORE_DATABASE "$database" PHD_FIRESTORE_PREFIX "$prefix" PHD_GCP_PROJECT "$project")
  if [ "$store" = s3 ]; then
    bucket="$s3"; folder="$s3folder"
    settings+=(PHD_S3_BUCKET "$s3" PHD_S3_ENDPOINT "$endpoint" PHD_S3_REGION "$region" PHD_S3_ADDRESSING "$addressing")
  else
    bucket="$gcs"
    settings+=(PHD_GCS_BUCKET "$gcs")
  fi
  names="$(from_secret "${settings[@]}")"
  if [ -n "$project" ] && [ "$project" != "?" ]; then
    printf '%s: its data is in the project %s, and this script uses only databases of the project that it deploys to.' "$cannot" "$project"
  elif [ -n "$folder" ]; then
    printf '%s: its files are in a folder inside the bucket, and no option names a folder. The service that runs can get another address without a second one: deploy/README.md, "Your own domain".' "$cannot"
  elif [ -n "$names" ]; then
    printf '%s yet, because it reads %s from a secret. %s' "$cannot" "$names" "$(make_plain "$2" "$names")"
  elif [ -z "$bucket" ] || { [ "$store" != gcs ] && [ "$store" != s3 ]; }; then
    printf '%s: its files are not in a bucket that this script knows.' "$cannot"
  else
    printf '%s--database "%s"%s' "$3" "${database:-(default)}" "$(files_flags "$store" "$gcs" "$s3" "$endpoint" "$region" "$addressing")"
    [ "${prefix:-phd}" = "${PREFIX:-phd}" ] || printf ', with PHD_FIRESTORE_PREFIX=%s in front of the command' "${prefix:-phd}"
    printf '.'
  fi
}

# >>> RULE: a service of this name in another region is the same dashboard to whoever types the command, and mostly the region is the
# mistake. A run that would put a second one beside it stops, unless it names the data and the files. Without this the new one came
# up empty when a second dashboard was there, or when the running one has places of its own (#card1998).
# >>> RULE: `uploads` makes no service. It takes the address and the bucket from the one that runs, so without one it stops, unless both
# are named. It gave a bucket a rule for an address where nothing runs, and said that all was well (#card2010).
guard_region() {
  [ -z "$SERVICE_JSON" ] || return 0
  if [ "$STEP" = uploads ]; then
    if [ -n "$PUBLIC_URL" ] && [ -n "$BUCKET$S3_BUCKET" ]; then return 0; fi
    local where="Name the right one with --region and --service."
    if [ -n "$SAME" ]; then where="It runs in $SAME: run this again with --region $SAME."
    elif [ -n "$OTHERS_WHY" ]; then where="Where it runs could not be read ($OTHERS_WHY). Run this again with its --region."; fi
    die "There is no service $SERVICE in $REGION. This step takes the address and the bucket from the service that runs. Nothing was changed.
  $where
  To set up a bucket without a service, name both: --url https://… and --bucket NAME."
  fi
  if [ -z "$SAME" ] || { [ -n "$DATABASE" ] && [ -n "$BUCKET$S3_BUCKET" ]; }; then return 0; fi
  die "$SERVICE runs in $SAME, and this run is for $REGION, where it would make a second one. Nothing was changed.
  To update the one that runs, run this again with --region $SAME.
  $(second_address "$SAME_JSON" "$SERVICE ($SAME)" "To open the same dashboard in $REGION as well, for example to move it there, run this again with ")"
}

# Where the running service keeps its data, at which address people open it and how big it is, one per line: database, prefix of the
# collections, address, memory, CPUs, requests at a time, smallest and largest number of instances, and the Google Cloud project of the
# database. Empty: not set, or no service yet. "?": read from a secret, which this script cannot see. A setting that is there with no
# value is not set: the app reads it so (src/lib/config.ts), and gcloud shows it with a name only.
# >>> WHY these three names: a service that has one of them is a dashboard (read_others), and what it does not name is the app's default.
# PHD_MODE alone is not enough: a service made by hand works without it, and an update moved its data to a new, empty database (#card2010).
# A service that the Cloud Run button has just made has none of them, and gets this script's defaults in `finish`.
service_place() {
  SERVICE_JSON="$SERVICE_JSON" python3 - <<'PY'
import json, os, re
env, size = {}, [""] * 5
try:
    t = json.loads(os.environ["SERVICE_JSON"])["spec"]["template"]
    for c in t["spec"].get("containers", []):
        for e in c.get("env", []) or []:
            env[e.get("name")] = "?" if "valueFrom" in e else " ".join(str(e.get("value") or "").split())
    if env.keys() & {"PHD_MODE", "PHD_GCS_BUCKET", "PHD_S3_BUCKET"}:
        env["PHD_FIRESTORE_DATABASE"] = env.get("PHD_FIRESTORE_DATABASE") or "(default)"
        notes = (t.get("metadata") or {}).get("annotations") or {}
        limits = (t["spec"]["containers"][0].get("resources") or {}).get("limits") or {}
        cpu = re.sub(r"^(\d+)000m$", r"\1", str(limits.get("cpu", "")))      # "1000m" is Google's other way to write 1
        size = [limits.get("memory", ""), cpu, t["spec"].get("containerConcurrency", ""),
                notes.get("autoscaling.knative.dev/minScale", 0), notes.get("autoscaling.knative.dev/maxScale", "")]
    if env.get("PHD_FIRESTORE_DATABASE"):      # also one that stands alone, set by hand: the app takes "phd" then, too
        env["PHD_FIRESTORE_PREFIX"] = env.get("PHD_FIRESTORE_PREFIX") or "phd"
except Exception:
    pass
for name in ("PHD_FIRESTORE_DATABASE", "PHD_FIRESTORE_PREFIX", "PHD_PUBLIC_URL"):
    print(env.get(name, ""))
for value in size:
    print(value)
print(env.get("PHD_GCP_PROJECT") or env.get("GOOGLE_CLOUD_PROJECT") or env.get("GCLOUD_PROJECT") or "")
PY
}

# Stops the run when $2, what the running service has in the setting $1, is read from a secret ("?").
# >>> RESTRICTION: for each setting that this run writes as a plain one. gcloud refuses to put one in place of a setting that is read from
# a secret, and it says so only at the release, when the steps before it have run.
guard_plain() {
  [ "$2" != "?" ] || die "The running service reads $1 from a secret, which this script cannot see, and this run writes it as a plain setting. Nothing was changed. Open the service in the Cloud Run console, make $1 a plain variable with the same value, then run this again.$OLDER"
}

# Settles the database, the prefix of its collections, the address and the size of the instances. Left out: the running service's,
# one by one (the merge rule above); for a new service, the defaults.
# >>> WHY: "run it again, it is safe to repeat" is what Settings → Cloud says. Without this, a run without --database moved the
# dashboard to the empty (default) database, and the next clean-up found every picture in the bucket unused (#card1998).
resolve_place() {
  local memory="" cpu="" requests="" min="" max="" own="(default)"
  CUR_DATABASE="" CUR_PREFIX="" CUR_URL="" CUR_PROJECT=""
  { read -r CUR_DATABASE; read -r CUR_PREFIX; read -r CUR_URL; read -r memory; read -r cpu; read -r requests; read -r min; read -r max; read -r CUR_PROJECT; } \
    < <(service_place || true) || true
  case "$CUR_PROJECT" in "$PROJECT"|"$PROJECT_NUMBER") CUR_PROJECT="" ;; esac      # named only when it is another one (guard_data)
  CUR_URL="${CUR_URL%/}"
  case "$STEP" in
    # Asks the address, and says what stands there: it must answer for a service whose settings make no sense, too.
    status) [[ "$CUR_URL" =~ $URL_RE ]] || CUR_URL="" ;;
    # Touches only the bucket, which is told the address.
    uploads) [ "$CUR_URL" != "?" ] || [ -n "$PUBLIC_URL" ] || die "The running service reads its address (PHD_PUBLIC_URL) from a secret, which this script cannot see. Pass it: --url https://…" ;;
    # "(default)" is the exception: then the setting is only taken off (service_settings).
    *)
      [ "$DATABASE" = "(default)" ] || guard_plain PHD_FIRESTORE_DATABASE "$CUR_DATABASE"
      guard_plain PHD_FIRESTORE_PREFIX "$CUR_PREFIX"; guard_plain PHD_PUBLIC_URL "$CUR_URL"; guard_plain PHD_GCP_PROJECT "$CUR_PROJECT"
      local listed="" google="" github=""
      { read -r listed; read -r google; read -r github; } < <(service_sign_in || true) || true
      [ -z "$ALLOWED_EMAILS" ] || [ "$listed" != set ] || guard_plain PHD_ALLOWED_EMAILS "?"
      [ -z "$GOOGLE_CLIENT_ID" ] || [ "$google" != set ] || guard_plain GOOGLE_OAUTH_CLIENT_ID "?"
      [ -z "$GITHUB_CLIENT_ID" ] || [ "$github" != set ] || guard_plain GITHUB_OAUTH_CLIENT_ID "?" ;;
  esac
  # Beside another dashboard of the project a new one gets a database of its own, named after the service, and a bucket (resolve_files).
  # Whoever names another prefix has a place of their own in "(default)" already.
  [ -z "$OWN_NAMES" ] || [ -n "$PREFIX" ] || own="$SERVICE"
  DATABASE="${DATABASE:-${CUR_DATABASE:-$own}}"; PREFIX="${PREFIX:-${CUR_PREFIX:-phd}}"
  MEMORY="${MEMORY:-${memory:-1Gi}}"; CPU="${cpu:-1}"; CONCURRENCY="${CONCURRENCY:-${requests:-40}}"
  local urls="" wide=""
  { read -r _; read -r wide; read -r _; read -r urls; } < <(service_wide || true) || true
  # A larger limit that only the service as a whole has: with the usual 3 on the new version it would not count any more.
  if [ -z "$max" ] && [ "${wide:-0}" -gt 3 ] 2>/dev/null; then max="$wide"; fi
  MIN_INSTANCES="${MIN_INSTANCES:-${min:-0}}"; MAX_INSTANCES="${MAX_INSTANCES:-${max:-3}}"
  # >>> WHY: a project from before 2024 may not have the stable address, and only the service itself says so. The first run writes that
  # address all the same. When it broke off while it waited for an answer, each later run kept an address that nobody has (#card2010).
  case " $urls " in
    "  "|*" $STABLE_URL "*) ;;
    *) if [ "$CUR_URL" = "$STABLE_URL" ] && [ "$STEP" != status ]; then CUR_URL=""; fi
       STABLE_URL="${urls%% *}" ;;
  esac
  URL_GIVEN="$PUBLIC_URL"
  PUBLIC_URL="${PUBLIC_URL:-${CUR_URL:-$STABLE_URL}}"
  [[ "$PUBLIC_URL" =~ $URL_RE ]] \
    || die "The running service names \"$PUBLIC_URL\" as the address people use (PHD_PUBLIC_URL), and that is not an address with https:// in front and nothing after the name. Nothing was changed. Say the right one: --url https://phd.example.com, or --url $STABLE_URL for the one that Cloud Run gave it."
  [[ "$CUR_URL" =~ $URL_RE ]] || CUR_URL=""      # no way back to half an address (wait_until_up)
}

# What is set on the service as a whole, and not on one version of it, one per line: the smallest and the largest number of instances, the
# number when somebody set it by hand, and the addresses that Cloud Run gave the service, with a space between them. Empty: not set, or
# no service yet. No option of this script changes the first three.
service_wide() {
  SERVICE_JSON="$SERVICE_JSON" python3 - <<'PY'
import json, os
notes, urls = {}, []
try:
    notes = json.loads(os.environ["SERVICE_JSON"])["metadata"].get("annotations") or {}
    urls = json.loads(notes.get("run.googleapis.com/urls") or "[]")
except Exception:
    pass
print(notes.get("run.googleapis.com/minScale", ""))
print(notes.get("run.googleapis.com/maxScale", ""))
print(notes.get("run.googleapis.com/manualInstanceCount", "") if notes.get("run.googleapis.com/scalingMode") == "manual" else "")
print(*urls)
PY
}

database_name() { if [ "$1" = "?" ]; then printf 'a database whose name is read from a secret'; else printf 'database "%s"' "$1"; fi; }

# >>> RULE: a deploy never points a running service at another database, or at other collections in it, unless --data-copied says that
# the data is there. This is the other half of guard_files_store. People would find an empty dashboard, and there would be no way back:
# the files stay in the bucket, and the daily clean-up deletes the ones that the NEW database does not know, skill files from the first
# night on (#card1998). `provision` does not ask: it makes the database that the data is then copied to.
# >>> WHY a database of another project stops the run, and is not kept: every step here, the check of the security rules too, looks at the
# project that this run deploys to. The run would vouch for a database that nobody uses, and say nothing about the one that is used.
DATA_CHECKED=""
guard_data() {
  [ -z "$DATA_CHECKED" ] || return 0
  DATA_CHECKED=1
  [ -n "$CUR_DATABASE" ] || return 0      # no service yet, or none that this script set up: nothing to leave behind
  local now want files="" keep="run again without the new database or prefix. An update keeps the service's own by itself."
  now="$(data_place "$CUR_DATABASE" "$CUR_PREFIX")${CUR_PROJECT:+ of the project $CUR_PROJECT}"; want="$(data_place "$DATABASE" "$PREFIX")${CUR_PROJECT:+ of the project $PROJECT}"
  [ "$now" != "$want" ] || return 0
  if [ -n "$CUR_PROJECT" ]; then
    keep="this script cannot update the service then, because it sets up only the project that it deploys to."
    # Not when people use an older version (use_version): the commands would bring the settings of the newest one into use.
    [ -n "$OLDER" ] || keep="$keep These two commands bring the new version of the app and change no setting:
    node \"$HERE/pack-agent.mjs\"
    gcloud run deploy $SERVICE --source \"$APP_DIR\" --region $REGION --project $PROJECT"
  fi
  # The files stay in the same place: then the clean-up is the danger.
  [ "$(store_name "$CUR_OBJECTS" "$CUR_GCS" "$CUR_S3_BUCKET" "$CUR_S3_ENDPOINT" "$CUR_S3_REGION")" != "$(store_name "$OBJECTS" "$BUCKET" "$S3_BUCKET" "$S3_ENDPOINT" "$S3_REGION")" ] || files=1
  if [ -z "$DATA_COPIED" ]; then
    die "The running service keeps its data in $now. This run would point it at $want, where that data is not: people would find an empty dashboard${files:+, and the daily clean-up would delete the files that belong to the old data, for good}. Nothing was changed.
  To keep the data where it is: $keep
  To move it: copy the data first (deploy/README.md, \"Moving to another database\"), then run again with --data-copied.
  To start empty: make a second dashboard beside this one, with --service NAME."
  fi
  # >>> WHY asked here: step 2 makes a database that is missing. With a slip in the name people would get an empty dashboard (#card2010).
  db_kind "$DATABASE"
  [ -n "$DB_KIND" ] || die "There is no database \"$DATABASE\" in $PROJECT${DATABASE_NOTE:+ ($DATABASE_NOTE)}, so the data cannot be in it. Nothing was changed. Look at the name: gcloud firestore databases list --project $PROJECT shows the ones that are there. How to make a new one and copy the data to it: deploy/README.md, \"Moving to another database\"."
  warn "the service moves from $now to $want (--data-copied): what was not copied there will show as missing${files:+, and the daily clean-up deletes its files}"
}

# The running service's allow-list and client ids, one per line (empty: not set, or no service yet).
# >>> WHY of the newest version: what a run does not name stays as that one has it (service_settings), and the screen says how it ends.
service_sign_in() {
  SERVICE_JSON="$NEWEST_JSON" python3 - <<'PY'
import json, os
env = {}
try:
    for c in json.loads(os.environ["SERVICE_JSON"])["spec"]["template"]["spec"].get("containers", []):
        for e in c.get("env", []) or []:
            env[e.get("name")] = "set" if "valueFrom" in e else " ".join(str(e.get("value") or "").split())
except Exception:
    pass
for name in ("PHD_ALLOWED_EMAILS", "GOOGLE_OAUTH_CLIENT_ID", "GITHUB_OAUTH_CLIENT_ID"):
    print(env.get(name, ""))
# Only that it is there: the value is a key.
print("set" if env.get("PHD_FIREBASE_GITHUB_WEB_KEY") else "")
PY
}

# Where the running service keeps its files, one per line: the store (gcs, s3 or empty), the Cloud
# Storage bucket, then the S3 bucket, endpoint, region and addressing, then the folder inside each of
# the two buckets. Empty: not set, or no service yet. "?": read from a secret, which this script cannot see.
# >>> WHY the store is worked out as the app does (lib/config.ts): a service an older version of this
# script deployed names no store, only a bucket.
service_files() {
  SERVICE_JSON="$SERVICE_JSON" python3 - <<'PY'
import json, os
env = {}
try:
    for c in json.loads(os.environ["SERVICE_JSON"])["spec"]["template"]["spec"].get("containers", []):
        for e in c.get("env", []) or []:
            env[e.get("name")] = "?" if "valueFrom" in e else " ".join(str(e.get("value") or "").split())
except Exception:
    pass
names = ("PHD_GCS_BUCKET", "PHD_S3_BUCKET", "PHD_S3_ENDPOINT", "PHD_S3_REGION", "PHD_S3_ADDRESSING", "PHD_GCS_PREFIX", "PHD_S3_PREFIX")
store = env.get("PHD_OBJECTS_BACKEND", "").lower()
if not store:
    store = "s3" if env.get("PHD_S3_BUCKET") else "gcs" if env.get("PHD_GCS_BUCKET") else ""
print(store)
for name in names:
    print(env.get(name, "").strip("/") if name.endswith(("_ENDPOINT", "_PREFIX")) else env.get(name, ""))
PY
}

# Settles OBJECTS and the bucket settings of this run. Left out: the running service's, field by
# field (the merge rule above); for a new service, a Cloud Storage bucket.
resolve_files() {
  CUR_OBJECTS="" CUR_GCS="" CUR_S3_BUCKET="" CUR_S3_ENDPOINT="" CUR_S3_REGION="" CUR_S3_ADDRESSING="" CUR_GCS_FOLDER="" CUR_S3_FOLDER=""
  # `status` only asks the running service how it is: it names no store and must answer even for a
  # service whose settings this script could not interpret.
  if [ "$STEP" != status ]; then
    { read -r CUR_OBJECTS; read -r CUR_GCS; read -r CUR_S3_BUCKET; read -r CUR_S3_ENDPOINT; read -r CUR_S3_REGION; read -r CUR_S3_ADDRESSING; \
      read -r CUR_GCS_FOLDER; read -r CUR_S3_FOLDER; } < <(service_files || true) || true
  fi
  # Another store than the two this script manages (a folder on a disk): the person says where the files
  # are to live, and the guard below then asks for --files-copied. `uploads` writes nothing on the service,
  # so there the person can also say what is read from a secret ("?").
  [ "$STEP" = uploads ] || guard_plain PHD_OBJECTS_BACKEND "$CUR_OBJECTS"
  case "$CUR_OBJECTS" in
    ""|gcs|s3) ;;
    "?") [ -n "$OBJECTS" ] || die "The running service reads the name of its file store (PHD_OBJECTS_BACKEND) from a secret, which this script cannot see. Say where the files are to live: --objects gcs or --objects s3." ;;
    *) [ -n "$OBJECTS" ] || die "The running service names \"$CUR_OBJECTS\" as its file store (PHD_OBJECTS_BACKEND), which this script does not manage. Say where the files are to live: --objects gcs or --objects s3." ;;
  esac
  [ -n "$OBJECTS" ] || OBJECTS="${CUR_OBJECTS:-gcs}"
  if [ "$OBJECTS" = s3 ]; then
    [ -z "$BUCKET" ] || die "--bucket (or PHD_GCS_BUCKET) names a Cloud Storage bucket, and this run keeps the files in S3. Leave it out; the S3 bucket is --s3-bucket."
    if [ "$CUR_OBJECTS" = s3 ]; then
      S3_BUCKET="${S3_BUCKET:-$CUR_S3_BUCKET}"; S3_ENDPOINT="${S3_ENDPOINT:-$CUR_S3_ENDPOINT}"
      S3_REGION="${S3_REGION:-$CUR_S3_REGION}"; S3_ADDRESSING="${S3_ADDRESSING:-$CUR_S3_ADDRESSING}"
    fi
    if [ "$STEP" != uploads ]; then
      guard_plain PHD_S3_BUCKET "$CUR_S3_BUCKET"; guard_plain PHD_S3_ENDPOINT "$CUR_S3_ENDPOINT"
      guard_plain PHD_S3_REGION "$CUR_S3_REGION"; guard_plain PHD_S3_ADDRESSING "$CUR_S3_ADDRESSING"
    fi
    case "$S3_BUCKET$S3_ENDPOINT$S3_REGION$S3_ADDRESSING" in *"?"*)
      die "The running service reads its S3 settings from a secret, which this script cannot see. Pass them: --s3-bucket, and --s3-endpoint (Utho) or --s3-region (Amazon)." ;;
    esac
    [ -n "$S3_BUCKET" ] && { [ -n "$S3_ENDPOINT" ] || [ -n "$S3_REGION" ]; } \
      || die "--objects s3 needs --s3-bucket, and --s3-endpoint (Utho and other services) or --s3-region (Amazon S3). deploy/GOOGLE-UTHO.md shows where Utho's panel lists them."
  else
    if [ -n "$S3_BUCKET$S3_ENDPOINT$S3_REGION$S3_ADDRESSING" ]; then
      [ "$CUR_OBJECTS" != gcs ] || die "--s3-bucket and the other S3 settings are for --objects s3, and the running service keeps its files in Cloud Storage. Add --objects s3 to move it (see --files-copied)."
      die "--s3-bucket and the other S3 settings (as flags, or as PHD_S3_… in this shell) need --objects s3 with them. Without it this run keeps the files in Cloud Storage."
    fi
    [ "$STEP" = uploads ] || guard_plain PHD_GCS_BUCKET "$CUR_GCS"
    # The first dashboard of a project gets the short name, and one beside it a name with the service in it (63 characters at most).
    local own=phd; [ -z "$OWN_NAMES" ] || own="${SERVICE:0:26}"
    BUCKET="${BUCKET:-${CUR_GCS:-${PROJECT//[:.]/-}-$own-files}}"
    [ "$BUCKET" != "?" ] || die "The running service reads its bucket's name from a secret, which this script cannot see. Pass it: --bucket NAME."
  fi
}

# Who keeps the running service's passwords, one per line: PHD_IDENTITY (as the app reads it: trimmed,
# lower case), PHD_FIREBASE_PROJECT, PHD_FIREBASE_GOOGLE. Empty: not set, or no service yet. "?": read
# from a secret, which this script cannot see.
service_identity() {
  SERVICE_JSON="$SERVICE_JSON" python3 - <<'PY'
import json, os
env = {}
try:
    for c in json.loads(os.environ["SERVICE_JSON"])["spec"]["template"]["spec"].get("containers", []):
        for e in c.get("env", []) or []:
            env[e.get("name")] = "?" if "valueFrom" in e else " ".join(str(e.get("value") or "").split())
except Exception:
    pass
print(env.get("PHD_IDENTITY", "").lower())
print(env.get("PHD_FIREBASE_PROJECT", ""))
print(env.get("PHD_FIREBASE_GOOGLE", ""))
PY
}

# Settles IDENTITY (app or firebase) and, for firebase, FIREBASE_PROJECT. Left out: the running
# service's, as for the file store (settings are merged, so an update never switches sign-in);
# for a new service, app.
resolve_identity() {
  CUR_IDENTITY="" CUR_FIREBASE_PROJECT="" CUR_FIREBASE_GOOGLE=""
  SECRET_FIREBASE_KEY="${SERVICE}-firebase-api-key"
  # `status` only asks the running service how it is, and `uploads` touches only the bucket.
  case "$STEP" in status|uploads) return 0 ;; esac
  { read -r CUR_IDENTITY; read -r CUR_FIREBASE_PROJECT; read -r CUR_FIREBASE_GOOGLE; } < <(service_identity || true) || true
  case "$CUR_IDENTITY" in
    ""|app|firebase) ;;
    "?") [ -n "$IDENTITY" ] || die "The running service reads PHD_IDENTITY from a secret, which this script cannot see. Say who keeps the passwords: --identity app or --identity firebase." ;;
    *) [ -n "$IDENTITY" ] || die "The running service names \"$CUR_IDENTITY\" as PHD_IDENTITY, which the app does not know (it knows app and firebase). Say who keeps the passwords: --identity app or --identity firebase." ;;
  esac
  [ -n "$IDENTITY" ] || IDENTITY="${CUR_IDENTITY:-app}"
  [ "$IDENTITY" = firebase ] || return 0
  # >>> RESTRICTION: these three are written as plain settings. One the service reads from a secret
  # would have to be taken off as a secret and set as a setting in the same update, which gcloud may
  # refuse (see PHD_FIRESTORE_DATABASE in service_settings). It is not tried: the person takes it off.
  local n v
  for n in PHD_IDENTITY PHD_FIREBASE_PROJECT PHD_FIREBASE_GOOGLE; do
    case "$n" in PHD_IDENTITY) v="$CUR_IDENTITY" ;; PHD_FIREBASE_PROJECT) v="$CUR_FIREBASE_PROJECT" ;; *) v="$CUR_FIREBASE_GOOGLE" ;; esac
    # While people use an older version, the command below would bring the settings of the newest one into use (use_version).
    [ -z "$OLDER" ] || guard_plain "$n" "$v"
    [ "$v" != "?" ] || die "The running service reads $n from a secret, and this run writes it as a plain setting. Nothing was changed. Take the secret setting off first, then run this again:
    gcloud run services update $SERVICE --region $REGION --project $PROJECT --remove-secrets $n"
  done
  # The same refusal as for the flag, for a service that already uses Firebase.
  if [ -n "$GOOGLE_CLIENT_ID" ]; then printf '%s\n' "$GOOGLE_VIA_FIREBASE" >&2; exit 2; fi
  # Also when PHD_IDENTITY has a slip in it, or is missing: the accounts are where the service says.
  [ -n "$FIREBASE_PROJECT" ] || FIREBASE_PROJECT="$CUR_FIREBASE_PROJECT"
  FIREBASE_PROJECT="${FIREBASE_PROJECT:-$PROJECT}"
  # >>> WHY checked again: the default is the deploy's project, and an older project id can have a
  # shape (a domain and a colon) the app does not accept as a Firebase project.
  [[ "$FIREBASE_PROJECT" =~ $PROJECT_ID_RE ]] \
    || die "\"$FIREBASE_PROJECT\" is not a project id the app accepts for Firebase (6 to 30 lower-case letters, digits and hyphens). Pass the Firebase project: --firebase-project ID."
}

# One line naming a file store: "gs://NAME", "s3://NAME at https://HOST" or "s3://NAME in REGION".
store_name() { # store gcs-bucket s3-bucket s3-endpoint s3-region
  case "$1" in
    gcs) if [ "$2" = "?" ]; then printf 'a bucket whose name is read from a secret'; else printf 'gs://%s' "$2"; fi ;;
    s3)
      case "$3${4:-$5}" in *"?"*) printf 'an S3 bucket whose place is read from a secret'; return 0 ;; esac
      if [ -n "$4" ]; then printf 's3://%s at %s' "$3" "$(printf '%s' "$4" | tr '[:upper:]' '[:lower:]')"; else printf 's3://%s in %s' "$3" "$5"; fi ;;
    "") printf 'no file store' ;;
    "?") printf 'a store whose name is read from a secret' ;;
    *) printf 'the store "%s"' "$1" ;;
  esac
}

# >>> RULE: a deploy never points a running service at another file store than the one it uses —
# another cloud, another bucket, another endpoint — unless --files-copied says the files are there.
# The app finds a file by its name in ONE store: pointed elsewhere, every upload, attachment and
# skill file it has would show as missing, and nothing would say why. Checked before anything is
# created or changed, and again by each step that points the service somewhere (release, configure).
FILES_CHECKED=""
guard_files_store() {
  [ -z "$FILES_CHECKED" ] || return 0
  # No service yet, or it names no store, or no bucket in it: nothing to leave behind.
  case "$CUR_OBJECTS:$CUR_GCS:$CUR_S3_BUCKET" in :*|gcs::*|s3:*:) FILES_CHECKED=1; return 0 ;; esac
  local now want
  now="$(store_name "$CUR_OBJECTS" "$CUR_GCS" "$CUR_S3_BUCKET" "$CUR_S3_ENDPOINT" "$CUR_S3_REGION")"
  want="$(store_name "$OBJECTS" "$BUCKET" "$S3_BUCKET" "$S3_ENDPOINT" "$S3_REGION")"
  if [ "$now" != "$want" ] && [ -z "$FILES_COPIED" ]; then
    die "The running service keeps its files in $now. This run would point it at $want, where those files are not: every upload, attachment and skill file would show as missing. Nothing was changed.
  To keep the files where they are: run again without the new store settings. An update keeps the service's store by itself.
  To move them: copy every file from $now to $want under the same names, then run again with --files-copied."
  fi
  if [ "$now" != "$want" ]; then
    # Step 3 makes a bucket that is missing, as step 2 does with a database (guard_data). An S3 bucket cannot be asked for from here.
    [ "$OBJECTS" = s3 ] || exists "${G[@]}" storage buckets describe "gs://$BUCKET" \
      || die "There is no bucket gs://$BUCKET that your account can see, so the files cannot be in it. Nothing was changed. Look at the name: gcloud storage buckets list --project $PROJECT shows the ones that are there. To use a new one, make it and copy the files to it first."
    warn "the service moves from $now to $want (--files-copied): a file that was not copied there will show as missing"
  fi
  FILES_CHECKED=1
}

# The place of the files with the folder inside the bucket: with a folder each, two dashboards can use one bucket.
files_place() { # store gcs-bucket s3-bucket s3-endpoint s3-region gcs-folder s3-folder
  local folder="$6"; [ "$1" != s3 ] || folder="$7"
  if [ "$folder" = "?" ]; then folder=" in a folder whose name is read from a secret"; else folder="${folder:+ in the folder $folder/}"; fi
  printf '%s%s' "$(store_name "$1" "$2" "$3" "$4" "$5")" "$folder"
}
data_place() { # database prefix
  if [ "$2" = "?" ]; then printf '%s (collections whose prefix is read from a secret)' "$(database_name "$1")"
  else printf '%s (collections "%s_…")' "$(database_name "$1")" "$2"; fi
}

# Whether the bucket, or the database, of this run is certainly nobody else's: it has the name of this service, or this run makes it.
# Only a clear "there is none" counts. (</dev/null: guard_others reads its list from the standard input.)
own_bucket() {
  [ "$OBJECTS" = gcs ] || return 1      # an S3 bucket lies in another cloud: this script cannot see whether it is there
  [ "$BUCKET" != "${PROJECT//[:.]/-}-${SERVICE:0:26}-files" ] || return 0
  local err; ! err="$("${G[@]}" storage buckets describe "gs://$BUCKET" --format='value(name)' 2>&1 >/dev/null </dev/null)" || return 1
  case "$err" in *"not found: 404"*|*"HTTPError 404"*) return 0 ;; *) return 1 ;; esac
}
own_database() {
  [ "$DATABASE" != "$SERVICE" ] || return 0
  db_kind "$DATABASE" api-may-be-off </dev/null
  [ -z "$DB_KIND" ]
}

# For guard_others, whose variables it uses: the dashboard in hand reads a name from a secret. Stops when it may share a place with this
# run. Answers yes when there is nothing more to compare, and no when what cannot be seen makes no difference.
# >>> RULE: a name that cannot be seen is never taken for another place. A new dashboard was put on the bucket of such a neighbour, and
# the screen said that it gets files of its own (#card2010).
guard_unseen() {
  local may_files="" may_data="" maybe="" harm="with the same data and different places for files they miss each other's pictures and uploads" names what own="" settings=()
  if [ "$mf" = "$files" ] && [ "$f" != "$files" ]; then
    if [ "$files" != "$now_files" ] && own_bucket; then mf="$f"; else may_files=1; fi
  fi
  if [ "$md" = "$data" ] && [ "$d" != "$data" ]; then
    if [ "$data" != "$now_data" ] && own_database; then md="$d"; else may_data=1; fi
  fi
  # An update and `provision` leave the service where it is. A place that it has already then counts only together with the other one.
  if [ -n "$stays" ] || [ "$STEP" = provision ]; then
    if [ "$files" = "$now_files" ] && [ "$md" != "$data" ]; then may_files=""; fi
    if [ "$data" = "$now_data" ] && [ "$mf" != "$files" ]; then may_data=""; fi
  fi
  [ -n "$may_files$may_data" ] || return 1
  if [ -n "$stays" ] && [ "$f" != "$files" ] && [ "$d" != "$data" ]; then return 0; fi
  if [ -n "$may_files" ]; then
    maybe="$files"; harm="with the same files and different databases they delete each other's pictures and skill files, every day and for good"
    settings+=(PHD_OBJECTS_BACKEND "$store")
    if [ "$OBJECTS" = s3 ]; then settings+=(PHD_S3_BUCKET "$s3" PHD_S3_ENDPOINT "$endpoint" PHD_S3_REGION "$region" PHD_S3_PREFIX "$s3folder")
    else settings+=(PHD_GCS_BUCKET "$gcs" PHD_GCS_PREFIX "$folder"); fi
  fi
  if [ -n "$may_data" ]; then
    maybe="${maybe:+$maybe and }$data"; settings+=(PHD_FIRESTORE_DATABASE "$database" PHD_FIRESTORE_PREFIX "$prefix")
  fi
  names="$(from_secret "${settings[@]}")"
  what="The dashboard $name ($where) reads $names from a secret, so this script cannot see whether it uses $maybe too. Two dashboards share their database and their files, or neither: $harm."
  [ -z "$stays" ] || { warn "$what $(make_plain "$name ($where)" "$names")"; return 0; }
  # The other way out, for a dashboard that is new. An S3 bucket always counts as one that is there (own_bucket).
  if [ -z "$CUR_DATABASE$CUR_OBJECTS" ] && { [ "$OBJECTS" = gcs ] || [ "$mf" != "$files" ]; }; then
    [ "$mf" != "$files" ] || own="a bucket that is not there yet: --bucket NAME"
    [ "$md" != "$data" ] || own="${own:+$own, and }a database that is not there yet: --database NAME"
  fi
  die "$what Nothing was changed.
  $(make_plain "$name ($where)" "$names")${own:+
  For a dashboard of its own, run this again with $own.}"
}

# For guard_others, whose variables it uses: the dashboard in hand is another address of this one, and it still has the places that this
# one leaves, now or in an earlier run. Says so before the question, and leaves the command for it to the end of the run (left_to_do).
# >>> WHY "before the next night": its clean-up goes by the old database on the same bucket. It deletes every skill file that this
# database does not name and that is a day old (lib/skills/gc.ts), so also what came in at the address that has moved.
stays_behind() {
  local why cmd by=""
  why="$name ($where) is another address of this same dashboard, and it still uses $d"
  cmd="./deploy/deploy.sh $(flags_for "$name" "$where") --database \"$DATABASE\" --data-copied"
  [ "$PREFIX" = "$prefix" ] || cmd="PHD_FIRESTORE_PREFIX=$PREFIX $cmd"
  if [ "$files" = "$f" ]; then
    why="$why. What people save there does not come here. Its clean-up goes by the old data too: at 03:17 UTC it deletes the skill files that came in here, as soon as they are a day old."
    by=" before the next night (03:17 UTC)"
  else
    [ "$OBJECTS" = s3 ] || [ "$store" = gcs ] || cmd="$cmd --objects gcs"
    cmd="$cmd$(files_flags "$OBJECTS" "$BUCKET" "$S3_BUCKET" "$S3_ENDPOINT" "$S3_REGION" "$S3_ADDRESSING") --files-copied"
    why="$why and $f. What people save there does not come here."
  fi
  LEFT+=("Move $name ($where) as well$by:
      $cmd")
  warn "$why So move it as well$by:
      $cmd"
}

# Set by guard_others, beside SHARES:
#   OWN_PLACES  what a new dashboard has apart from the others, for confirm
#   LEFT        what this run leaves to a person, for the end of it (left_to_do)
#   OLD_USED    1 when the account of this service needs the database that it leaves, for another service
OWN_PLACES="a database and files of its own" LEFT=() OLD_USED=""

# >>> RULE: two dashboards share their database and their files, or neither (#card1999). The clean-up of each deletes the files that its
# OWN database does not know. With one bucket and two databases they delete each other's pictures and skill files, for good, and no run
# reports an error. With one database and two buckets each misses what came in at the other. Sharing both is one dashboard with two
# addresses. A service that is in such a pair already is updated with a warning: an update makes it no worse.
# Sets SHARES to the dashboard that has both in common with this one. A service without a key then gets that one's encryption secret: with one
# of its own it could not open the Git accounts that were saved at the first address, and saving them again there would lock out the first.
OTHERS_CHECKED="" SHARES=""
guard_others() {
  [ -z "$OTHERS_CHECKED" ] || return 0
  OTHERS_CHECKED=1
  local files data now_files now_data stays="" old mine name where json store gcs s3 endpoint region folder s3folder database prefix project f d mf md what own _
  files="$(files_place "$OBJECTS" "$BUCKET" "$S3_BUCKET" "$S3_ENDPOINT" "$S3_REGION" "$CUR_GCS_FOLDER" "$CUR_S3_FOLDER")"
  data="$(data_place "$DATABASE" "$PREFIX")"
  now_files="$(files_place "$CUR_OBJECTS" "$CUR_GCS" "$CUR_S3_BUCKET" "$CUR_S3_ENDPOINT" "$CUR_S3_REGION" "$CUR_GCS_FOLDER" "$CUR_S3_FOLDER")"
  now_data="$(data_place "$CUR_DATABASE" "$CUR_PREFIX")${CUR_PROJECT:+ of the project $CUR_PROJECT}"
  [ "$files|$data" != "$now_files|$now_data" ] || stays=1
  if [ -n "$OTHERS_WHY" ]; then
    [ -n "$stays" ] || die "Could not list the services of $PROJECT ($OTHERS_WHY). The deploy does not go on without knowing whether the project has another dashboard, because two of them on one bucket delete each other's files. Nothing was changed. Listing them needs the role Cloud Run Viewer (roles/run.viewer). Run this again once this shows them: gcloud run services list --project $PROJECT"
    return 0
  fi
  while read -r name && read -r where && IFS= read -r json; do
    { read -r store; read -r gcs; read -r s3; read -r endpoint; read -r region; read -r _; read -r folder; read -r s3folder; } < <(SERVICE_JSON="$json" service_files || true) || true
    data_of "$json"
    database="${database:-(default)}"; prefix="${prefix:-phd}"; project="${project:+ of the project $project}"
    # A service of this name in another region has the same account (SA), so that one keeps its way to what this service leaves.
    if [ "$name" = "$SERVICE" ]; then case "$database" in "$CUR_DATABASE"|"?") OLD_USED=1 ;; esac; fi
    f="$(files_place "$store" "$gcs" "$s3" "$endpoint" "$region" "$folder" "$s3folder")"
    d="$(data_place "$database" "$prefix")$project"
    if [ "$f|$d" = "$files|$data" ]; then
      SHARES="$name ($where)"
      if [ -z "$SECRET_KEPT" ]; then
        what="$(SERVICE_JSON="$json" service_secret)"; SECRET_MAIN="${what:-$SECRET_MAIN}"
        [ "$what" != "?" ] || die "$SERVICE is to be the same dashboard as $name ($where), so it needs the same encryption key. $name has its key as a plain setting (PHD_SECRET), and this script passes on only one that is in Secret Manager. Nothing was changed. Open $name in the Cloud Run console, put the value of PHD_SECRET in a secret and let the service read it from there. Then run this again."
      fi
      continue
    fi
    # The names that this one reads from a secret, taken for those of this run.
    mf="$(files_place "${store/[?]/$OBJECTS}" "${gcs/[?]/$BUCKET}" "${s3/[?]/$S3_BUCKET}" "${endpoint/[?]/$S3_ENDPOINT}" "${region/[?]/$S3_REGION}" "${folder/[?]/$CUR_GCS_FOLDER}" "${s3folder/[?]/$CUR_S3_FOLDER}")"
    md="$(data_place "${database/[?]/$DATABASE}" "${prefix/[?]/$PREFIX}")$project"
    if [ "$mf|$md" != "$f|$d" ]; then
      if guard_unseen; then continue; fi
    elif [ -z "$stays" ] && [ "$data" != "$now_data" ] && [ "$f|$d" = "$now_files|$now_data" ]; then
      # It has the very places that this run leaves. >>> RULE: a dashboard with two addresses moves one address after the other, and
      # nothing here stops that (#card2010). The first one names the other. For the other one the first has both of its new places then.
      [ "$STEP" = provision ] || stays_behind
      continue
    elif [ -n "$stays" ] && [ -n "$DATA_COPIED" ] && [ "$d" != "$data" ] && same_key "$json"; then
      # The command of a move once more, because the run before this one broke off when its version ran already. That one had named the
      # other address, far above its build, and this one called the two "two dashboards" and said how to part them (#card2010).
      stays_behind
      continue
    fi
    old="$stays" mine="$data"
    if [ "$f" = "$files" ]; then
      # `provision` only makes the new database. The service stays where it is, and with it a pair that is there already.
      if [ "$STEP" = provision ] && [ "$files" = "$now_files" ]; then old=1 mine="$now_data"; fi
      what="The dashboard $name ($where) keeps its files in $files too, but its data in $d. The data of $SERVICE is in $mine. Two dashboards with the same files and different databases delete each other's pictures and skill files, every day and for good."
      own="another bucket: --bucket NAME"; [ "$OBJECTS" = gcs ] || own="another bucket: --s3-bucket NAME"
    elif [ "$d" = "$data" ]; then
      what="The dashboard $name ($where) keeps its data in $data too, but its files in $f. The files of $SERVICE are in $files. Two dashboards with the same data and different places for files miss each other's pictures and uploads."
      own="another database: --database NAME"
      # Both are being moved, one after the other. The person says that the files are there.
      [ -z "$FILES_COPIED" ] || { warn "$what Move $name as well: run this for it with --files-copied too."; continue; }
    else
      case "$database$project" in
        "$DATABASE") OWN_PLACES="collections and files of its own in the database of $name" ;;
        "?") [ "$DATABASE" = "$SERVICE" ] || OWN_PLACES="collections and files of its own" ;;
      esac
      continue
    fi
    if [ -n "$old" ]; then
      if [ "$f" != "$files" ]; then own="deploy/README.md says how to give both the same files: \"Two with the same data and different buckets\"."
      elif same_key "$json"; then own="Both have the same encryption key, so they are one dashboard at two addresses, and only one of them has moved. Move the other one as well: deploy/README.md, \"Moving to another database\"."
      else own="deploy/README.md says how to part them: \"A second dashboard in the same project\"."; fi
      warn "$what $own"; continue
    fi
    die "$what Nothing was changed.
  For a dashboard of its own, run this again with $own.
  $(second_address "$json" "$name ($where)" "For the same dashboard at a second address, run this again with its database and its files: ")"
  done <<<"$OTHERS"
}

# Says that a new version does not get all the traffic, and how to change that. $1: what that means at this place.
# >>> WHY before the question, in place of "deployed" and in place of "Done": an update changes no traffic. Once somebody sent it to a
# version by its name, people stay on that one. The check at the end asks that one too, and finds it fine (#card2010).
part_of_traffic() {
  warn "$1 The traffic of $SERVICE is fixed to versions that somebody chose, so a new one gets $SHARE percent of it. To give everybody the newest version, after this run: gcloud run services update-traffic $SERVICE --to-latest --region $REGION --project $PROJECT"
}

# Who can sign in once this run is done. Settings are merged into the service, so what is already
# on it stays unless this run changes it: show that, so nobody believes a left-out flag removed it.
sign_in_plan() {
  local cur_allowed="" cur_google="" cur_github="" cur_github_key=""
  { read -r cur_allowed; read -r cur_google; read -r cur_github; read -r cur_github_key; } < <(service_sign_in || true) || true
  case "$RESTORE" in *PHD_FIREBASE_GITHUB_WEB_KEY=*) cur_github_key=set ;; esac      # it goes back with this run (use_version)

  if [ -n "$ALLOWED_EMAILS" ]; then
    printf '  Allow-list   %s — may join by signing in with Google or GitHub, without an invitation\n' "$ALLOWED_EMAILS"
  elif [ -n "$ALLOWED_EMAILS_GIVEN" ] && [ -n "$cur_allowed" ]; then
    printf '  Allow-list   removed (was %s) — only people you invite can join\n' "$cur_allowed"
  elif [ -n "$cur_allowed" ]; then
    printf '  Allow-list   %s — kept from the running service (--allowed-emails "" removes it)\n' "$cur_allowed"
  else
    printf '  Allow-list   none — only people you invite can join\n'
  fi

  # Who keeps the passwords. >>> WHY Google is not said to be on or off here: it is read from
  # Firebase after step 1, and this screen comes before anything is asked of Google Cloud.
  local google="read from Firebase after step 1"
  if [ "$CUR_IDENTITY" = firebase ]; then
    if [ "$CUR_FIREBASE_GOOGLE" = 1 ]; then google="on now; $google"; else google="off now; $google"; fi
  fi
  if [ "$IDENTITY" = firebase ]; then
    printf '  Sign-in      Firebase Authentication (project %s): email and password; Google %s\n' "$FIREBASE_PROJECT" "$google"
    printf '               Its Web API key: Secret Manager, %s. The deploy changes nothing in Firebase\n' "$SECRET_FIREBASE_KEY"
    [ -z "$REMOVE_GOOGLE" ] || printf '               --remove-sign-in google does not turn Google off here, because people sign in with it through Firebase. Turn it off in the Firebase console (Authentication → Sign-in method → Google), then run this again\n'
    [ -z "$cur_google" ] || [ -n "$REMOVE_GOOGLE" ] \
      || printf '               The app'"'"'s own Google client (GOOGLE_OAUTH_CLIENT_ID) stays on the service and is not used while Firebase keeps the passwords (--remove-sign-in google takes it off)\n'
  elif [ "$CUR_IDENTITY" = firebase ]; then
    printf '  Sign-in      the app'"'"'s own: email and password (was Firebase Authentication of %s). Passwords Firebase kept are not copied back: deploy/README.md, "Sign-in with Firebase Authentication"\n' "${CUR_FIREBASE_PROJECT:-its project}"
  else
    printf '  Sign-in      the app'"'"'s own: email and password\n'
  fi

  local p label id remove current_id secret missing
  for p in google github; do
    # With Firebase, Google sign-in is Firebase's: the line above says so.
    if [ "$p" = google ] && [ "$IDENTITY" = firebase ]; then continue; fi
    if [ "$p" = google ]; then label=Google; id="$GOOGLE_CLIENT_ID"; remove="$REMOVE_GOOGLE"; current_id="$cur_google"; secret="$SECRET_GOOGLE"
    else label=GitHub; id="$GITHUB_CLIENT_ID"; remove="$REMOVE_GITHUB"; current_id="$cur_github"; secret="$SECRET_GITHUB"; fi
    missing="${id:+. The client that you named is not used, because there is no secret $secret in Secret Manager yet (deploy/README.md)}"
    if [ -n "$remove" ]; then
      printf '  %-12s turned off by this run\n' "$label"
    elif [ -n "$id" ] && exists "${G[@]}" secrets describe "$secret"; then
      printf '  %-12s on\n' "$label"
    elif [ -n "$current_id" ]; then
      printf '  %-12s stays on, as set on the running service (--remove-sign-in %s turns it off)%s\n' "$label" "$p" "$missing"
    elif [ "$p" = github ] && [ "$IDENTITY" = firebase ] && [ -n "$cur_github_key" ]; then
      printf '  %-12s stays on through Firebase, as set on the running service (--remove-sign-in github turns it off)%s\n' "$label" "$missing"
    elif [ -n "$id" ]; then
      printf '  %-12s off — there is no secret %s in Secret Manager yet (deploy/README.md)\n' "$label" "$secret"
    else
      printf '  %-12s off\n' "$label"
    fi
  done
}

instances() { printf '%s instance' "$1"; [ "$1" = 1 ] || printf 's'; } # number

confirm() {
  # Before the question: a run that would leave the service's files behind, or share only half with another dashboard, stops here, unasked.
  guard_files_store
  guard_data
  guard_others
  guard_address
  local files="gs://$BUCKET" bills="Firestore and Cloud Storage bill for what is stored and read"
  if [ "$OBJECTS" = s3 ]; then
    files="$(store_name s3 "" "$S3_BUCKET" "$S3_ENDPOINT" "$S3_REGION")   (its access key: Secret Manager)"
    bills="Firestore bills for what is stored and read; the S3 bucket is billed by its own cloud"
  fi
  # A limit of the service as a whole counts beside the one of its version, and by hand means that exactly so many run.
  local low="$MIN_INSTANCES" high="$MAX_INSTANCES" min="" max="" by_hand="" scale costs place=""
  { read -r min; read -r max; read -r by_hand; } < <(service_wide || true) || true
  if [ "${min:-0}" -gt "$low" ] 2>/dev/null; then low="$min"; fi
  if [ "${max:-$high}" -lt "$high" ] 2>/dev/null; then high="$max"; fi
  scale="$low to $high instances"
  if [ -n "$by_hand" ]; then low="$by_hand"; scale="$(instances "$by_hand")"; fi
  costs="with no traffic this is within Google Cloud's free tier (Cloud Run scales to zero;
  $bills)"
  [ "$low" = 0 ] || costs="Cloud Run bills $(instances "$low") all the time, also with no traffic.
  $bills"
  # Where a database lies is said only of one that this run may make: it is not asked where the others are.
  [ -n "$CUR_DATABASE$SHARES" ] || place=" (made in $FIRESTORE_LOCATION if it is not there yet)"
  say "PhD Engineer → Google Cloud"
  cat <<EOF
  Project      $PROJECT
  Region       $REGION
  Service      $SERVICE  →  $PUBLIC_URL
  Database     Firestore "$DATABASE"$place   (collections start with "${PREFIX}_")
  Files        $files
  Scale        $scale, $MEMORY and $CPU CPU each, at most $CONCURRENCY requests at a time on each
EOF
  [ "$scale" = "$MIN_INSTANCES to $MAX_INSTANCES instances" ] \
    || printf '               This is set for the service as a whole. No option of this script changes it: open the service in the Cloud Run console.\n'
  sign_in_plan
  cat <<EOF

  Costs: $costs. The project needs billing enabled.
EOF
  [ "$DATABASE" = "(default)" ] || note "Firestore's free daily quota covers one database of a project, as a rule the first one made in it."
  if [ -n "$SHARES" ]; then
    note "This is the same dashboard as $SHARES, at a second address: both use this database and these files.$([ -n "$CUR_DATABASE" ] || printf ' Its sign-in options are its own, so name the ones that the first one has.')"
  elif [ -n "$OTHER" ] && [ -z "$CUR_DATABASE" ]; then
    note "The project has a dashboard already, $OTHER. This one gets $OWN_PLACES: what is in the one is not in the other."
  fi
  [ "$SHARE" = 100 ] || part_of_traffic "This run does not bring everybody the new version."
  [ -n "$ASSUME_YES" ] && return 0
  [ -t 0 ] || die "Not a terminal. Pass --yes to confirm."
  printf '\nCreate what is missing and deploy? [y/N] '; read -r answer
  case "$answer" in y|Y|yes|YES) ;; *) echo "Nothing was changed."; exit 0 ;; esac
}

# ── 1. APIs ──────────────────────────────────────────────────────────────────────────────────
enable_apis() {
  say "1/7  Google Cloud APIs"
  "${G[@]}" services enable \
    run.googleapis.com firestore.googleapis.com storage.googleapis.com secretmanager.googleapis.com \
    cloudbuild.googleapis.com artifactregistry.googleapis.com cloudscheduler.googleapis.com iam.googleapis.com \
    || die "Could not turn on the APIs the app uses (gcloud's reason is above). Billing must be enabled on '$PROJECT' (https://console.cloud.google.com/billing/linkedaccount?project=$PROJECT), and no organization policy may keep these APIs off."
  APIS_ENABLED=1
  ok "enabled"
  # >>> WHY its own call, and only a warning: the app signs the addresses big skill files are sent
  # to and fetched from through this API (Cloud Run holds no key file to sign with). Without it the
  # app still works — files pass through it in parts — so a project that may not turn this API on
  # must still deploy.
  # An S3 bucket signs with its own access key, so with --objects s3 the API is not needed.
  if [ "$OBJECTS" = s3 ]; then
    note "IAM Credentials API not needed: the S3 bucket's own access key signs the addresses for big files"
  elif "${G[@]}" services enable iamcredentials.googleapis.com >/dev/null 2>&1; then
    ok "IAM Credentials API on (the app signs the address a big skill file is sent to or fetched from)"
  else
    warn "Could not turn on the IAM Credentials API. Everything works, but big skill files pass through the app in parts instead of going straight to the bucket. Turn it on later: gcloud services enable iamcredentials.googleapis.com --project $PROJECT"
  fi
  if enable_rules_api; then
    ok "Firebase Rules API on (only read, to check the database's security rules)"
  else
    warn "Could not turn on the Firebase Rules API ($RULES_API_STATE). The deploy reads it to check the database's security rules, so step 2 stops unless you pass --accept-existing-rules."
  fi
}

# >>> WHY on its own: the Rules API is only read (step 2). An organization policy that keeps it off
# must not stop the APIs the app needs; the rules check then decides (check_client_rules).
RULES_API_STATE="" # "": not asked yet · on · the reason it could not be turned on
enable_rules_api() {
  case "$RULES_API_STATE" in on) return 0 ;; "") ;; *) return 1 ;; esac
  local out
  if out="$("${G[@]}" services enable firebaserules.googleapis.com 2>&1)"; then RULES_API_STATE=on; return 0; fi
  RULES_API_STATE="$(printf '%s' "$out" | tr -s '[:space:]' ' ' | sed 's/^ //; s/ $//' | cut -c1-300)"
  RULES_API_STATE="${RULES_API_STATE:-gcloud gave no reason}"
  return 1
}

# ── 1b. Firebase Authentication: its sign-in settings, only read (--identity firebase) ─────────
# >>> RULE: the deploy only READS Firebase's settings and never changes them. Turning sign-in on in a
# project that has none needs identityPlatform:initializeAuth, which upgrades the project for good
# (docs/build/README.md, "Firebase Authentication: what was decided"): a person decides that, in the
# Firebase console. There is no gcloud command for these settings, so they are read over REST with
# the operator's own access token, the way the Rules API is read (rules_get).
IDENTITY_API_REAL="https://identitytoolkit.googleapis.com"
IDENTITY_API="$IDENTITY_API_REAL"
# >>> RESTRICTION: the request carries the operator's Google access token, so the address can only
# be moved to this machine (test/secDeployFirebase.test.ts answers there), never to another host.
if [[ "${PHD_TEST_IDENTITY_API:-}" =~ ^http://127\.0\.0\.1:[0-9]+$ ]]; then IDENTITY_API="$PHD_TEST_IDENTITY_API"; fi
FIREBASE_CHECKED=""
FIREBASE_GOOGLE=""   # 1 when Google sign-in is on in Firebase (read by check_firebase)

# GET <path under the Firebase project's admin/v2 address> into <file>; prints the HTTP status (000:
# no answer). The token (check_firebase's local FIREBASE_TOKEN) goes to curl on its standard input,
# by printf, a shell builtin, so it never appears in a process's arguments and is never exported.
# x-goog-user-project: the Firebase project pays the request's quota, as the console does.
firebase_get() {
  printf 'header = "Authorization: Bearer %s"\n' "$FIREBASE_TOKEN" \
    | curl -sS -m 30 -K - -H "x-goog-user-project: $FIREBASE_PROJECT" -o "$2" -w '%{http_code}' \
      "$IDENTITY_API/admin/v2/projects/$FIREBASE_PROJECT/$1" 2>/dev/null || true
}

# config|google <answer file> <HTTP status> <the dashboard's host> → one line, fields split by a tab:
#   config: ok <email on 1|0> <host authorized 1|0> <enumeration protection 1|0> · notsetup <why> · error <why>
#   google: on <OAuth client id, or empty> · off · error <why>
# >>> RESTRICTION: the google answer holds the OAuth client's SECRET (clientSecret). Only `enabled`
# and `clientId` leave this program, and an answer's raw text is never printed in that mode.
firebase_verdict() {
  python3 - "$1" "$2" "$3" "$4" <<'PY'
import json, re, sys
mode, path, code, host = sys.argv[1:5]
try:
    raw = open(path, encoding="utf-8", errors="replace").read()
except OSError:
    raw = ""
try:
    d = json.loads(raw) if raw.strip() else {}
except ValueError:
    d = None
one = lambda s: "".join(c for c in " ".join(str(s).split()) if c.isprintable())[:240]
if code == "000":
    print("error\tIdentity Toolkit did not answer (network)"); sys.exit()
if not isinstance(d, dict):
    print(f"error\tIdentity Toolkit answered {code} with something other than the settings"); sys.exit()
err = d.get("error") if isinstance(d.get("error"), dict) else {}
msg = str(err.get("message") or "")
if code != "200":
    details = [x for x in err.get("details", []) or [] if isinstance(x, dict)]
    ours = lambda x: not isinstance(x.get("metadata"), dict) or x["metadata"].get("service", "identitytoolkit.googleapis.com") == "identitytoolkit.googleapis.com"
    off = any(x.get("reason") == "SERVICE_DISABLED" and ours(x) for x in details) or "Identity Toolkit API has not been used" in msg
    if mode == "config" and code in ("403", "404") and (off or "CONFIGURATION_NOT_FOUND" in msg):
        print("notsetup\t" + ("the Identity Toolkit API is off in it" if off else "CONFIGURATION_NOT_FOUND")); sys.exit()
    if mode == "google":
        if code == "404":
            print("off"); sys.exit()
        # Not even an error's message leaves this answer: only Google's one-word status.
        status = str(err.get("status") or "")
        print(f"error\tIdentity Toolkit answered {code}" + (f" {status}" if re.fullmatch(r"[A-Z_]{1,40}", status) else "")); sys.exit()
    print(f"error\tIdentity Toolkit answered {code}: {one(msg or raw or 'nothing')}"); sys.exit()
if mode == "config":
    sign_in = d.get("signIn") if isinstance(d.get("signIn"), dict) else {}
    email = (sign_in.get("email") if isinstance(sign_in.get("email"), dict) else {}).get("enabled") is True
    listed = d.get("authorizedDomains") if isinstance(d.get("authorizedDomains"), list) else []
    domains = [x.strip().lower() for x in listed if isinstance(x, str)]
    privacy = (d.get("emailPrivacyConfig") if isinstance(d.get("emailPrivacyConfig"), dict) else {}).get("enableImprovedEmailPrivacy") is True
    print("ok\t%d\t%d\t%d" % (email, bool(host) and host.lower() in domains, privacy))
else:
    cid = d.get("clientId")
    cid = cid if isinstance(cid, str) and re.fullmatch(r"[A-Za-z0-9._-]{1,200}", cid) else ""
    print(("on\t" + cid) if d.get("enabled") is True else "off")
PY
}

# Stops the deploy, before anything is created, with the steps a person does in the Firebase console.
firebase_not_set_up() {
  die "Firebase Authentication is not set up in the project $FIREBASE_PROJECT ($1). Nothing was created.
  The deploy will not set it up: turning it on upgrades the project for good, which a person should decide. To set it up (about five minutes, once):
    1. Open https://console.firebase.google.com and, if the project is not listed, Add project → choose $FIREBASE_PROJECT (do not make a new one).
    2. Build → Authentication → Get started.
    3. Sign-in method → Email/Password → Enable → Save.
  Then run this again."
}

# >>> RULE: fails closed, like the rules check. Anything this does not understand stops the deploy
# before step 2 creates anything: a service pointed at a Firebase project that cannot sign anyone in
# would lock everyone out, the owner too.
check_firebase() {
  [ "$IDENTITY" = firebase ] || return 0
  [ -z "$FIREBASE_CHECKED" ] || return 0
  FIREBASE_CHECKED=1
  say "Firebase Authentication of $FIREBASE_PROJECT (only read: nothing in it is changed)"
  # The address that this run was given, also while the dashboard has another one (guard_address): Firebase must know it before people use it.
  local FIREBASE_TOKEN at="${NEXT_URL:-$PUBLIC_URL}" host tmp code verdict a b c
  FIREBASE_TOKEN="$(gcloud auth print-access-token 2>/dev/null || true)"
  [[ "$FIREBASE_TOKEN" =~ ^[A-Za-z0-9._~+/=-]+$ ]] \
    || die "Could not read the sign-in settings of Firebase project $FIREBASE_PROJECT: gcloud gave no access token (sign in again with: gcloud auth login). Nothing was created."
  host="${at#*://}"; host="${host%%/*}"; host="${host##*@}"; host="${host%%:*}"
  host="$(printf '%s' "$host" | tr '[:upper:]' '[:lower:]')"
  tmp="$(mktemp -d)"
  code="$(firebase_get config "$tmp/config.json")"
  IFS=$'\t' read -r verdict a b c < <(firebase_verdict config "$tmp/config.json" "$code" "$host") || true
  rm -f "$tmp/config.json"
  case "${verdict:-}" in
    ok) ;;
    notsetup) rm -rf "$tmp"; FIREBASE_TOKEN=""; firebase_not_set_up "${a:-}" ;;
    *) rm -rf "$tmp"; FIREBASE_TOKEN=""
       die "Could not read the sign-in settings of Firebase project $FIREBASE_PROJECT (${a:-no answer}). The deploy does not go on without knowing that people can sign in there. Nothing was created. Check that you may see them: Firebase console → Authentication → Settings." ;;
  esac
  if [ "${a:-0}" != 1 ]; then
    rm -rf "$tmp"; FIREBASE_TOKEN=""
    die "Email and password sign-in is off in Firebase project $FIREBASE_PROJECT, so nobody could sign in to the dashboard. Nothing was created. The deploy does not turn it on (it only reads Firebase's settings). Turn it on: Firebase console → Authentication → Get started (if asked) → Sign-in method → Email/Password → Enable → Save. Then run this again."
  fi
  ok "email and password sign-in is on"
  if [ "${b:-0}" = 1 ]; then
    ok "$host is an authorized domain"
  else
    warn "$host is not one of the project's authorized domains. Without it Google sign-in is refused, and the link in a password reset email does not lead back to the dashboard. Add it: Firebase console → Authentication → Settings → Authorized domains → Add domain → $host"
  fi
  if [ "${c:-0}" = 1 ]; then
    ok "email enumeration protection is on (Firebase never says whether an address has an account)"
  else
    warn "Email enumeration protection is off: Firebase can tell anyone who asks whether an address has an account. Turn it on: Firebase console → Authentication → Settings → User actions → Email enumeration protection."
  fi
  # >>> RESTRICTION: this answer holds the OAuth client's secret. It is in a file only between curl
  # writing it and python reading it, in a folder only this user can open; only `enabled` and the
  # client id come out of firebase_verdict.
  code="$(firebase_get defaultSupportedIdpConfigs/google.com "$tmp/google.json")"
  IFS=$'\t' read -r verdict a < <(firebase_verdict google "$tmp/google.json" "$code" "$host") || true
  rm -rf "$tmp"; FIREBASE_TOKEN=""
  case "${verdict:-}" in
    on)
      FIREBASE_GOOGLE=1
      ok "Google sign-in is on, through Firebase"
      note "Two things a person must have done once for Google sign-in to work:"
      note "  1. $at/api/auth/google/callback is in the Authorized redirect URIs of the OAuth client ${a:-(Firebase did not name it)}: Google Cloud console → APIs & Services → Credentials"
      if [ "${b:-0}" = 1 ]; then note "  2. $host is an authorized domain (it is)"
      else note "  2. $host is an authorized domain (it is NOT yet: see the warning above)"; fi ;;
    off)
      FIREBASE_GOOGLE=""
      note "Google sign-in is off in Firebase, so the dashboard does not offer it. To turn it on: Firebase console → Authentication → Sign-in method → Add new provider → Google → Enable → Save, then run this again." ;;
    *)
      die "Could not read whether Google sign-in is on in Firebase project $FIREBASE_PROJECT (${a:-no answer}). Nothing was created." ;;
  esac
}

# The Firebase project's Web API key, kept in Secret Manager: asked for right after step 1, like the
# S3 bucket's key (see ask_s3_keys for why there).
# >>> WHY it is handled as a secret: Firebase says this key is not one (it only names the project),
# but a key with no API restrictions can be spent against the project's quota by anyone who has it.
ask_firebase_key() {
  [ "$IDENTITY" = firebase ] || return 0
  say "Firebase's Web API key"
  exists "${G[@]}" secrets describe "$SECRET_FIREBASE_KEY" \
    || note "Firebase console → Project settings (the gear) → General → Web API key"
  typed_secret "$SECRET_FIREBASE_KEY" "Web API key of Firebase project $FIREBASE_PROJECT"
}

# A step run on its own (release, configure, finish) needs the key that `provision` stores.
guard_firebase_key() {
  [ "$IDENTITY" = firebase ] || return 0
  exists "${G[@]}" secrets describe "$SECRET_FIREBASE_KEY" \
    || die "Secret Manager has no secret $SECRET_FIREBASE_KEY, the Web API key of Firebase project $FIREBASE_PROJECT. Run ./deploy/deploy.sh provision (it asks for the key), or the whole deploy, first."
}

# ── 2. Firestore: database, indexes, TTL ─────────────────────────────────────────────────────
# >>> WHY: the app reaches Firestore with its own identity, which security rules do not apply to.
# Web and mobile apps (the Firebase client SDKs) reach it through the rules published for the
# database. In an existing Firebase project those rules may let any signed-in user — or, in test
# mode, anyone — read the workspace or write themselves an owner account, past the app's sign-in.
# So a database is used only when no rules are published for it, or the published rules allow
# nothing. That is read for a database this run creates too: rules are published under the
# database's id, apart from the database, so a database deleted and made again can get the old one's rules.
RULES_API_REAL="https://firebaserules.googleapis.com"
RULES_API="$RULES_API_REAL"
# >>> RESTRICTION: the request carries the operator's Google access token, so the address can only
# be moved to this machine (test/secDeploy*.test.ts answers there), never to another host.
if [[ "${PHD_TEST_RULES_API:-}" =~ ^http://127\.0\.0\.1:[0-9]+$ ]]; then RULES_API="$PHD_TEST_RULES_API"; fi
DB_NEW=""
RULES_CHECKED=""
RULES_RELEASE=""

# GET <API path> into <file>; prints the HTTP status (000: no answer). The token (check_client_rules'
# local RULES_TOKEN) is handed to curl on its standard input by printf, a shell builtin, so it never
# appears in a process's arguments and is never exported.
rules_get() {
  printf 'header = "Authorization: Bearer %s"\n' "$RULES_TOKEN" \
    | curl -sS -m 30 -K - -H "x-goog-user-project: $PROJECT" -o "$2" -w '%{http_code}' "$RULES_API/v1/$1" 2>/dev/null || true
}

# release|ruleset <answer file> <HTTP status> → one line: "<verdict><TAB><detail>"
#   none (no rules can apply) · ruleset <name> (fetch it next) · deny (every allow is "if false")
#   open (a rule can let a client in; detail names it) · off (the Rules API is off in this project:
#   turn it on and ask again) · error (could not tell)
rules_verdict() {
  python3 - "$1" "$2" "$3" "$PROJECT_NUMBER" <<'PY'
import json, re, sys
mode, path, code, number = sys.argv[1:5]
try:
    raw = open(path, encoding="utf-8", errors="replace").read()
except OSError:
    raw = ""
try:
    d = json.loads(raw) if raw.strip() else {}
except ValueError:
    d = {}
d = d if isinstance(d, dict) else {}
one = lambda s: "".join(c for c in " ".join(str(s).split()) if c.isprintable())[:240]

if code == "000":
    print("error\tthe Firebase Rules API did not answer (network)"); sys.exit()
if mode == "release":
    if code == "404":
        print("none\tno security rules are published for it"); sys.exit()
    if code == "200":
        name = d.get("rulesetName", "")
        if re.fullmatch(r"projects/[A-Za-z0-9._:-]+/rulesets/[A-Za-z0-9_-]+", name or ""):
            print("ruleset\t" + name)
        else:
            print("error\tthe published rules name no ruleset")
        sys.exit()
    err = d.get("error") if isinstance(d.get("error"), dict) else {}
    infos = [x for x in err.get("details", []) or [] if isinstance(x, dict) and x.get("reason") == "SERVICE_DISABLED"]
    # The Rules API being off in THIS project (not in some other consumer project, and not some other
    # API). That is not "nothing published": rules published before it was turned off may still apply.
    # An answer that does not name both is not taken as that either.
    ours = lambda m: isinstance(m, dict) and m.get("consumer") == f"projects/{number}" and m.get("service") == "firebaserules.googleapis.com"
    if code == "403" and infos and all(ours(x.get("metadata")) for x in infos):
        print("off\tthe Firebase Rules API is off in this project")
    else:
        print(f"error\tthe Firebase Rules API answered {code}: {one(err.get('message') or raw or 'nothing')}")
    sys.exit()

if code != "200":
    err = d.get("error") if isinstance(d.get("error"), dict) else {}
    print(f"error\tthe Firebase Rules API answered {code}: {one(err.get('message') or raw or 'nothing')}"); sys.exit()
files = (d.get("source") or {}).get("files") or []
text = "\n".join(str(f.get("content", "")) for f in files if isinstance(f, dict))
# Blank out comments and string literals (same length, newlines kept) so positions still point into
# the original text and an "allow" inside either is not mistaken for a rule.
# >>> RULE: a string must never be read as longer than it is, or a real rule after it is blanked
# too. So triple-quoted strings ('''…''', """…""") end at their triple quote, and after an r or R
# (a raw string, where a backslash escapes nothing) a backslash is taken as a plain character.
# Reading a string as shorter than it is only shows more text as rules, which errs towards "open".
out, i, n = [], 0, len(text)
while i < n:
    if text.startswith("//", i):
        j = text.find("\n", i); j = n if j < 0 else j
    elif text.startswith("/*", i):
        j = text.find("*/", i + 2); j = n if j < 0 else j + 2
    elif text[i] in "'\"":
        q = text[i] * 3 if text.startswith(text[i] * 3, i) else text[i]
        raw = i > 0 and text[i - 1] in "rR"
        j = i + len(q)
        while j < n and not text.startswith(q, j):
            j += 2 if text[j] == "\\" and not raw else 1
        j = min(j + len(q), n)
    else:
        out.append(text[i]); i += 1; continue
    out.append("".join(c if c == "\n" else " " for c in text[i:j])); i = j
src = "".join(out)
deny = re.compile(r"allow\s+[a-z]+(\s*,\s*[a-z]+)*\s*:\s*if\b\s*(\(\s*)*false(\s*\))*\s*[;}]")
for m in re.finditer(r"\ballow\b", src):
    end = min([k for k in (src.find(";", m.start()), src.find("}", m.start())) if k >= 0] or [n - 1])
    if not deny.fullmatch(src[m.start():end + 1]):
        line = text.count("\n", 0, m.start()) + 1
        print(f"open\tline {line}: {one(text.split(chr(10))[line - 1])}"); sys.exit()
print("deny\tthe published rules allow nothing")
PY
}

# <why> [open|api] → stops the deploy, before anything is written to the database, with the ways forward.
rules_stop() {
  local other="$SERVICE"; [ "$DATABASE" != "$SERVICE" ] || other="$SERVICE-data"
  local quota="" done_="This run has written nothing to database \"$DATABASE\"." more="" ways="Two"
  local first="A separate database that only the app uses: run again with --database $other." delete=""
  [ "$DATABASE" != "(default)" ] || quota=" Firestore's free daily quota covers one database of a project, as a rule the first one made in it."
  # The data of a running service is somewhere already, or was copied to this database, and a second address (SHARES) uses the first one's.
  # Another database is no way out then: it would be empty.
  if [ "${2:-}" = open ] && [ -n "$CUR_DATABASE$SHARES" ]; then
    first="When no web or mobile app uses this database, publish rules that let nobody in (allow read, write: if false;) in the Firebase console, under Databases & Storage, Firestore, Rules, and run again."; quota=""
  fi
  if [ -z "${2:-}" ] && [ -n "$CUR_DATABASE$SHARES" ]; then first="Run again once the rules can be read. The reason is above."; quota=""; fi
  if [ "${2:-}" = api ]; then
    # Every database's rules are read through that API, so another database would stop the same way.
    first="Turn the Firebase Rules API on (gcloud services enable firebaserules.googleapis.com --project $PROJECT), or ask someone who may, wait a minute, and run again."; quota=""
  fi
  if [ -n "$DB_NEW" ]; then
    done_="This run has not created database \"$DATABASE\": security rules are kept under a database's id, apart from the database, so rules published for an earlier database \"$DATABASE\" can apply to the new one."
  fi
  if [ -n "$DB_NEW" ] && [ "${2:-}" = open ]; then
    # >>> WHY not "replace them in the Firebase console": the console shows rules under a
    # database, so it may not offer rules whose database is gone. Deleting the release (the Rules
    # API's name for published rules) leaves the id with no rules, which lets no web or mobile app
    # in. The token goes to curl on its standard input (-H @-), never on a command line.
    delete="If no web or mobile app uses them, delete them (the published rules named $RULES_RELEASE), then run again:
         gcloud auth print-access-token | sed 's/^/Authorization: Bearer /' | curl -sS -X DELETE -H @- -H 'x-goog-user-project: $PROJECT' $RULES_API_REAL/v1/projects/$PROJECT/releases/$RULES_RELEASE"
    if [ -n "$CUR_DATABASE$SHARES" ]; then first="$delete"; else ways="Three"; more="
    3. $delete"; fi
  fi
  die "$1
  The app keeps everything in collections starting with \"${PREFIX}_\". If a published rule matches them, anyone it lets in could read the workspace, or make themselves its owner, without the app's sign-in. $done_
  $ways ways forward:
    1. $first$quota
    2. Once you have checked that none of the published rules match collections starting with \"${PREFIX}_\" (a rule on /{document=**} does), run again with --accept-existing-rules.$more"
}

check_client_rules() {
  [ -z "$RULES_CHECKED" ] || return 0
  RULES_CHECKED=1
  if [ "$ACCEPT_EXISTING_RULES" = 1 ]; then
    warn "Security rules of database \"$DATABASE\" not checked (--accept-existing-rules): none of them may match collections starting with \"${PREFIX}_\"."
    return 0
  fi
  [ -z "$ACCEPT_EXISTING_RULES" ] || note "PHD_ACCEPT_EXISTING_RULES is \"$ACCEPT_EXISTING_RULES\", not 1, so the security rules are checked."
  local release="cloud.firestore" RULES_TOKEN
  [ "$DATABASE" = "(default)" ] || release="cloud.firestore/$DATABASE"
  RULES_RELEASE="$release"
  RULES_TOKEN="$(gcloud auth print-access-token 2>/dev/null || true)"
  [[ "$RULES_TOKEN" =~ ^[A-Za-z0-9._~+/=-]+$ ]] \
    || rules_stop "Could not read the Firebase security rules of database \"$DATABASE\": gcloud gave no access token (sign in again with: gcloud auth login)."
  local tmp code verdict detail tries=0
  tmp="$(mktemp -d)"
  code="$(rules_get "projects/$PROJECT/releases/$release" "$tmp/release.json")"
  IFS=$'\t' read -r verdict detail < <(rules_verdict release "$tmp/release.json" "$code") || true
  # >>> RULE: "the Rules API is off" is never read as "no rules": rules published before it was
  # turned off may still apply. It is turned on (step 1 does that; a step run on its own does it
  # here) and asked again while Google spreads the change. Still off after that: stop.
  while [ "${verdict:-}" = off ]; do
    [ -n "$RULES_API_STATE" ] || note "the Firebase Rules API is off in this project; turning it on (the deploy only reads it)"
    if ! enable_rules_api; then
      rm -rf "$tmp"
      rules_stop "The Firebase Rules API is off in this project and could not be turned on ($RULES_API_STATE), so the security rules of database \"$DATABASE\" cannot be read. They decide whether web and mobile apps can reach it directly, so the deploy does not go on without knowing." api
    fi
    if [ "$tries" -ge 5 ]; then
      rm -rf "$tmp"
      rules_stop "The Firebase Rules API was turned on, but it still answers that it is off, so the security rules of database \"$DATABASE\" cannot be read yet. They decide whether web and mobile apps can reach it directly, so the deploy does not go on without knowing." api
    fi
    tries=$((tries + 1))
    note "the Firebase Rules API was just turned on and does not answer yet; asking again in $((tries * WAIT))s"
    sleep $((tries * WAIT))
    code="$(rules_get "projects/$PROJECT/releases/$release" "$tmp/release.json")"
    IFS=$'\t' read -r verdict detail < <(rules_verdict release "$tmp/release.json" "$code") || true
  done
  if [ "${verdict:-}" = ruleset ]; then
    code="$(rules_get "$detail" "$tmp/ruleset.json")"
    IFS=$'\t' read -r verdict detail < <(rules_verdict ruleset "$tmp/ruleset.json" "$code") || true
  fi
  rm -rf "$tmp"; RULES_TOKEN=""
  case "${verdict:-}" in
    none|deny) ok "web and mobile apps cannot reach database \"$DATABASE\": ${detail:-}" ;;
    open)
      if [ -n "$DB_NEW" ]; then
        rules_stop "Database \"$DATABASE\" does not exist yet, but Firebase security rules are published under its id that can let web and mobile apps read or write it directly (${detail:-})." open
      else
        rules_stop "Database \"$DATABASE\" already has Firebase security rules that can let web and mobile apps read or write it directly (${detail:-})." open
      fi ;;
    *) rules_stop "Could not read the Firebase security rules of database \"$DATABASE\" (${detail:-no answer}). They decide whether web and mobile apps can reach it directly, so the deploy does not go on without knowing." ;;
  esac
}

# Before the service is pointed at the database: a step run on its own gets the same check, and
# stops when it cannot tell (db_kind), when there is no database yet, or when the app cannot use it.
guard_database() {
  [ -z "$RULES_CHECKED" ] || return 0
  db_kind "$DATABASE"
  case "$DB_KIND" in
    FIRESTORE_NATIVE) check_client_rules ;;
    "") die "Firestore database \"$DATABASE\" does not exist. Run the whole deploy (./deploy/deploy.sh), or ./deploy/deploy.sh provision, first." ;;
    *) die "Database \"$DATABASE\" is in Datastore mode, which the app cannot use. Pass --database <another-id> to create a separate one." ;;
  esac
}

provision_firestore() {
  say "2/7  Firestore"
  local out
  db_kind "$DATABASE"
  [ -z "${DATABASE_NOTE:-}" ] || note "$DATABASE_NOTE"
  case "$DB_KIND" in
    FIRESTORE_NATIVE) ok "database \"$DATABASE\" exists" ;;
    "") DB_NEW=1 ;;
    *) die "Database \"$DATABASE\" is in Datastore mode. Pass --database <another-id> to create a separate one." ;;
  esac
  # >>> RULE: read before creating too, so a database is never made under rules that open it.
  check_client_rules
  if [ -n "$DB_NEW" ]; then
    if out="$("${G[@]}" firestore databases create --database="$DATABASE" --location="$FIRESTORE_LOCATION" --type=firestore-native 2>&1)"; then
      ok "database \"$DATABASE\" created in $FIRESTORE_LOCATION"
      note "Never publish Firebase security rules that open this database to web or mobile apps: only the app should reach it, behind its own sign-in."
    elif printf '%s' "$out" | grep -qiE 'already exists|ALREADY_EXISTS'; then
      # Made meanwhile by someone else. Its rules were read just above (they are kept under its id),
      # but it may be in Datastore mode.
      db_kind "$DATABASE"
      [ "$DB_KIND" = "FIRESTORE_NATIVE" ] || die "Database \"$DATABASE\" was created meanwhile, in Datastore mode. Pass --database <another-id> to create a separate one."
      ok "database \"$DATABASE\" exists"
    else
      printf '%s\n' "$out" >&2
      die "Could not create the database in '$FIRESTORE_LOCATION'. Not every Cloud Run region is a Firestore location — pass --firestore-location (for example nam5, eur3, asia-south1)."
    fi
  fi

  # deploy/firestore.indexes.json → one line per thing to create. The file is written for the
  # default collection prefix; another prefix is substituted here.
  local plan
  plan="$(PREFIX="$PREFIX" python3 - "$INDEX_FILE" <<'PY'
import json, os, sys
d = json.load(open(sys.argv[1]))
prefix = os.environ["PREFIX"]
fix = lambda g: prefix + g[3:] if g.startswith("phd_") else g
for i in d["indexes"]:
    print("\t".join(["index", fix(i["collectionGroup"]), ",".join(f'{f["fieldPath"]}:{f["order"].lower()}' for f in i["fields"])]))
for o in d["fieldOverrides"]:
    print("\t".join(["ttl" if o.get("ttl") else "noindex", fix(o["collectionGroup"]), o["fieldPath"]]))
PY
)"
  local made=0 kind_ group spec
  while IFS=$'\t' read -r kind_ group spec; do
    [ -n "$kind_" ] || continue
    case "$kind_" in
      index)
        local args=() f
        IFS=',' read -ra f <<<"$spec"
        for pair in "${f[@]}"; do args+=("--field-config=field-path=${pair%%:*},order=${pair##*:}"); done
        create "${G[@]}" firestore indexes composite create --database="$DATABASE" --collection-group="$group" --query-scope=collection "${args[@]}" --async \
          || die "Could not create the index on $group."
        ;;
      ttl)
        # Firestore then deletes expired sessions, one-time codes and feed events by itself.
        create "${G[@]}" firestore fields ttls update "$spec" --database="$DATABASE" --collection-group="$group" --enable-ttl --async \
          || warn "Could not set the expiry policy on $group.$spec (the app still ignores expired entries; they are just not removed automatically)."
        ;;
      noindex)
        # Large values that are never searched: not indexing them makes every write cheaper.
        create "${G[@]}" firestore indexes fields update "$spec" --database="$DATABASE" --collection-group="$group" --disable-indexes --async \
          || warn "Could not turn off indexing for $group.$spec (harmless: writes cost slightly more)."
        ;;
    esac
    made=$((made + 1))
  done <<<"$plan"
  ok "$made index and expiry definitions applied (new indexes finish building in a few minutes; the app works meanwhile)"
}

# ── 3. the bucket ────────────────────────────────────────────────────────────────────────────
# >>> RULE: bucket names are global, and the default one is easy to guess. A bucket is used only if
# it belongs to THIS project and is private (uniform access, public access prevented) — checked
# on every run, also right after creating it, before the service account is given any access.
# --raw: the standard view of `buckets describe` does not include the project number.
bucket_problems() { # <describe --raw JSON> → one line per reason the bucket cannot be used
  BUCKET_JSON="$1" python3 - "$BUCKET" "$PROJECT" "$PROJECT_NUMBER" <<'PY'
import json, os, sys
bucket, project, number = sys.argv[1:4]
try:
    d = json.loads(os.environ["BUCKET_JSON"])
except ValueError:
    d = {}
iam = d.get("iamConfiguration") or {}
owner = str(d.get("projectNumber") or "")
if owner != number:
    seen = f"project number {owner}" if owner else "a project gcloud did not name"
    print(f"    gs://{bucket} belongs to another Google Cloud project ({seen}; '{project}' is {number}). Bucket names are shared by everyone, so someone else may have taken this one, and every file the app stores would go to them. Pass --bucket <another-name>.")
if not (iam.get("uniformBucketLevelAccess") or {}).get("enabled"):
    print(f"    gs://{bucket} lets single files be shared on their own (fine-grained access). Turn on uniform access: gcloud storage buckets update gs://{bucket} --uniform-bucket-level-access")
if iam.get("publicAccessPrevention") != "enforced":
    print(f"    gs://{bucket} does not prevent public access. Turn that on: gcloud storage buckets update gs://{bucket} --public-access-prevention")
PY
}

BUCKET_CHECKED=""
verify_bucket() { # [what to say when it cannot be read]
  local json problems
  json="$("${G[@]}" storage buckets describe "gs://$BUCKET" --raw --format=json 2>/dev/null)" \
    || die "Could not read the settings of gs://$BUCKET. ${1:-}Check that you can see it: gcloud storage buckets describe gs://$BUCKET --project $PROJECT"
  problems="$(bucket_problems "$json")" || die "Could not check the settings of gs://$BUCKET."
  [ -z "$problems" ] || die "gs://$BUCKET cannot hold the app's files:
$problems
  This run stored nothing in it and granted no access to it."
  BUCKET_CHECKED=1
}

# Before the service is pointed at the bucket: a step run on its own (release, configure, finish)
# gets the same check as step 3, so it never sends the app's files to a bucket nobody checked.
guard_bucket() {
  [ -z "$BUCKET_CHECKED" ] || return 0
  verify_bucket "If it does not exist yet, run the whole deploy (./deploy/deploy.sh), or ./deploy/deploy.sh provision, first. "
}

provision_bucket() {
  if [ "$OBJECTS" = s3 ]; then
    # >>> WHY nothing is created or read here: the bucket lives in another cloud, made in its panel,
    # and this script holds no tool that reads an S3 bucket's settings. What matters is proved by the
    # running service in the last step: that it can write, read and delete there, and that someone
    # with no key cannot (the app's "File privacy" check).
    say "3/7  Files: $(store_name s3 "" "$S3_BUCKET" "$S3_ENDPOINT" "$S3_REGION")"
    ok "the files go to this bucket; the database stays in Firestore"
    note "keep the bucket Private in its panel: the app serves files only to people who signed in (deploy/GOOGLE-UTHO.md)"
    return 0
  fi
  say "3/7  Cloud Storage"
  if exists "${G[@]}" storage buckets describe "gs://$BUCKET"; then
    verify_bucket
    ok "bucket gs://$BUCKET exists (in this project; private: uniform access, public access prevented)"
  else
    create "${G[@]}" storage buckets create "gs://$BUCKET" --location="$REGION" --uniform-bucket-level-access --public-access-prevention \
      || die "Could not create gs://$BUCKET. Bucket names are global — pass --bucket <another-name> if this one is taken."
    verify_bucket
    ok "bucket gs://$BUCKET created (private: nothing in it is ever public; the app serves files to signed-in people)"
  fi
  note "its folders are created by the service itself in the last step"
}

# ── 4. the service account ───────────────────────────────────────────────────────────────────
# The condition that keeps a grant to one database. >>> RULE: gcloud takes a grant away only when the condition is the same, letter for
# letter. So the grant and the command that takes it away (left_to_do) get it from here.
only_database() { printf 'expression=resource.name=="projects/%s/databases/%s",title=phd: database %s only' "$PROJECT" "$1" "$1"; }

provision_identity() {
  say "4/7  Service account"
  if exists "${G[@]}" iam service-accounts describe "$SA"; then
    ok "$SA exists"
  else
    create "${G[@]}" iam service-accounts create "$SA_NAME" --display-name="PhD Engineer dashboard" || die "Could not create the service account."
    ok "$SA created"
  fi
  # Exactly what the app does: read and write documents in ITS database, objects in ITS bucket.
  # >>> RULE: roles/datastore.user granted on the project reaches every database in it, so the
  # grant carries a condition naming the one database. Another app's database in the same project
  # (for example a (default) one in Datastore mode) stays out of reach.
  # >>> WHY two of them during a move: the service reads its old database until the new version runs, and after `provision` alone
  # until the data is copied. One from the time of the project-wide grant has no other grant for it, and that one goes below.
  local out db databases=("$DATABASE")
  [ -n "$CUR_PROJECT" ] || case "$CUR_DATABASE" in ""|"?"|"$DATABASE") ;; *) databases+=("$CUR_DATABASE") ;; esac
  for db in "${databases[@]}"; do
    retry "${G[@]}" projects add-iam-policy-binding "$PROJECT" --member="serviceAccount:$SA" --role=roles/datastore.user \
      --condition="$(only_database "$db")" >/dev/null \
      || die "Could not grant Firestore access to $SA."
  done
  # >>> WHY: earlier versions of this script granted the role on the whole project. Taking that
  # grant away (after the narrow one is in place) makes a re-deploy fix an existing install.
  if out="$("${G[@]}" projects remove-iam-policy-binding "$PROJECT" --member="serviceAccount:$SA" --role=roles/datastore.user --condition=None 2>&1)"; then
    note "removed the earlier project-wide Firestore grant"
  elif ! printf '%s' "$out" | grep -qi 'not found'; then
    warn "Could not remove the earlier project-wide Firestore grant of $SA. Remove it yourself: gcloud projects remove-iam-policy-binding $PROJECT --member=serviceAccount:$SA --role=roles/datastore.user --condition=None"
  fi
  local uses="Firestore database \"$DATABASE\""
  [ "${#databases[@]}" = 1 ] || uses="the Firestore databases \"$DATABASE\" and \"$CUR_DATABASE\" (the running service uses that one until it has moved)"
  if [ "$OBJECTS" = s3 ]; then
    # The S3 bucket is reached with its own access key, not with a Google identity.
    ok "can use $uses and (next step) read its own secrets, the S3 bucket's key among them — the script grants it nothing else"
    return 0
  fi
  retry "${G[@]}" storage buckets add-iam-policy-binding "gs://$BUCKET" --member="serviceAccount:$SA" --role=roles/storage.objectAdmin >/dev/null \
    || die "Could not grant bucket access to $SA."
  # >>> WHY: a big skill file goes from the browser, or from `phd skills push`, straight to the
  # bucket, to an address the app signed for that one file. Cloud Run holds no key file, so the
  # app signs by asking IAM to sign AS its own service account, and IAM allows that only with
  # this role.
  # >>> RULE: granted ON the service account itself, TO itself — never on the project, where it
  # would let the app sign as, and get tokens for, every service account the project has. On
  # itself it adds nothing but signing: the app already acts as this account.
  # >>> RESTRICTION: a refusal is a warning, not a stop. The app notices that it cannot sign and
  # takes the files through itself in parts.
  local signs=""
  if retry "${G[@]}" iam service-accounts add-iam-policy-binding "$SA" --member="serviceAccount:$SA" --role=roles/iam.serviceAccountTokenCreator >/dev/null 2>&1; then
    signs="sign addresses for single files in it as itself, "
  else
    warn "Could not let $SA sign as itself. Everything works, but big skill files pass through the app in parts instead of going straight to the bucket. Grant it later: gcloud iam service-accounts add-iam-policy-binding $SA --member=serviceAccount:$SA --role=roles/iam.serviceAccountTokenCreator --project $PROJECT"
  fi
  ok "can use $uses and the files in gs://$BUCKET, ${signs}and (next step) read its own secrets — the script grants it nothing else"
}

# ── 5. secrets ───────────────────────────────────────────────────────────────────────────────
ensure_secret() { # name, generator command…
  local name="$1"; shift
  if exists "${G[@]}" secrets describe "$name"; then
    note "$name kept as it is"
  else
    "$@" | "${G[@]}" secrets create "$name" --replication-policy=automatic --data-file=- >/dev/null || die "Could not create the secret $name."
    ok "$name created"
  fi
  retry "${G[@]}" secrets add-iam-policy-binding "$name" --member="serviceAccount:$SA" --role=roles/secretmanager.secretAccessor >/dev/null \
    || die "Could not let the service read $name."
}
# A secret only the operator holds (one half of an S3 bucket's access key): kept when Secret Manager
# has it, otherwise asked for on the terminal, hidden, and handed to gcloud on its standard input.
# >>> RESTRICTION: never a flag or an environment variable — those end up in the shell's history and
# in the list of running processes. printf is a builtin, so the value is on no command line.
typed_secret() { # name, what to ask for
  local name="$1" v=""
  if exists "${G[@]}" secrets describe "$name"; then note "$name is in Secret Manager: kept as it is"; return 0; fi
  { [ -t 0 ] && [ -r /dev/tty ]; } || die "Secret Manager has no secret $name yet ($2), and there is no terminal to ask for it on. Nothing else was created. Create it (paste, then Enter), then run this again:
    read -rs V && printf '%s' \"\$V\" | gcloud secrets create $name --data-file=- --project $PROJECT && unset V"
  printf '  %s (input hidden): ' "$2" > /dev/tty
  IFS= read -r -s v < /dev/tty || v=""
  printf '\n' > /dev/tty
  [ -n "$v" ] || die "Nothing was typed for $2. Run this again and paste it when asked."
  printf '%s' "$v" | "${G[@]}" secrets create "$name" --replication-policy=automatic --data-file=- >/dev/null \
    || { v=""; die "Could not create the secret $name."; }
  v=""
  ok "$name stored in Secret Manager"
}

# >>> WHY right after step 1 and not in step 5: the key is the one thing only the person has. Asked
# for here, every question comes before the minutes the deploy runs unattended, and a run with no
# terminal and no key stops before it has made a database or a service account. (Step 1 first: the
# Secret Manager API must be on to see what it holds.) Step 5 then lets the service read both.
ask_s3_keys() {
  [ "$OBJECTS" = s3 ] || return 0
  say "The S3 bucket's access key"
  # The two halves of the key the bucket's cloud issued for it: an access key and a secret key.
  typed_secret "$SECRET_S3_ID" "Access key of the bucket $S3_BUCKET"
  typed_secret "$SECRET_S3_KEY" "Secret key of the bucket $S3_BUCKET"
}

# A step run on its own (release, configure, finish) needs the S3 key that `provision` stores.
guard_s3_keys() {
  [ "$OBJECTS" = s3 ] || return 0
  local s
  for s in "$SECRET_S3_ID" "$SECRET_S3_KEY"; do
    exists "${G[@]}" secrets describe "$s" \
      || die "Secret Manager has no secret $s, the S3 bucket's access key. Run ./deploy/deploy.sh provision (it asks for the key), or the whole deploy, first."
  done
}

new_key() { python3 -c 'import secrets,sys; sys.stdout.write(secrets.token_urlsafe(48))'; }
new_code() { python3 -c 'import secrets,sys; a="ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; sys.stdout.write("-".join("".join(secrets.choice(a) for _ in range(4)) for _ in range(4)))'; }

provision_secrets() {
  say "5/7  Secrets (kept in Secret Manager, never in the service's settings)"
  # >>> The encryption secret is created ONCE. Replacing it would sign everyone out and make
  # the stored git credentials unreadable, so an existing one is never touched.
  case "$SECRET_MAIN" in
    "?") note "the encryption key stays as it is: PHD_SECRET is a plain setting on the service" ;;
    projects/*) note "the encryption secret is one of another project, ${SECRET_MAIN%:*}. This script gives no access there: $SA needs the role Secret Manager Secret Accessor on it" ;;
    *) ensure_secret "${SECRET_MAIN%:*}" new_key ;;
  esac
  ensure_secret "$SECRET_SETUP" new_code
  ensure_secret "$SECRET_CRON" new_key
  if [ "$OBJECTS" = s3 ]; then
    guard_s3_keys   # stored by ask_s3_keys, right after step 1
    for s in "$SECRET_S3_ID" "$SECRET_S3_KEY"; do
      retry "${G[@]}" secrets add-iam-policy-binding "$s" --member="serviceAccount:$SA" --role=roles/secretmanager.secretAccessor >/dev/null \
        || die "Could not let the service read $s."
    done
    ok "the service may read the S3 bucket's access key ($SECRET_S3_ID, $SECRET_S3_KEY)"
  fi
  if [ "$IDENTITY" = firebase ]; then
    guard_firebase_key   # stored by ask_firebase_key, right after step 1
    retry "${G[@]}" secrets add-iam-policy-binding "$SECRET_FIREBASE_KEY" --member="serviceAccount:$SA" --role=roles/secretmanager.secretAccessor >/dev/null \
      || die "Could not let the service read $SECRET_FIREBASE_KEY."
    ok "the service may read Firebase's Web API key ($SECRET_FIREBASE_KEY)"
  fi
  # Optional sign-in providers: create these secrets yourself to turn them on (deploy/README.md).
  for s in "$SECRET_GOOGLE" "$SECRET_GITHUB"; do
    if exists "${G[@]}" secrets describe "$s"; then
      retry "${G[@]}" secrets add-iam-policy-binding "$s" --member="serviceAccount:$SA" --role=roles/secretmanager.secretAccessor >/dev/null || true
    fi
  done
}

# ── 6. the service ───────────────────────────────────────────────────────────────────────────
# Those of the names in $1 ("NAME=secret:version,…") that are plain settings in the newest version, with commas between them.
plain_settings() {
  SERVICE_JSON="$NEWEST_JSON" python3 - "$1" <<'PY'
import json, os, sys
names = [s.split("=")[0] for s in sys.argv[1].split(",")]
try:
    print(",".join(e["name"] for c in json.loads(os.environ["SERVICE_JSON"])["spec"]["template"]["spec"]["containers"]
                   for e in c.get("env") or [] if e["name"] in names and "valueFrom" not in e))
except Exception:
    pass
PY
}

# Settings are MERGED into the service (--update-…), so anything you set by hand in the console survives a re-deploy.
# Removing one is explicit: --allowed-emails "" and --remove-sign-in (gcloud applies removals first).
service_settings() {
  local files="PHD_OBJECTS_BACKEND=gcs@@PHD_GCS_BUCKET=$BUCKET"
  if [ "$OBJECTS" = s3 ]; then
    files="PHD_OBJECTS_BACKEND=s3@@PHD_S3_BUCKET=$S3_BUCKET"
    [ -z "$S3_ENDPOINT" ] || files="$files@@PHD_S3_ENDPOINT=$S3_ENDPOINT"
    [ -z "$S3_REGION" ] || files="$files@@PHD_S3_REGION=$S3_REGION"
    [ -z "$S3_ADDRESSING" ] || files="$files@@PHD_S3_ADDRESSING=$S3_ADDRESSING"
  fi
  local env="PHD_MODE=hosted@@PHD_GCP_PROJECT=$PROJECT@@$files@@PHD_FIRESTORE_PREFIX=$PREFIX@@PHD_PUBLIC_URL=$PUBLIC_URL"
  local remove_env="" remove_secrets=""
  # >>> RULE: moving to the other kind of store (guard_files_store let it through: --files-copied)
  # takes the old kind's settings off, so the service cannot be left naming two buckets.
  if [ "$OBJECTS" = s3 ] && [ "$CUR_OBJECTS" = gcs ]; then
    remove_env="PHD_GCS_BUCKET"; [ "$CUR_GCS" != "?" ] || remove_secrets="PHD_GCS_BUCKET"
  elif [ "$OBJECTS" = gcs ] && [ "$CUR_OBJECTS" = s3 ]; then
    remove_env="PHD_S3_BUCKET,PHD_S3_ENDPOINT,PHD_S3_REGION,PHD_S3_ADDRESSING"
    remove_secrets="AWS_ACCESS_KEY_ID,AWS_SECRET_ACCESS_KEY"
    case "$CUR_S3_BUCKET$CUR_S3_ENDPOINT$CUR_S3_REGION$CUR_S3_ADDRESSING" in *"?"*) remove_secrets="$remove_env,$remove_secrets" ;; esac
  fi
  # What a version that nobody uses says about the places (use_version). gcloud takes off first, so what this run names itself stays.
  if [ -n "$UNDO" ]; then remove_env="${remove_env:+$remove_env,}$UNDO"; remove_secrets="${remove_secrets:+$remove_secrets,}$UNDO"; fi
  [ -z "$RESTORE" ] || env="$env@@$RESTORE"
  # >>> RULE: the database is never left to the merge. A PHD_FIRESTORE_DATABASE kept from an earlier
  # run would point the app at a database whose rules and access this run did not check. So the one the
  # service has is read first (resolve_place), checked, and written again. For (default) the setting is
  # removed both as a plain one and as one read from Secret Manager (gcloud skips a name the service
  # does not have). For a named database, a same-named secret makes gcloud refuse the update.
  if [ "$DATABASE" = "(default)" ]; then
    remove_env="PHD_FIRESTORE_DATABASE${remove_env:+,$remove_env}"; remove_secrets="PHD_FIRESTORE_DATABASE${remove_secrets:+,$remove_secrets}"
  else
    env="$env@@PHD_FIRESTORE_DATABASE=$DATABASE"
  fi
  if [ -n "$ALLOWED_EMAILS" ]; then
    env="$env@@PHD_ALLOWED_EMAILS=$ALLOWED_EMAILS"
  elif [ -n "$ALLOWED_EMAILS_GIVEN" ]; then
    # In both forms, as with the database above: whoever was on a list from a secret could still join, and the screen said "removed".
    remove_env="${remove_env:+$remove_env,}PHD_ALLOWED_EMAILS"; remove_secrets="${remove_secrets:+$remove_secrets,}PHD_ALLOWED_EMAILS"
  fi
  local secrets="PHD_SETUP_CODE=$SECRET_SETUP:latest,PHD_CRON_SECRET=$SECRET_CRON:latest"
  # A key that is no secret of this project is left alone, unless the newest version has another one (use_version).
  case "$SECRET_MAIN" in
    "?") ;;
    projects/*) [ "$SECRET_MAIN" = "$(SERVICE_JSON="$NEWEST_JSON" service_secret)" ] || secrets="PHD_SECRET=$SECRET_MAIN,$secrets" ;;
    *) secrets="PHD_SECRET=$SECRET_MAIN,$secrets" ;;
  esac
  [ "$OBJECTS" != s3 ] || secrets="$secrets,AWS_ACCESS_KEY_ID=$SECRET_S3_ID:latest,AWS_SECRET_ACCESS_KEY=$SECRET_S3_KEY:latest"
  if [ -n "$GOOGLE_CLIENT_ID" ] && exists "${G[@]}" secrets describe "$SECRET_GOOGLE"; then
    env="$env@@GOOGLE_OAUTH_CLIENT_ID=$GOOGLE_CLIENT_ID"; secrets="$secrets,GOOGLE_OAUTH_CLIENT_SECRET=$SECRET_GOOGLE:latest"
  fi
  if [ -n "$GITHUB_CLIENT_ID" ] && exists "${G[@]}" secrets describe "$SECRET_GITHUB"; then
    env="$env@@GITHUB_OAUTH_CLIENT_ID=$GITHUB_CLIENT_ID"; secrets="$secrets,GITHUB_OAUTH_CLIENT_SECRET=$SECRET_GITHUB:latest"
  fi
  if [ -n "$REMOVE_GOOGLE" ]; then
    local gone="GOOGLE_OAUTH_CLIENT_ID,GOOGLE_OAUTH_CLIENT_SECRET"
    remove_env="${remove_env:+$remove_env,}$gone"; remove_secrets="${remove_secrets:+$remove_secrets,}$gone"
  fi
  if [ -n "$REMOVE_GITHUB" ]; then
    # GitHub has two ways in, its own client and Firebase (deploy/README.md). Both go, or people could still sign in with it.
    local gone="GITHUB_OAUTH_CLIENT_ID,GITHUB_OAUTH_CLIENT_SECRET,PHD_FIREBASE_GITHUB_WEB_KEY"
    remove_env="${remove_env:+$remove_env,}$gone"; remove_secrets="${remove_secrets:+$remove_secrets,}$gone"
  fi
  # Who keeps the passwords. >>> RULE: PHD_FIREBASE_GOOGLE says only what this run read from Firebase
  # (check_firebase): set when Google is on there, removed when it is not, never kept from before.
  if [ "$IDENTITY" = firebase ]; then
    env="$env@@PHD_IDENTITY=firebase@@PHD_FIREBASE_PROJECT=$FIREBASE_PROJECT"
    if [ "$FIREBASE_GOOGLE" = 1 ]; then env="$env@@PHD_FIREBASE_GOOGLE=1"
    else remove_env="${remove_env:+$remove_env,}PHD_FIREBASE_GOOGLE"; fi
    secrets="$secrets,PHD_FIREBASE_API_KEY=$SECRET_FIREBASE_KEY:latest"
  elif [ -n "$IDENTITY_GIVEN" ]; then
    # --identity app: the Firebase settings come off. The secret itself stays in Secret Manager.
    # (gcloud skips a name the service does not have.)
    # Each is removed both as a plain setting and as one read from Secret Manager, like
    # PHD_FIRESTORE_DATABASE above: a hand-made secret setting must not leave Firebase half on.
    remove_env="${remove_env:+$remove_env,}PHD_IDENTITY,PHD_FIREBASE_PROJECT,PHD_FIREBASE_GOOGLE,PHD_FIREBASE_GITHUB_WEB_KEY"
    remove_secrets="${remove_secrets:+$remove_secrets,}PHD_FIREBASE_API_KEY,PHD_IDENTITY,PHD_FIREBASE_PROJECT,PHD_FIREBASE_GOOGLE,PHD_FIREBASE_GITHUB_WEB_KEY"
  fi
  # >>> WHY: gcloud refuses a setting from a secret where a plain one of that name is, an empty one too, unless the plain one goes in the
  # same update. A service made by hand can have them, and Settings → Cloud sends people here when one of them is empty (#card2010).
  local plain; plain="$(plain_settings "$secrets")"; [ -z "$plain" ] || remove_env="${remove_env:+$remove_env,}$plain"
  SETTINGS=(
    --region "$REGION" --service-account "$SA"
    --update-env-vars "^@@^$env" --update-secrets "$secrets"
    # >>> WHY not Cloud Run's 80: Next holds each request's body in memory, up to 32 MiB, before the
    # app's own checks run (next.config.ts), and an upload route then reads the body into a second
    # copy. Memory should cover concurrency x 64 MiB for upload-heavy use (deploy/README.md); 40 at
    # 1Gi halves what 80 allowed and keeps room for live-feed streams.
    --memory "$MEMORY" --cpu "$CPU" --concurrency "$CONCURRENCY" --min-instances "$MIN_INSTANCES" --max-instances "$MAX_INSTANCES"
    # One hour: the live feed is a long-lived stream; the browser reconnects when it ends.
    --timeout 3600 --cpu-boost --port 8080
  )
  [ -z "$remove_env" ] || SETTINGS+=(--remove-env-vars "$remove_env")
  [ -z "$remove_secrets" ] || SETTINGS+=(--remove-secrets "$remove_secrets")
}

# Everything a step that points the service somewhere checks first, whichever step it is.
guard_targets() {
  guard_files_store
  guard_data
  guard_others
  guard_database
  if [ "$OBJECTS" = s3 ]; then guard_s3_keys; else guard_bucket; fi
  guard_firebase_key
  guard_address
  # >>> WHY the read runs here too (it changes nothing in Firebase): PHD_FIREBASE_GOOGLE is written
  # only from what THIS run read. The Cloud Run button runs `provision`, then `finish` in another
  # process, so without this the service would never be told that Google is on.
  check_firebase
}

release() {
  say "6/7  Build and deploy (the first build takes a few minutes)"
  guard_targets
  service_settings
  if [ -f "$APP_DIR/../the-phd-engineer/package.json" ]; then
    node "$HERE/pack-agent.mjs" || die "Could not package the device agent for Connect."
  fi
  # --allow-unauthenticated: the APP signs people in. Cloud Run's own gate would lock out the
  # CLI, the MCP endpoint and the scheduler, none of which hold a Google identity token.
  "${G[@]}" run deploy "$SERVICE" --source "$APP_DIR" "${SETTINGS[@]}" --allow-unauthenticated \
    || die "The deploy failed. The build log link is above."
  if [ "$SHARE" = 100 ]; then ok "deployed"; else part_of_traffic "The new version is there, but not everybody gets it."; fi
}

configure() {
  say "Service settings"
  guard_targets
  service_settings
  "${G[@]}" run services update "$SERVICE" "${SETTINGS[@]}" >/dev/null || die "Could not update the service."
  if [ "$SHARE" = 100 ]; then ok "service points at the database, the bucket and the secrets"; else part_of_traffic "The new settings are there, but not everybody gets them."; fi
}

# ── 7. the daily clean-up + the self-check ───────────────────────────────────────────────────
read_secret() { "${G[@]}" secrets versions access latest --secret="$1"; }

# ── big skill files: the bucket's two settings (docs/designs/skills-library.md §9) ───────────────
# The key prefix the running service keeps its files under (PHD_GCS_PREFIX). Empty: none, or no
# service yet. "?": it is set in a way this script cannot read (from a secret).
service_object_prefix() {
  SERVICE_JSON="$SERVICE_JSON" FALLBACK="${PHD_GCS_PREFIX:-}" python3 - <<'PY'
import json, os
value = os.environ.get("FALLBACK", "")
try:
    for c in json.loads(os.environ["SERVICE_JSON"])["spec"]["template"]["spec"].get("containers", []):
        for e in c.get("env", []) or []:
            if e.get("name") == "PHD_GCS_PREFIX":
                value = "?" if "valueFrom" in e else str(e.get("value") or "")
except Exception:
    pass
print(value if value == "?" else value.strip("/"))
PY
}

# <describe --raw JSON> <folder for the files> <staging prefix> → three lines:
#   lifecycle add|have|theirs|unknown      cors add|have|skip <origin>      the clean-up rule as JSON
# "add" also writes the file to give gcloud: lifecycle.json, cors.json.
bucket_plan() {
  BUCKET_JSON="$1" python3 - "$2" "$PUBLIC_URL" "$3" <<'PY'
import json, os, sys
from urllib.parse import urlsplit
out, url, staging = sys.argv[1:4]
try:
    d = json.loads(os.environ["BUCKET_JSON"])
    if not isinstance(d, dict):
        raise ValueError("not an object")
except ValueError:
    sys.exit(2)

# The clean-up rule. >>> RULE: the prefix is the staging folder and nothing wider. Uploads in
# progress live there for an hour at most (SKILL_LIMITS.uploadMinutes), so a day-old object in it
# belongs to nobody. Every other folder holds files people keep.
ours = {"action": {"type": "Delete"}, "condition": {"age": 1, "matchesPrefix": [staging]}}
rules = (d.get("lifecycle") or {}).get("rule") or []
def clears_staging(r):
    return isinstance(r, dict) and (r.get("action") or {}).get("type") == "Delete" and (r.get("condition") or {}).get("matchesPrefix") == [staging]
if staging == "?":
    life = "unknown"
elif any(clears_staging(r) for r in rules):
    life = "have"
elif rules:
    # >>> RESTRICTION: setting a lifecycle REPLACES every rule the bucket has. Rules that delete
    # the owner's files are never sent back through this script: one field an older gcloud does
    # not know, dropped on the way, would widen a rule and delete more than its owner meant.
    life = "theirs"
else:
    life = "add"
    with open(os.path.join(out, "lifecycle.json"), "w") as f:
        json.dump({"rule": [ours]}, f)
print("lifecycle", life)

# The browser rule. >>> WHY these two headers: the browser sends exactly them with the file
# (Content-Type, and the size the address was signed for), and Cloud Storage answers the
# browser's question-before-sending only when every header it names is listed here.
HEADERS = ["Content-Type", "x-goog-content-length-range"]
parts = urlsplit(url)
host = parts.netloc.rsplit("@", 1)[-1].lower()
if host.endswith(":443"):
    host = host[:-4]
origin = "https://" + host if parts.scheme == "https" and host else ""
cors = d.get("cors") or []
low = lambda xs: [str(x).lower().rstrip("/") for x in (xs if isinstance(xs, list) else [])]
def allows(e):
    if not isinstance(e, dict):
        return False
    o, m, h = low(e.get("origin")), low(e.get("method")), low(e.get("responseHeader"))
    return (origin in o or "*" in o) and ("put" in m or "*" in m) and all(x.lower() in h for x in HEADERS)
if not origin:
    c = "skip"
elif any(allows(e) for e in cors):
    c = "have"
else:
    c = "add"
    # Unlike lifecycle rules, an entry here deletes nothing and has four plain fields, so the
    # bucket's own entries are sent back as they are, in front of the new one.
    with open(os.path.join(out, "cors.json"), "w") as f:
        json.dump(list(cors) + [{"origin": [origin], "method": ["PUT"], "responseHeader": HEADERS, "maxAgeSeconds": 3600}], f)
print("cors", c, origin or "-")
print(json.dumps({"rule": [ours]}))
PY
}

# >>> WHY: a skill can hold files of hundreds of megabytes. The app signs an address for one file
# and the browser sends the file straight to the bucket — but a browser only does that when the
# bucket says pages on the dashboard's address may (CORS). And an upload someone walks away from
# leaves its parts in skills/staging/; the app clears them once a day, and the bucket's own rule
# clears them on a day the app cannot.
# >>> RULE: neither setting opens the bucket. CORS tells a browser which pages may TRY; the bucket
# still refuses every upload that does not come to an address the app signed, for that one file
# and that exact size. The bucket stays private (step 3 checked it, and so does this step).
# >>> RESTRICTION: nothing here stops a deploy. Without these settings files pass through the app
# in parts, which is slower and nothing else.
bucket_upload_settings() {
  say "Big skill files: the bucket's settings"
  if [ "$OBJECTS" = s3 ]; then
    # An S3 bucket's settings are changed with its own key, in its own cloud: this script holds neither.
    note "an S3 bucket's rule for browser uploads (CORS) is set in its own panel, not by this script: deploy/GOOGLE-UTHO.md shows it. Until then big skill files pass through the app in parts, which works, more slowly."
    return 0
  fi
  guard_bucket
  local still="Everything works without it: big skill files pass through the app in parts."
  local json dir plan prefix staging life cors origin rule life2 cors2 rest did_life="" did_cors="" again
  json="$("${G[@]}" storage buckets describe "gs://$BUCKET" --raw --format=json 2>/dev/null)" \
    || { warn "Could not read the settings of gs://$BUCKET, so they were left as they are. $still"; return 0; }
  prefix="$(service_object_prefix)"
  if [ "$prefix" = "?" ]; then staging="?"; else staging="${prefix:+$prefix/}skills/staging/"; fi
  dir="$(mktemp -d)"
  if ! plan="$(bucket_plan "$json" "$dir" "$staging")"; then
    rm -rf "$dir"; warn "Could not understand the settings of gs://$BUCKET, so they were left as they are. $still"; return 0
  fi
  { read -r _ life; read -r _ cors origin; read -r rule; } <<<"$plan"

  if [ "$life" = add ] && "${G[@]}" storage buckets update "gs://$BUCKET" --lifecycle-file="$dir/lifecycle.json" >/dev/null 2>&1; then did_life=1; fi
  if [ "$cors" = add ] && "${G[@]}" storage buckets update "gs://$BUCKET" --cors-file="$dir/cors.json" >/dev/null 2>&1; then did_cors=1; fi
  # >>> RULE: "set" is only said after reading the bucket again and finding the setting in it.
  if [ -n "$did_life$did_cors" ]; then
    json="$("${G[@]}" storage buckets describe "gs://$BUCKET" --raw --format=json 2>/dev/null || true)"
    life2=""; cors2=""
    if plan="$(bucket_plan "$json" "$dir" "$staging" 2>/dev/null)"; then { read -r _ life2; read -r _ cors2 rest; } <<<"$plan"; fi
    [ "$life2" = have ] || did_life=""
    [ "$cors2" = have ] || did_cors=""
  fi
  rm -rf "$dir"

  case "$life" in
    have)    ok "unfinished uploads: the bucket already clears $staging" ;;
    add)
      if [ -n "$did_life" ]; then
        ok "unfinished uploads: the bucket clears what is older than a day under $staging (no other folder is touched)"
      else
        warn "Could not add the clean-up rule to gs://$BUCKET. Nothing is lost: the app clears unfinished uploads itself once a day. To add it yourself, save the line below as rule.json and run: gcloud storage buckets update gs://$BUCKET --lifecycle-file=rule.json --project $PROJECT"
        printf '      %s\n' "$rule" >&2
      fi ;;
    theirs)
      note "gs://$BUCKET has lifecycle rules of its own. Setting one replaces them all, so the script changed none. The app clears unfinished uploads itself once a day; to have the bucket do it too, add this rule to yours (Cloud Console → the bucket → Lifecycle):"
      printf '      %s\n' "$rule" ;;
    *)       note "the service keeps its files under a prefix this script cannot read, so no clean-up rule was added. The app clears unfinished uploads itself once a day." ;;
  esac
  case "$cors" in
    have)    ok "uploads from the browser: the bucket already takes them from $origin" ;;
    add)
      if [ -n "$did_cors" ]; then
        ok "uploads from the browser: a page on $origin may send a file straight to the bucket, to an address the app signed for it (the bucket stays private)"
      else
        # This step alone writes nothing on the service, so a second try has to hear again what this one was given.
        again="$(flags_for "$SERVICE" "$REGION")"
        if [ "$STEP" = uploads ]; then
          again="$again${URL_GIVEN:+ --url $URL_GIVEN}"; [ "$BUCKET" = "$CUR_GCS" ] || again="$again --bucket $BUCKET"
        fi
        warn "Could not let browsers on $origin send files straight to gs://$BUCKET. $still Run this step again later: ./deploy/deploy.sh uploads $again"
      fi ;;
    *)       note "$PUBLIC_URL is not an https address, so browsers send files through the app" ;;
  esac
}

# ANSWER_URL: where this run reaches the service, for the self-check and for the job of the clean-up. It is the address people use,
# unless that one is silent and another one answers.
ANSWER_URL=""
# >>> WHY the words are looked at: a parked page and a domain that sends people elsewhere answer as well. Such an address was written on the
# service, everybody who was not signed in was sent there, and it got the secret of the clean-up (#card2010).
# (Not grep -q: it stops reading, curl then fails, and with pipefail a dashboard that answers would be a silent one.)
answers() { curl -fsS -m 10 "$1/api/health" 2>/dev/null | grep '"ok":true' >/dev/null; }
# Three tries: a service that sleeps needs some seconds to wake. (retry waits longer, for Google to spread a change.)
answers_soon() {
  local n
  for n in 1 2 3; do
    if answers "$1"; then return 0; fi
    [ "$n" = 3 ] || sleep "$WAIT"
  done
  return 1
}
# Writes $1 on the service as the address that people use. PUBLIC_URL is the one that the service has, also when gcloud refuses.
set_address() {
  "${G[@]}" run services update "$SERVICE" --region "$REGION" --update-env-vars "PHD_PUBLIC_URL=$1" >/dev/null || return 1
  PUBLIC_URL="$1"
}

# NEXT_URL: the address that this run was given (--url), for as long as it has not answered. PUBLIC_URL is then the one that the service
# has, or gets from Cloud Run.
# >>> RULE: no release writes an address that has not answered. Whoever is not signed in is sent there at once. A run that broke off
# while it waited left people with a domain that was not ready, and no later run could tell it from one that is away for some minutes
# and is kept (wait_until_up). So a running service is asked at the new address first: a domain that is ready leads to it already. A new
# one starts at Cloud Run's address, and is asked at the other one when it runs (#card2010).
ADDRESS_CHECKED="" NEXT_URL=""
guard_address() {
  [ -z "$ADDRESS_CHECKED" ] || return 0
  ADDRESS_CHECKED=1
  local has="${CUR_URL:-$STABLE_URL}"
  if [ -z "$URL_GIVEN" ] || [ "$URL_GIVEN" = "$has" ]; then return 0; fi
  if [ -n "$SERVICE_JSON" ]; then
    note "Asking whether the dashboard answers at $URL_GIVEN."
    if answers_soon "$URL_GIVEN"; then ok "$URL_GIVEN answers"; return 0; fi
    warn "The dashboard does not answer at $URL_GIVEN, so its address is $has for now. This run asks once more at the end."
  else
    note "A new dashboard starts at $has. When it runs, this script asks $URL_GIVEN and makes that its address if it answers."
  fi
  NEXT_URL="$URL_GIVEN"; PUBLIC_URL="$has"
}
use_next_url() {
  [ -n "$NEXT_URL" ] || return 0
  note "Asking whether the dashboard answers at $NEXT_URL."
  answers_soon "$NEXT_URL" || { note "The dashboard does not answer at $NEXT_URL yet."; return 0; }
  if ! set_address "$NEXT_URL"; then
    warn "$NEXT_URL answers, but it could not be written on the service (gcloud's reason is above). The service has $PUBLIC_URL as its address."
    return 0
  fi
  ANSWER_URL="$NEXT_URL" NEXT_URL=""
  ok "$PUBLIC_URL answers, and the service has it as its address now"
}

wait_until_up() {
  local i at reported="" early=5 silent
  # The address of a new service is replaced below when it is silent, so that one gets the whole time first.
  [ -n "$CUR_URL" ] || [ "$STEP" = status ] || early=30
  for i in $(seq 1 30); do
    if answers "$PUBLIC_URL"; then ANSWER_URL="$PUBLIC_URL"; return 0; fi
    [ "$i" != 1 ] || note "$PUBLIC_URL does not answer yet. This run goes on asking, for some minutes at most."
    # Next: the address that this run was given, the one the service had before, then the one Cloud Run reports (a project created before
    # 2024 may not have the stable one). When one of them answers, the dashboard runs, and waiting longer does not help.
    [ "$i" != "$early" ] || reported="$("${G[@]}" run services describe "$SERVICE" --region "$REGION" --format='value(status.url)' 2>/dev/null || true)"
    if [ $((i % 5)) = 0 ]; then
      for at in "$NEXT_URL" "$CUR_URL" "$reported"; do
        if [ -n "$at" ] && [ "$at" != "$PUBLIC_URL" ] && answers "$at"; then ANSWER_URL="$at"; break 2; fi
      done
    fi
    sleep "$WAIT"
  done
  [ -n "$ANSWER_URL" ] || return 1
  if [ "$STEP" = status ] && [ "$PUBLIC_URL" != "$CUR_URL" ]; then
    warn "$PUBLIC_URL does not answer. The dashboard itself runs: $ANSWER_URL answers."
    return 0
  fi
  # >>> RESTRICTION: the address that the service already had is replaced only by the one that this run was given, and `status` replaces
  # none. A domain that was away for some minutes would be gone from every sign-in and invitation, and the next run would keep the new
  # one (#card1998). For the same reason that address comes back when the new one is silent after all, also when both are.
  if [ "$PUBLIC_URL" != "$CUR_URL" ] || [ "$ANSWER_URL" = "$NEXT_URL" ]; then
    silent="$PUBLIC_URL" at="${CUR_URL:-$ANSWER_URL}"
    if [ "$ANSWER_URL" = "$NEXT_URL" ]; then at="$NEXT_URL" NEXT_URL=""; fi
    set_address "$at" || die "The service has $silent as its address, and $silent does not answer. $at could not be written in its place (gcloud's reason is above). The dashboard itself runs: $ANSWER_URL answers. Run this again with --url $ANSWER_URL."
    warn "$silent does not answer; using $at."
    [ "$silent" != "$URL_GIVEN" ] || NEXT_URL="$silent"
  fi
  [ "$PUBLIC_URL" = "$ANSWER_URL" ] \
    || warn "$PUBLIC_URL does not answer, and people sign in there. The dashboard itself runs: $ANSWER_URL answers. Look at the domain first. To use another address, run this: ./deploy/deploy.sh $(flags_for "$SERVICE" "$REGION") --url https://…"
}

# Where the job lives. >>> WHY not always $REGION: nine regions of Cloud Run have no Cloud Scheduler (Madrid and Finland among
# them, 29 December 2026). The job only calls the address, so a region nearby serves as well.
scheduler_region() {
  local r near="" all; all="$("${G[@]}" scheduler locations list --format='value(locationId)' 2>/dev/null || true)"
  for r in ${all:-$REGION}; do
    if [ "$r" = "$REGION" ]; then printf '%s' "$r"; return 0; fi
    if [ -z "$near" ] && [ "${r%%-*}" = "${REGION%%-*}" ]; then near="$r"; fi      # the first one on the same continent
  done
  printf '%s' "${near:-europe-west1}"
}

SCHEDULED=""      # the daily call was set up in this run
schedule_cleanup() {
  say "7/7  Daily clean-up"
  local cron where there="" state out=""; cron="$(read_secret "$SECRET_CRON")"; where="$(scheduler_region)"
  [ "$where" = "$REGION" ] || there=" ($REGION has no Cloud Scheduler, so the job is in $where)"
  local common=(--location "$where" --schedule "17 3 * * *" --time-zone "Etc/UTC" --uri "$ANSWER_URL/api/cron/housekeeping" --http-method POST --attempt-deadline 300s)
  local ask=("${G[@]}" scheduler jobs describe "$JOB" --location "$where" --format='value(state)')
  state="$("${ask[@]}" 2>/dev/null || true)"
  # >>> WHY not `create`, for which a job that is there already is success: this question can fail for a job that is there. It may be
  # paused, or call an old address with an old secret, and it was said to run every day (#card2010). So that one is updated too.
  if [ -z "$state" ] && out="$("${G[@]}" scheduler jobs create http "$JOB" "${common[@]}" --headers "Authorization=Bearer $cron" 2>&1)"; then
    ok "job $JOB runs every day at 03:17 UTC$there"
  elif [ -n "$state" ] || printf '%s' "$out" | grep -qiE 'already exists|ALREADY_EXISTS'; then
    "${G[@]}" scheduler jobs update http "$JOB" "${common[@]}" --update-headers "Authorization=Bearer $cron" >/dev/null 2>&1 \
      && ok "job $JOB updated$there" || { warn "Could not update the job $JOB in Cloud Scheduler ($where). It may not start the clean-up any more."; return 0; }
    [ -n "$state" ] || state="$("${ask[@]}" 2>/dev/null || true)"
    [ -n "$state" ] || { warn "Could not read whether the job $JOB is paused. If it is, the clean-up runs only on days when someone opens Files. Look at it: gcloud scheduler jobs describe $JOB --location $where --project $PROJECT"; return 0; }
    # It stays paused: somebody may have stopped the deleting on purpose. The sentence says what else starts it (`housekeepingIfDue` in
    # src/lib/files.ts), or that person counts on nothing being deleted.
    [ "$state" != PAUSED ] || { warn "The job $JOB is paused, so the clean-up runs only on days when someone opens Files. To keep what is in the Bin, and pasted files that nothing uses, enter 0 for both under Settings, Files. To let the job run again: gcloud scheduler jobs resume $JOB --location $where --project $PROJECT"; return 0; }
  else
    warn "Could not make the job $JOB in Cloud Scheduler ($where), or see whether it is there. If there is none, the clean-up runs only on days when someone opens Files, or when another computer starts it: deploy/README.md, \"The daily clean-up without Cloud Scheduler\"."; return 0
  fi
  # >>> RESTRICTION: the job is not started here. A run that points at the wrong database, or at files that were just moved, would
  #     delete for good what it finds unused there, before anybody can look (#card1921). The self-check tells the app that the job is set up.
  SCHEDULED=1
}

# >>> WHY its own step before schedule_cleanup: the job keeps the address that it gets, and wait_until_up may settle on another one.
settle_address() {
  [ -z "$ANSWER_URL" ] || return 0
  local next="$NEXT_URL"
  wait_until_up || die "$PUBLIC_URL does not answer. See the logs: gcloud run services logs read $SERVICE --region $REGION --project $PROJECT"
  [ -z "$next" ] || use_next_url      # not one that wait_until_up has just taken back
}

self_check() {
  say "Checking the running service"
  settle_address
  local cron body code heard=0
  cron="$(read_secret "$SECRET_CRON")"
  body="$(mktemp)"
  code="$(curl -sS -m 120 -o "$body" -w '%{http_code}' -X POST -H "Authorization: Bearer $cron" "$ANSWER_URL/api/cron/setup${SCHEDULED:+?scheduled=1}" || true)"
  python3 - "$body" "$code" <<'PY' || heard=$?
import json, sys
raw = open(sys.argv[1], encoding="utf-8", errors="replace").read()
try:
    d = json.loads(raw)
except ValueError:
    d = None
checks = d.get("checks") if isinstance(d, dict) else None
# >>> RULE: what is no list of checks ends with 2. The sentence for 1 points at the marks above it (#card1675).
if not isinstance(checks, list) or not checks:
    print("  ! it did not answer" if sys.argv[2] == "000" else f"  ! it answered {sys.argv[2]}: {' '.join(raw.split())[:300] or 'nothing'}")
    sys.exit(2)
mark = {"ok": "✓", "warn": "!", "fail": "✗"}
for c in checks:
    print(f"  {mark.get(c['state'], '?')} {c['label']}: {c['detail']}")
    if c["state"] != "ok" and c.get("fix"):
        print(f"      → {c['fix']}")
folders = d.get("bucket", {}).get("folders", [])
if folders:
    print("  · bucket folders: " + "  ".join(f["prefix"] for f in folders if f["present"]))
sys.exit(0 if d.get("ok") else 1)
PY
  rm -f "$body"
  [ "$heard" != 0 ] || return 0
  [ "$STEP" = status ] || left_to_do      # the new version runs, so what it leaves to a person holds, also when this run ends here
  # Another dashboard says "ok" to `answers` as well. Only this one knows the secret.
  if [ "$code" = 401 ] && [ "$ANSWER_URL" != "$STABLE_URL" ]; then
    die "$ANSWER_URL answers, but it refused the secret of $SERVICE, so it looks like another dashboard. People who are not signed in are sent to that address. To give $SERVICE its own one back, run this: ./deploy/deploy.sh $(flags_for "$SERVICE" "$REGION") --url $STABLE_URL"
  fi
  case "$heard" in
    1) die "The service is running but not fully wired up (see above). Fix what is marked and run this script again." ;;
    *) die "The service is running, but it did not say whether everything is wired up. The logs may say why: gcloud run services logs read $SERVICE --region $REGION --project $PROJECT. Then run this script again." ;;
  esac
}

summary() {
  local code look=""; code="$(read_secret "$SECRET_SETUP" 2>/dev/null || true)"
  [ "$ACCEPT_EXISTING_RULES" != 1 ] || look="
                 This command does not check the Firebase security rules. So look at them first: none may match collections starting with \"${PREFIX}_\"."
  if [ "$SHARE" = 100 ]; then say "Done"; else say "Not everybody gets the new version yet"; part_of_traffic "The checks above asked the version that people get, which may be an older one."; fi
  cat <<EOF
  Open           $PUBLIC_URL
  Setup code     ${code:-"(read it with: gcloud secrets versions access latest --secret=$SECRET_SETUP --project $PROJECT)"}
                 The first person to enter it becomes the owner. It is not needed again.

  On each computer where you use Claude Code:
      Open $PUBLIC_URL/connect and copy the macOS or Linux install command into Terminal.
      Then run these, one after the other. The last one belongs in the folder of a project.
      phd login --url $PUBLIC_URL
      phd setup
      phd link
  Only the tools, nothing installed (any MCP client):
      claude mcp add --transport http phd $PUBLIC_URL/api/mcp

  Update later:  git pull && ./deploy/deploy.sh $(flags_for "$SERVICE" "$REGION") --yes$look
  Logs:          gcloud run services logs read $SERVICE --region $REGION --project $PROJECT
EOF
  left_to_do
}

# What this run leaves to a person, as the last lines on the screen. What was said before the build is far above by then.
left_to_do() {
  local what
  [ -z "$NEXT_URL" ] || LEFT+=("The dashboard is at $PUBLIC_URL, not at $NEXT_URL yet. When $NEXT_URL/api/health shows \"ok\":true in your browser, run this:
      ./deploy/deploy.sh $(flags_for "$SERVICE" "$REGION") --url $NEXT_URL")
  # >>> WHY the script does not do this itself: people use the old version, and with it the old database, until the new one has taken over.
  [ -n "$CUR_PROJECT" ] || case "$CUR_DATABASE" in
    ""|"?"|"$DATABASE") ;;
    *) [ -n "$OLD_USED" ] || LEFT+=("The account of the dashboard can still use the old database \"$CUR_DATABASE\". When everything is there in the new one, and nobody uses the old version of the dashboard any more, take that access away:
      gcloud projects remove-iam-policy-binding $PROJECT --member=serviceAccount:$SA --role=roles/datastore.user --condition='$(only_database "$CUR_DATABASE")'") ;;
  esac
  [ "${#LEFT[@]}" = 0 ] || for what in "${LEFT[@]}"; do warn "$what"; done
}

# ── go ───────────────────────────────────────────────────────────────────────────────────────
resolve_settings
case "$STEP" in
  # >>> WHY check_firebase before the keys are asked for: a Firebase project nobody can sign in to
  # stops the run before anything is stored, the typed key included.
  all)       confirm; enable_apis; check_firebase; ask_s3_keys; ask_firebase_key; provision_firestore; provision_bucket; provision_identity; provision_secrets; release; settle_address; schedule_cleanup; self_check; bucket_upload_settings; summary ;;
  provision) guard_files_store; guard_others; enable_apis; check_firebase; ask_s3_keys; ask_firebase_key; provision_firestore; provision_bucket; provision_identity; provision_secrets ;;
  release)   release; use_next_url; left_to_do ;;
  configure) configure; use_next_url; left_to_do ;;
  finish)    configure; settle_address; schedule_cleanup; self_check; bucket_upload_settings; summary ;;
  status)    self_check ;;
  # >>> WHY after the self-check in "all" and "finish": the check settles the address people use
  # (wait_until_up), and that address is the one the bucket is told about.
  uploads)   bucket_upload_settings ;;
esac
