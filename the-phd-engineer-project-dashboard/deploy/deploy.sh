#!/usr/bin/env bash
#
# Deploy the PhD Engineer dashboard to Google Cloud — one command, safe to run again.
#
#     ./deploy/deploy.sh                         # asks for the project and region, then does everything
#     ./deploy/deploy.sh --project my-proj --region asia-south1 --yes
#
# What it creates (only what is missing — no data, bucket or secret is ever deleted or overwritten):
#   1. the Google Cloud APIs the app uses
#   2. a Firestore database, its composite indexes and its TTL policies   (deploy/firestore.indexes.json)
#   3. a Cloud Storage bucket, private, for every uploaded file
#   4. a service account that can reach exactly that database and that bucket
#   5. three secrets in Secret Manager: the encryption secret, the one-time setup code, the scheduler's secret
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
PROJECT="${PHD_GCP_PROJECT:-${GOOGLE_CLOUD_PROJECT:-}}"
REGION="${PHD_REGION:-${GOOGLE_CLOUD_REGION:-}}"
SERVICE="${PHD_SERVICE:-${K_SERVICE:-phd-engineer}}"
BUCKET="${PHD_GCS_BUCKET:-}"
DATABASE="${PHD_FIRESTORE_DATABASE:-(default)}"
FIRESTORE_LOCATION="${PHD_FIRESTORE_LOCATION:-}"
PREFIX="${PHD_FIRESTORE_PREFIX:-phd}"
PUBLIC_URL="${PHD_PUBLIC_URL:-}"
ALLOWED_EMAILS="${PHD_ALLOWED_EMAILS:-}"
# >>> WHY a separate "given" flag: the service's settings are merged, so leaving --allowed-emails
# out keeps the list already on the service, and only an explicit empty value removes it.
ALLOWED_EMAILS_GIVEN="${ALLOWED_EMAILS:+1}"
GOOGLE_CLIENT_ID="${GOOGLE_OAUTH_CLIENT_ID:-}"
GITHUB_CLIENT_ID="${GITHUB_OAUTH_CLIENT_ID:-}"
REMOVE_GOOGLE=""
REMOVE_GITHUB=""
# >>> RESTRICTION: only the value 1 turns the rules check off. A safety check must not be skipped
# by PHD_ACCEPT_EXISTING_RULES=0 or =false, which read as "do not accept".
ACCEPT_EXISTING_RULES="${PHD_ACCEPT_EXISTING_RULES:-}"
MEMORY="${PHD_MEMORY:-1Gi}"
CONCURRENCY="${PHD_CONCURRENCY:-40}"
MAX_INSTANCES="${PHD_MAX_INSTANCES:-3}"
MIN_INSTANCES="${PHD_MIN_INSTANCES:-0}"
ASSUME_YES="${PHD_YES:-}"
STEP="all"
# Seconds added to each wait for an API this run has just turned on (4: about a minute in all).
# >>> RESTRICTION: for test/secDeploy*.test.ts only, one digit. It changes how long the deploy waits,
# never whether a check runs: an API that still answers "off" after the last wait stops the deploy.
WAIT="${PHD_TEST_WAIT_SECONDS:-4}"; [[ "$WAIT" =~ ^[0-9]$ ]] || WAIT=4

usage() { sed -n '2,34p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; cat <<'EOF'

Options:
  --project ID             Google Cloud project (default: the gcloud configuration's)
  --region REGION          Cloud Run region, e.g. asia-south1, us-central1, europe-west1
  --service NAME           Cloud Run service name (default: phd-engineer)
  --bucket NAME            bucket name (default: <project>-phd-files)
  --database ID            Firestore database id (default: (default))
  --firestore-location L   where the database lives, if not the region (e.g. nam5, eur3)
  --url https://…          the address people will use, if you map a custom domain
  --allowed-emails a@x,b@y who may sign in with Google / GitHub without an invitation;
                           --allowed-emails "" removes the list (left out: the service keeps its list)
  --remove-sign-in P       turn off sign-in with P (google or github) on the service
  --accept-existing-rules  use the database even though Firebase security rules are published
                           for it — only once you have checked that none of them match the
                           collections the app uses (they start with "phd_"). Env: =1 only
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
    --database) DATABASE="$2"; shift 2 ;;
    --firestore-location) FIRESTORE_LOCATION="$2"; shift 2 ;;
    --url) PUBLIC_URL="${2%/}"; shift 2 ;;
    --allowed-emails) ALLOWED_EMAILS="$2"; ALLOWED_EMAILS_GIVEN=1; shift 2 ;;
    --remove-sign-in)
      case "$2" in
        google) REMOVE_GOOGLE=1 ;;
        github) REMOVE_GITHUB=1 ;;
        *) echo "--remove-sign-in takes google or github, not '$2'." >&2; exit 2 ;;
      esac
      shift 2 ;;
    --accept-existing-rules) ACCEPT_EXISTING_RULES=1; shift ;;
    --min-instances) MIN_INSTANCES="$2"; shift 2 ;;
    --max-instances) MAX_INSTANCES="$2"; shift 2 ;;
    --memory) MEMORY="$2"; shift 2 ;;
    --concurrency) CONCURRENCY="$2"; shift 2 ;;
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
if ! [[ "$CONCURRENCY" =~ ^[1-9][0-9]{0,3}$ ]] || [ "$CONCURRENCY" -gt 1000 ]; then
  echo "--concurrency takes a whole number from 1 to 1000, not '$CONCURRENCY'." >&2; exit 2
