#!/usr/bin/env bash
#
# Deploy the PhD Engineer dashboard to Google Cloud — one command, safe to run again.
#
#     ./deploy/deploy.sh                         # asks for the project and region, then does everything
#     ./deploy/deploy.sh --project my-proj --region asia-south1 --yes
#
# What it creates (only what is missing — nothing is ever deleted or overwritten):
#   1. the Google Cloud APIs the app uses
#   2. a Firestore database, its composite indexes and its TTL policies   (deploy/firestore.indexes.json)
#   3. a Cloud Storage bucket, private, for every uploaded file
#   4. a service account that can reach exactly those two things
#   5. three secrets in Secret Manager: the encryption secret, the one-time setup code, the scheduler's secret
#   6. the Cloud Run service, built from this folder
#   7. a Cloud Scheduler job for the daily clean-up
# Then it asks the running service to create its folders in the bucket and to prove it can
# reach its database and its bucket, and prints the address and the setup code.
#
# Steps can be run on their own (the Cloud Run button uses this — see app.json):
#     ./deploy/deploy.sh provision     # 1–5
#     ./deploy/deploy.sh release       # 6
#     ./deploy/deploy.sh configure     # point an already-deployed service at what `provision` made
#     ./deploy/deploy.sh finish        # 7 + the self-check
#     ./deploy/deploy.sh status        # the self-check only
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
GOOGLE_CLIENT_ID="${GOOGLE_OAUTH_CLIENT_ID:-}"
GITHUB_CLIENT_ID="${GITHUB_OAUTH_CLIENT_ID:-}"
MEMORY="${PHD_MEMORY:-1Gi}"
MAX_INSTANCES="${PHD_MAX_INSTANCES:-3}"
MIN_INSTANCES="${PHD_MIN_INSTANCES:-0}"
ASSUME_YES="${PHD_YES:-}"
STEP="all"

usage() { sed -n '2,29p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; cat <<'EOF'

Options:
  --project ID             Google Cloud project (default: the gcloud configuration's)
  --region REGION          Cloud Run region, e.g. asia-south1, us-central1, europe-west1
  --service NAME           Cloud Run service name (default: phd-engineer)
  --bucket NAME            bucket name (default: <project>-phd-files)
  --database ID            Firestore database id (default: (default))
  --firestore-location L   where the database lives, if not the region (e.g. nam5, eur3)
  --url https://…          the address people will use, if you map a custom domain
  --allowed-emails a@x,b@y who may sign in with Google / GitHub without an invitation
  --min-instances N        keep N instances warm (default 0: scale to zero, a few seconds to wake)
  --max-instances N        (default 3)
  --memory SIZE            (default 1Gi)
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
    --allowed-emails) ALLOWED_EMAILS="$2"; shift 2 ;;
    --min-instances) MIN_INSTANCES="$2"; shift 2 ;;
    --max-instances) MAX_INSTANCES="$2"; shift 2 ;;
    --memory) MEMORY="$2"; shift 2 ;;
    --yes|-y) ASSUME_YES=1; shift ;;
    -h|--help) usage; exit 0 ;;
    provision|release|configure|finish|status|all) STEP="$1"; shift ;;
    *) echo "Unknown option: $1" >&2; echo "Try: $0 --help" >&2; exit 2 ;;
  esac
done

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
retry() {
  local n=0
  until "$@"; do
    n=$((n + 1))
    [ "$n" -ge 6 ] && return 1
    sleep $((n * 3))
  done
}

exists() { "$@" >/dev/null 2>&1; }
db_type() { "${G[@]}" firestore databases describe --database="$1" --format='value(type)' 2>/dev/null || true; }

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
  if [ "$DATABASE" = "(default)" ] && [ "$(db_type "(default)")" = "DATASTORE_MODE" ]; then
    DATABASE="$SERVICE"
    DATABASE_NOTE="the (default) database is in Datastore mode, so a separate one is used"
  fi
}

confirm() {
  say "PhD Engineer → Google Cloud"
  cat <<EOF
  Project      $PROJECT
  Region       $REGION
  Service      $SERVICE  →  $PUBLIC_URL
  Database     Firestore "$DATABASE" in $FIRESTORE_LOCATION   (collections start with "${PREFIX}_")
  Files        gs://$BUCKET
  Scale        $MIN_INSTANCES to $MAX_INSTANCES instances, $MEMORY each

  Costs: with no traffic this is within Google Cloud's free tier (Cloud Run scales to zero;
  Firestore and Cloud Storage bill for what is stored and read). The project needs billing enabled.
EOF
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
    || die "Could not enable the APIs. Is billing enabled on '$PROJECT'? https://console.cloud.google.com/billing/linkedaccount?project=$PROJECT"
  ok "enabled"
}