fi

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

  [ -n "$REGION" ] || REGION="$(gcloud config get-value run/region 2>/dev/null || true)"
  [ "$REGION" = "(unset)" ] && REGION=""
  if [ -z "$REGION" ]; then
    if [ -t 0 ] && [ -z "$ASSUME_YES" ]; then
      printf 'Region [us-central1] (pick the one nearest you, e.g. asia-south1, europe-west1): '; read -r REGION
    fi
    REGION="${REGION:-us-central1}"
  fi
  FIRESTORE_LOCATION="${FIRESTORE_LOCATION:-$REGION}"
  BUCKET="${BUCKET:-${PROJECT//[:.]/-}-phd-files}"
  SA_NAME="$SERVICE"
  SA="${SA_NAME}@${PROJECT}.iam.gserviceaccount.com"
  SECRET_MAIN="${SERVICE}-secret"
  SECRET_SETUP="${SERVICE}-setup-code"
  SECRET_CRON="${SERVICE}-cron-secret"
  SECRET_GOOGLE="${SERVICE}-google-oauth-secret"
  SECRET_GITHUB="${SERVICE}-github-oauth-secret"
  JOB="${SERVICE}-housekeeping"

  gcloud projects describe "$PROJECT" --format='value(projectNumber)' >/dev/null 2>&1 \
    || die "Cannot open project '$PROJECT'. Check the id, and that you are signed in: gcloud auth login"
  PROJECT_NUMBER="$(gcloud projects describe "$PROJECT" --format='value(projectNumber)')"
  # Cloud Run gives every service this stable address; knowing it before the first deploy lets
  # sign-in links be right from the first request.
  [ -n "$PUBLIC_URL" ] || PUBLIC_URL="https://${SERVICE}-${PROJECT_NUMBER}.${REGION}.run.app"
  G=(gcloud --project "$PROJECT" --quiet)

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

# The running service's allow-list and client ids, one per line (empty: not set, or no service yet).
service_sign_in() {
  local json; json="$("${G[@]}" run services describe "$SERVICE" --region "$REGION" --format=json 2>/dev/null || true)"
  SERVICE_JSON="$json" python3 - <<'PY'
import json, os
env = {}
try:
    for c in json.loads(os.environ["SERVICE_JSON"])["spec"]["template"]["spec"].get("containers", []):
        for e in c.get("env", []) or []:
            env[e.get("name")] = " ".join(str(e.get("value", "set")).split())
except Exception:
    pass
for name in ("PHD_ALLOWED_EMAILS", "GOOGLE_OAUTH_CLIENT_ID", "GITHUB_OAUTH_CLIENT_ID"):
    print(env.get(name, ""))
PY
}

# Who can sign in once this run is done. Settings are merged into the service, so what is already
# on it stays unless this run changes it: show that, so nobody believes a left-out flag removed it.
sign_in_plan() {
  local cur_allowed="" cur_google="" cur_github=""
  { read -r cur_allowed; read -r cur_google; read -r cur_github; } < <(service_sign_in || true) || true

  if [ -n "$ALLOWED_EMAILS" ]; then
    printf '  Allow-list   %s — may join by signing in with Google or GitHub, without an invitation\n' "$ALLOWED_EMAILS"
  elif [ -n "$ALLOWED_EMAILS_GIVEN" ] && [ -n "$cur_allowed" ]; then
    printf '  Allow-list   removed (was %s) — only people you invite can join\n' "$cur_allowed"
  elif [ -n "$cur_allowed" ]; then
    printf '  Allow-list   %s — kept from the running service (--allowed-emails "" removes it)\n' "$cur_allowed"
  else
    printf '  Allow-list   none — only people you invite can join\n'
  fi

  local p label id remove current_id secret
  for p in google github; do
    if [ "$p" = google ]; then label=Google; id="$GOOGLE_CLIENT_ID"; remove="$REMOVE_GOOGLE"; current_id="$cur_google"; secret="$SECRET_GOOGLE"
    else label=GitHub; id="$GITHUB_CLIENT_ID"; remove="$REMOVE_GITHUB"; current_id="$cur_github"; secret="$SECRET_GITHUB"; fi
    if [ -n "$remove" ]; then
      printf '  %-12s turned off by this run\n' "$label"
    elif [ -n "$id" ] && exists "${G[@]}" secrets describe "$secret"; then
      printf '  %-12s on\n' "$label"
    elif [ -n "$id" ]; then
      printf '  %-12s off — there is no secret %s in Secret Manager yet (deploy/README.md)\n' "$label" "$secret"
    elif [ -n "$current_id" ]; then
      printf '  %-12s stays on, as set on the running service (--remove-sign-in %s turns it off)\n' "$label" "$p"
    else
      printf '  %-12s off\n' "$label"
    fi
  done
}

confirm() {
  say "PhD Engineer → Google Cloud"
  cat <<EOF
  Project      $PROJECT
  Region       $REGION
  Service      $SERVICE  →  $PUBLIC_URL
  Database     Firestore "$DATABASE" in $FIRESTORE_LOCATION   (collections start with "${PREFIX}_")
  Files        gs://$BUCKET
  Scale        $MIN_INSTANCES to $MAX_INSTANCES instances, $MEMORY each, at most $CONCURRENCY requests at a time on each
EOF
  sign_in_plan
  cat <<EOF

  Costs: with no traffic this is within Google Cloud's free tier (Cloud Run scales to zero;
  Firestore and Cloud Storage bill for what is stored and read). The project needs billing enabled.
EOF
  [ "$DATABASE" = "(default)" ] || note "Only the (default) database is covered by Firestore's free daily quota: \"$DATABASE\" is billed from its first read."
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
  if "${G[@]}" services enable iamcredentials.googleapis.com >/dev/null 2>&1; then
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
  local first="A separate database that only the app uses: run again with --database $other."
  [ "$DATABASE" != "(default)" ] || quota=" Only the (default) database is covered by Firestore's free daily quota, so a named one is billed from its first read."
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
    ways="Three"
    more="
    3. If no web or mobile app uses them, delete them (the published rules named $RULES_RELEASE), then run again:
         gcloud auth print-access-token | sed 's/^/Authorization: Bearer /' | curl -sS -X DELETE -H @- -H 'x-goog-user-project: $PROJECT' $RULES_API_REAL/v1/projects/$PROJECT/releases/$RULES_RELEASE"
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
  Nothing was stored in it, and no access to it was granted."
  BUCKET_CHECKED=1
}

# Before the service is pointed at the bucket: a step run on its own (release, configure, finish)
# gets the same check as step 3, so it never sends the app's files to a bucket nobody checked.
guard_bucket() {
  [ -z "$BUCKET_CHECKED" ] || return 0
  verify_bucket "If it does not exist yet, run the whole deploy (./deploy/deploy.sh), or ./deploy/deploy.sh provision, first. "
}