# ── 2. Firestore: database, indexes, TTL ─────────────────────────────────────────────────────
provision_firestore() {
  say "2/7  Firestore"
  local kind; kind="$(db_type "$DATABASE")"
  [ -z "${DATABASE_NOTE:-}" ] || note "$DATABASE_NOTE"
  if [ -z "$kind" ]; then
    create "${G[@]}" firestore databases create --database="$DATABASE" --location="$FIRESTORE_LOCATION" --type=firestore-native \
      || die "Could not create the database in '$FIRESTORE_LOCATION'. Not every Cloud Run region is a Firestore location — pass --firestore-location (for example nam5, eur3, asia-south1)."
    ok "database \"$DATABASE\" created in $FIRESTORE_LOCATION"
  elif [ "$kind" = "FIRESTORE_NATIVE" ]; then
    ok "database \"$DATABASE\" exists"
  else
    die "Database \"$DATABASE\" is in Datastore mode. Pass --database <another-id> to create a separate one."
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
provision_bucket() {
  say "3/7  Cloud Storage"
  if exists "${G[@]}" storage buckets describe "gs://$BUCKET"; then
    ok "bucket gs://$BUCKET exists"
  else
    create "${G[@]}" storage buckets create "gs://$BUCKET" --location="$REGION" --uniform-bucket-level-access --public-access-prevention \
      || die "Could not create gs://$BUCKET. Bucket names are global — pass --bucket <another-name> if this one is taken."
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
  # Exactly what the app does: read and write Firestore documents, read and write objects in ITS bucket.
  retry "${G[@]}" projects add-iam-policy-binding "$PROJECT" --member="serviceAccount:$SA" --role=roles/datastore.user --condition=None >/dev/null \
    || die "Could not grant Firestore access to $SA."
  retry "${G[@]}" storage buckets add-iam-policy-binding "gs://$BUCKET" --member="serviceAccount:$SA" --role=roles/storage.objectAdmin >/dev/null \
    || die "Could not grant bucket access to $SA."
  ok "can use Firestore and gs://$BUCKET — nothing else"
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
service_settings() {
  local env="PHD_MODE=hosted@@PHD_GCP_PROJECT=$PROJECT@@PHD_GCS_BUCKET=$BUCKET@@PHD_FIRESTORE_PREFIX=$PREFIX@@PHD_PUBLIC_URL=$PUBLIC_URL"
  [ "$DATABASE" = "(default)" ] || env="$env@@PHD_FIRESTORE_DATABASE=$DATABASE"
  [ -z "$ALLOWED_EMAILS" ] || env="$env@@PHD_ALLOWED_EMAILS=$ALLOWED_EMAILS"
  local secrets="PHD_SECRET=$SECRET_MAIN:latest,PHD_SETUP_CODE=$SECRET_SETUP:latest,PHD_CRON_SECRET=$SECRET_CRON:latest"
  if [ -n "$GOOGLE_CLIENT_ID" ] && exists "${G[@]}" secrets describe "$SECRET_GOOGLE"; then
    env="$env@@GOOGLE_OAUTH_CLIENT_ID=$GOOGLE_CLIENT_ID"; secrets="$secrets,GOOGLE_OAUTH_CLIENT_SECRET=$SECRET_GOOGLE:latest"
  fi
  if [ -n "$GITHUB_CLIENT_ID" ] && exists "${G[@]}" secrets describe "$SECRET_GITHUB"; then
    env="$env@@GITHUB_OAUTH_CLIENT_ID=$GITHUB_CLIENT_ID"; secrets="$secrets,GITHUB_OAUTH_CLIENT_SECRET=$SECRET_GITHUB:latest"
  fi
  SETTINGS=(
    --region "$REGION" --service-account "$SA"
    --update-env-vars "^@@^$env" --update-secrets "$secrets"
    --memory "$MEMORY" --cpu 1 --concurrency 80 --min-instances "$MIN_INSTANCES" --max-instances "$MAX_INSTANCES"
    # One hour: the live feed is a long-lived stream; the browser reconnects when it ends.
    --timeout 3600 --cpu-boost --port 8080
  )
}

release() {
  say "6/7  Build and deploy (the first build takes a few minutes)"
  service_settings
  # --allow-unauthenticated: the APP signs people in. Cloud Run's own gate would lock out the
  # CLI, the MCP endpoint and the scheduler, none of which hold a Google identity token.
  "${G[@]}" run deploy "$SERVICE" --source "$APP_DIR" "${SETTINGS[@]}" --allow-unauthenticated \
    || die "The deploy failed. The build log link is above."
  ok "deployed"
}

configure() {
  say "Service settings"
  service_settings
  "${G[@]}" run services update "$SERVICE" "${SETTINGS[@]}" >/dev/null || die "Could not update the service."
  ok "service points at the database, the bucket and the secrets"
}

# ── 7. the daily clean-up + the self-check ───────────────────────────────────────────────────
read_secret() { "${G[@]}" secrets versions access latest --secret="$1"; }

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
  all)       confirm; enable_apis; provision_firestore; provision_bucket; provision_identity; provision_secrets; release; schedule_cleanup; self_check; summary ;;
  provision) enable_apis; provision_firestore; provision_bucket; provision_identity; provision_secrets ;;
  release)   release ;;
  configure) configure ;;
  finish)    configure; schedule_cleanup; self_check; summary ;;
  status)    self_check ;;
esac