provision_bucket() {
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
  local out
  retry "${G[@]}" projects add-iam-policy-binding "$PROJECT" --member="serviceAccount:$SA" --role=roles/datastore.user \
    --condition="expression=resource.name==\"projects/$PROJECT/databases/$DATABASE\",title=phd: database $DATABASE only" >/dev/null \
    || die "Could not grant Firestore access to $SA."
  # >>> WHY: earlier versions of this script granted the role on the whole project. Taking that
  # grant away (after the narrow one is in place) makes a re-deploy fix an existing install.
  if out="$("${G[@]}" projects remove-iam-policy-binding "$PROJECT" --member="serviceAccount:$SA" --role=roles/datastore.user --condition=None 2>&1)"; then
    note "removed the earlier project-wide Firestore grant"
  elif ! printf '%s' "$out" | grep -qi 'not found'; then
    warn "Could not remove the earlier project-wide Firestore grant of $SA. Remove it yourself: gcloud projects remove-iam-policy-binding $PROJECT --member=serviceAccount:$SA --role=roles/datastore.user --condition=None"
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
  ok "can use Firestore database \"$DATABASE\" and the files in gs://$BUCKET, ${signs}and (next step) read its own secrets — the script grants it nothing else"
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
new_key() { python3 -c 'import secrets,sys; sys.stdout.write(secrets.token_urlsafe(48))'; }
new_code() { python3 -c 'import secrets,sys; a="ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; sys.stdout.write("-".join("".join(secrets.choice(a) for _ in range(4)) for _ in range(4)))'; }

provision_secrets() {
  say "5/7  Secrets (kept in Secret Manager, never in the service's settings)"
  # >>> The encryption secret is created ONCE. Replacing it would sign everyone out and make
  # the stored git credentials unreadable, so an existing one is never touched.
  ensure_secret "$SECRET_MAIN" new_key
  ensure_secret "$SECRET_SETUP" new_code
  ensure_secret "$SECRET_CRON" new_key
  # Optional sign-in providers: create these secrets yourself to turn them on (deploy/README.md).
  for s in "$SECRET_GOOGLE" "$SECRET_GITHUB"; do
    if exists "${G[@]}" secrets describe "$s"; then
      retry "${G[@]}" secrets add-iam-policy-binding "$s" --member="serviceAccount:$SA" --role=roles/secretmanager.secretAccessor >/dev/null || true
    fi
  done
}

# ── 6. the service ───────────────────────────────────────────────────────────────────────────
# Settings are MERGED into the service (--update-…), so anything you set by hand in the console survives a re-deploy.
# Removing one is explicit: --allowed-emails "" and --remove-sign-in (gcloud applies removals first).
service_settings() {
  local env="PHD_MODE=hosted@@PHD_GCP_PROJECT=$PROJECT@@PHD_GCS_BUCKET=$BUCKET@@PHD_FIRESTORE_PREFIX=$PREFIX@@PHD_PUBLIC_URL=$PUBLIC_URL"
  local remove_env="" remove_secrets=""
  # >>> RULE: the database is never left to the merge. A PHD_FIRESTORE_DATABASE kept from an earlier
  # run would point the app at a database whose rules and access this run did not check. It is
  # removed both as a plain setting and as one read from Secret Manager (gcloud skips a name the
  # service does not have). For a named database, a same-named secret makes gcloud refuse the update.
  if [ "$DATABASE" = "(default)" ]; then
    remove_env="PHD_FIRESTORE_DATABASE"; remove_secrets="PHD_FIRESTORE_DATABASE"
  else
    env="$env@@PHD_FIRESTORE_DATABASE=$DATABASE"
  fi
  if [ -n "$ALLOWED_EMAILS" ]; then
    env="$env@@PHD_ALLOWED_EMAILS=$ALLOWED_EMAILS"
  elif [ -n "$ALLOWED_EMAILS_GIVEN" ]; then
    remove_env="${remove_env:+$remove_env,}PHD_ALLOWED_EMAILS"
  fi
  local secrets="PHD_SECRET=$SECRET_MAIN:latest,PHD_SETUP_CODE=$SECRET_SETUP:latest,PHD_CRON_SECRET=$SECRET_CRON:latest"
  if [ -n "$GOOGLE_CLIENT_ID" ] && exists "${G[@]}" secrets describe "$SECRET_GOOGLE"; then
    env="$env@@GOOGLE_OAUTH_CLIENT_ID=$GOOGLE_CLIENT_ID"; secrets="$secrets,GOOGLE_OAUTH_CLIENT_SECRET=$SECRET_GOOGLE:latest"
  fi
  if [ -n "$GITHUB_CLIENT_ID" ] && exists "${G[@]}" secrets describe "$SECRET_GITHUB"; then
    env="$env@@GITHUB_OAUTH_CLIENT_ID=$GITHUB_CLIENT_ID"; secrets="$secrets,GITHUB_OAUTH_CLIENT_SECRET=$SECRET_GITHUB:latest"
  fi
  if [ -n "$REMOVE_GOOGLE" ]; then
    remove_env="${remove_env:+$remove_env,}GOOGLE_OAUTH_CLIENT_ID"; remove_secrets="${remove_secrets:+$remove_secrets,}GOOGLE_OAUTH_CLIENT_SECRET"
  fi
  if [ -n "$REMOVE_GITHUB" ]; then
    remove_env="${remove_env:+$remove_env,}GITHUB_OAUTH_CLIENT_ID"; remove_secrets="${remove_secrets:+$remove_secrets,}GITHUB_OAUTH_CLIENT_SECRET"
  fi
  SETTINGS=(
    --region "$REGION" --service-account "$SA"
    --update-env-vars "^@@^$env" --update-secrets "$secrets"
    # >>> WHY not Cloud Run's 80: Next holds each request's body in memory, up to 32 MiB, before the
    # app's own checks run (next.config.ts), and an upload route then reads the body into a second
    # copy. Memory should cover concurrency x 64 MiB for upload-heavy use (deploy/README.md); 40 at
    # 1Gi halves what 80 allowed and keeps room for live-feed streams.
    --memory "$MEMORY" --cpu 1 --concurrency "$CONCURRENCY" --min-instances "$MIN_INSTANCES" --max-instances "$MAX_INSTANCES"
    # One hour: the live feed is a long-lived stream; the browser reconnects when it ends.
    --timeout 3600 --cpu-boost --port 8080
  )
  [ -z "$remove_env" ] || SETTINGS+=(--remove-env-vars "$remove_env")
  [ -z "$remove_secrets" ] || SETTINGS+=(--remove-secrets "$remove_secrets")
}

release() {
  say "6/7  Build and deploy (the first build takes a few minutes)"
  guard_database
  guard_bucket
  service_settings
  # --allow-unauthenticated: the APP signs people in. Cloud Run's own gate would lock out the
  # CLI, the MCP endpoint and the scheduler, none of which hold a Google identity token.
  "${G[@]}" run deploy "$SERVICE" --source "$APP_DIR" "${SETTINGS[@]}" --allow-unauthenticated \
    || die "The deploy failed. The build log link is above."
  ok "deployed"
}

configure() {
  say "Service settings"
  guard_database
  guard_bucket
  service_settings
  "${G[@]}" run services update "$SERVICE" "${SETTINGS[@]}" >/dev/null || die "Could not update the service."
  ok "service points at the database, the bucket and the secrets"
}

# ── 7. the daily clean-up + the self-check ───────────────────────────────────────────────────
read_secret() { "${G[@]}" secrets versions access latest --secret="$1"; }

# ── big skill files: the bucket's two settings (docs/designs/skills-library.md §9) ───────────────
# The key prefix the running service keeps its files under (PHD_GCS_PREFIX). Empty: none, or no
# service yet. "?": it is set in a way this script cannot read (from a secret).
service_object_prefix() {
  local json; json="$("${G[@]}" run services describe "$SERVICE" --region "$REGION" --format=json 2>/dev/null || true)"
  SERVICE_JSON="$json" FALLBACK="${PHD_GCS_PREFIX:-}" python3 - <<'PY'
import json, os
value = os.environ.get("FALLBACK", "")
try:
    for c in json.loads(os.environ["SERVICE_JSON"])["spec"]["template"]["spec"].get("containers", []):
        for e in c.get("env", []) or []:
            if e.get("name") == "PHD_GCS_PREFIX":
                value = str(e["value"]) if "value" in e else "?"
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
  guard_bucket
  local still="Everything works without it: big skill files pass through the app in parts."
  local json dir plan prefix staging life cors origin rule life2 cors2 rest did_life="" did_cors=""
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
        warn "Could not let browsers on $origin send files straight to gs://$BUCKET. $still Run this step again later: ./deploy/deploy.sh uploads --project $PROJECT --region $REGION"
      fi ;;
    *)       note "$PUBLIC_URL is not an https address, so browsers send files through the app" ;;
  esac
}

wait_until_up() {
  local i
  for i in $(seq 1 30); do
    if curl -fsS -m 10 "$PUBLIC_URL/api/health" >/dev/null 2>&1; then return 0; fi
    sleep 4
  done
  # A project created before 2024 may not have the stable address; fall back to the one Cloud Run reports.
  local reported; reported="$("${G[@]}" run services describe "$SERVICE" --region "$REGION" --format='value(status.url)' 2>/dev/null || true)"
  if [ -n "$reported" ] && [ "$reported" != "$PUBLIC_URL" ] && curl -fsS -m 10 "$reported/api/health" >/dev/null 2>&1; then
    warn "$PUBLIC_URL does not answer; using $reported"
    PUBLIC_URL="$reported"
    "${G[@]}" run services update "$SERVICE" --region "$REGION" --update-env-vars "PHD_PUBLIC_URL=$PUBLIC_URL" >/dev/null
    return 0
  fi
  return 1
}

schedule_cleanup() {
  say "7/7  Daily clean-up"
  local cron; cron="$(read_secret "$SECRET_CRON")"
  local common=(--location "$REGION" --schedule "17 3 * * *" --time-zone "Etc/UTC" --uri "$PUBLIC_URL/api/cron/housekeeping" --http-method POST --attempt-deadline 300s)
  if exists "${G[@]}" scheduler jobs describe "$JOB" --location "$REGION"; then
    "${G[@]}" scheduler jobs update http "$JOB" "${common[@]}" --update-headers "Authorization=Bearer $cron" >/dev/null 2>&1 \
      && ok "job $JOB updated" || warn "Could not update the scheduler job (the app also tidies up once a day when someone uses it)."
  else
    create "${G[@]}" scheduler jobs create http "$JOB" "${common[@]}" --headers "Authorization=Bearer $cron" >/dev/null 2>&1 \
      && ok "job $JOB runs every day at 03:17 UTC" \
      || warn "Cloud Scheduler is not available in $REGION. Skipped — the app also tidies up once a day when someone uses it."
  fi
}

self_check() {
  say "Checking the running service"
  wait_until_up || die "$PUBLIC_URL does not answer. See the logs: gcloud run services logs read $SERVICE --region $REGION --project $PROJECT"
  local cron body code
  cron="$(read_secret "$SECRET_CRON")"
  body="$(mktemp)"
  code="$(curl -sS -m 120 -o "$body" -w '%{http_code}' -X POST -H "Authorization: Bearer $cron" "$PUBLIC_URL/api/cron/setup" || true)"
  python3 - "$body" "$code" <<'PY' || { rm -f "$body"; die "The service is running but not fully wired up (see above). Fix what is marked and run this script again."; }
import json, sys
raw = open(sys.argv[1]).read()
try:
    d = json.loads(raw)
except Exception:
    print(f"  ! the service answered {sys.argv[2]}: {raw[:300]}"); sys.exit(1)
mark = {"ok": "✓", "warn": "!", "fail": "✗"}
for c in d.get("checks", []):
    print(f"  {mark.get(c['state'], '?')} {c['label']}: {c['detail']}")
    if c["state"] != "ok" and c.get("fix"):
        print(f"      → {c['fix']}")
folders = d.get("bucket", {}).get("folders", [])
if folders:
    print("  · bucket folders: " + "  ".join(f["prefix"] for f in folders if f["present"]))
sys.exit(0 if d.get("ok") else 1)
PY
  rm -f "$body"
}

summary() {
  local code; code="$(read_secret "$SECRET_SETUP" 2>/dev/null || true)"
  say "Done"
  cat <<EOF
  Open           $PUBLIC_URL
  Setup code     ${code:-"(read it with: gcloud secrets versions access latest --secret=$SECRET_SETUP --project $PROJECT)"}
                 The first person to enter it becomes the owner. It is not needed again.

  On each computer where you use Claude Code (from a clone of this repository):
      npm install -g ./the-phd-engineer        # the phd agent — the folder next to this dashboard
      phd login --url $PUBLIC_URL
      phd setup                                # the skill, the hooks and the MCP server
      cd <a project> && phd link
  Only the tools, nothing installed (any MCP client):
      claude mcp add --transport http phd $PUBLIC_URL/api/mcp

  Update later:  git pull && ./deploy/deploy.sh --project $PROJECT --region $REGION --yes
  Logs:          gcloud run services logs read $SERVICE --region $REGION --project $PROJECT
EOF
}

# ── go ───────────────────────────────────────────────────────────────────────────────────────
resolve_settings
case "$STEP" in
  all)       confirm; enable_apis; provision_firestore; provision_bucket; provision_identity; provision_secrets; release; schedule_cleanup; self_check; bucket_upload_settings; summary ;;
  provision) enable_apis; provision_firestore; provision_bucket; provision_identity; provision_secrets ;;
  release)   release ;;
  configure) configure ;;
  finish)    configure; schedule_cleanup; self_check; bucket_upload_settings; summary ;;
  status)    self_check ;;
  # >>> WHY after the self-check in "all" and "finish": the check settles the address people use
  # (wait_until_up), and that address is the one the bucket is told about.
  uploads)   bucket_upload_settings ;;
esac
