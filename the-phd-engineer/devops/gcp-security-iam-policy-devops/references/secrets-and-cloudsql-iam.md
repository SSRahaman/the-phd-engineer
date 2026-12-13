# Secret Manager and Cloud SQL IAM database authentication

Deep dive on: Secret Manager access control and rotation, Cloud SQL IAM database
authentication for Postgres and MySQL (they differ more than the docs' shared
framing suggests), and syncing database roles to Google Workspace groups via
`cloud-sql-iam-db-authn-groups` (GroupSync).

## Contents
- [Secret Manager basics](#secret-manager-basics)
- [Secret Manager IAM roles](#secret-manager-iam-roles)
- [Secret rotation is a reminder, not automation](#secret-rotation-is-a-reminder-not-automation)
- [Cloud SQL IAM database authentication — how it works](#cloud-sql-iam-database-authentication--how-it-works)
- [Enabling it: Postgres](#enabling-it-postgres)
- [Enabling it: MySQL](#enabling-it-mysql)
- [Connecting with a token](#connecting-with-a-token)
- [GroupSync — Workspace-group-synced DB roles](#groupsync--workspace-group-synced-db-roles)
- [Pitfalls](#pitfalls)

## Secret Manager basics

A **secret** is a named container (labels, replication policy, optional CMEK); each
**secret version** holds the actual payload and moves through
`ENABLED`/`DISABLED`/`DESTROYED` states independently — disabling a version is
reversible, destroying one is not.

```bash
gcloud secrets create db-password --replication-policy="automatic"
echo -n "s3cr3t" | gcloud secrets versions add db-password --data-file=-
gcloud secrets versions access latest --secret=db-password
```

Replication is either **automatic** (Google picks regions for availability/latency,
billed as a single location) or **user-managed** (you pick specific regions, billed
per location — required if you have a data-residency constraint). CMEK is supported
for secrets that need a customer-managed key wrapping the payload instead of Google's
default encryption, using the same CryptoKey primitives as
`references/kms-hsm-integrations.md`.

## Secret Manager IAM roles

| Role | Grants |
|---|---|
| `roles/secretmanager.admin` | Full control: create/delete secrets, manage IAM, access payloads |
| `roles/secretmanager.secretAccessor` | Read the **payload** of a secret version — the role an app workload actually needs |
| `roles/secretmanager.viewer` | List secrets and read **metadata only** — cannot read the payload |
| `roles/secretmanager.secretVersionManager` | Create/manage versions of an existing secret |
| `roles/secretmanager.secretVersionAdder` | Add a new version to an existing secret, nothing else |

The `viewer`/`secretAccessor` split is the one people get wrong most: `viewer` lets
you see that a secret named `db-password` exists and its labels, not what's inside
it. Grant `secretAccessor`, scoped to the individual secret resource (not
project-wide), to the specific workload identity that needs the payload.

## Secret rotation is a reminder, not automation

```bash
gcloud secrets create db-password \
  --replication-policy="automatic" \
  --topics="projects/my-project/topics/secret-rotation-events" \
  --rotation-period="2592000s" \
  --next-rotation-time="2026-08-18T00:00:00Z"
```

At `next-rotation-time`, Secret Manager publishes a `SECRET_ROTATE` message to the
configured Pub/Sub topic(s) — **that's the entire mechanism**. Nothing about the
underlying credential actually changes unless something is subscribed to that topic
and takes action (a Cloud Function that calls out to rotate a DB password and add a
new secret version, for example). Constraints: `next_rotation_time` must be set
whenever `rotation_period` is, can't be less than five minutes in the future at
creation, and `rotation_period` itself can't be shorter than one hour. Treat rotation
config as "remind me," not "rotate for me" — for the DB credentials this file is
mostly about, IAM database authentication (below) sidesteps the whole problem by not
having a long-lived credential to rotate in the first place.

## Cloud SQL IAM database authentication — how it works

Instead of a static database password, the "password" Cloud SQL accepts is a Google
IAM **OAuth2 access token** (roughly 60-minute lifetime), and the database username is
the IAM identity's email. Two independent gates now exist: IAM controls *who can
attempt to log in at all* (`roles/cloudsql.instanceUser`), and normal database
`GRANT`s inside the instance control *what an authenticated session can do* — granting
the IAM role does not by itself hand out any table privileges.

## Enabling it: Postgres

Database flag uses a **dot**: `cloudsql.iam_authentication`.

```bash
gcloud sql instances patch my-instance --database-flags=cloudsql.iam_authentication=on

# Human/IAM user — username is the email as-is
gcloud sql users create alice@example.com --instance=my-instance --type=cloud_iam_user

# Service account — Postgres truncates the .gserviceaccount.com suffix due to its
# identifier length limit; you must pre-truncate it yourself in the create call
gcloud sql users create sa-name@my-project.iam --instance=my-instance \
  --type=cloud_iam_service_account

gcloud projects add-iam-policy-binding my-project \
  --member="serviceAccount:sa-name@my-project.iam.gserviceaccount.com" \
  --role="roles/cloudsql.instanceUser"
```

## Enabling it: MySQL

Database flag uses an **underscore**: `cloudsql_iam_authentication` — easy to
transpose with the Postgres flag if you're scripting both engines from one template.

```bash
gcloud sql instances patch my-instance --database-flags=cloudsql_iam_authentication=on

gcloud sql users create example-user@example.com --instance=my-instance \
  --type=cloud_iam_user   # also supports --type=cloud_iam_group for an IAM group

gcloud projects add-iam-policy-binding my-project \
  --member="user:example-user@example.com" \
  --role="roles/cloudsql.instanceUser"
```

MySQL truncates the username differently from Postgres — it drops everything from
the `@` onward, so `example-user@example.com` becomes the MySQL user `example-user`
(not the full email). This means two IAM principals that share a local-part but
differ in domain (`user@example.com` and `user@contractor.com`) **cannot both be
IAM-authenticated users on the same MySQL instance** — plan naming accordingly.

**MySQL cannot go IAM-only.** Enabling `cloudsql_iam_authentication` does not disable
native username/password logins for existing accounts — the two coexist, and there is
no instance-level switch to force IAM-only auth on MySQL. If your compliance posture
requires no static DB passwords, you must separately audit and remove/disable every
native MySQL user yourself; the flag alone doesn't get you there. Also relevant if
the instance mixes auth styles: Cloud SQL for MySQL 8.4 made `caching_sha2_password`
the default plugin for *native* users and deprecated `mysql_native_password` for new
accounts (MySQL 8.0 still defaults new native users to `mysql_native_password`) — a
version-dependent detail worth checking against the instance's actual MySQL version
before assuming which plugin a legacy native user is on.

## Connecting with a token

Hand-rolling the token exchange means generating a short-lived OAuth2 access token
and passing it as the password on every connection (it expires in about an hour, so
this is not "set it once"):

```bash
gcloud sql generate-login-token   # prints a token to use as the DB password
```

In practice, use the **Cloud SQL Auth Proxy** (`--auto-iam-authn`) or a language
connector (`cloud-sql-python-connector`, the Java/Go/Node equivalents,
`enable_iam_auth=True`/equivalent) — both handle token generation and refresh
transparently, which matters because anything hand-rolling the exchange for a
long-running process needs its own refresh loop or connections start failing an hour
in with no obvious "password expired" signal.

## GroupSync — Workspace-group-synced DB roles

`GoogleCloudPlatform/cloud-sql-iam-db-authn-groups` (GroupSync) grants/revokes Cloud
SQL DB roles by **Google Workspace group** membership instead of managing individual
IAM database users one at a time — add someone to the `db-readonly@example.com`
Workspace group and they get the corresponding DB role on the next sync; remove them
and it's revoked on the next sync. It's a **reference/example application** (not a
Google-managed GA product with an SLA) — you fork, deploy, host, and patch it
yourself.

**Architecture:** Cloud Scheduler (cron-configurable interval — every 10 minutes,
hourly, daily) triggers an OIDC-authenticated HTTP call to a Cloud Run service, which
uses the Cloud SQL Python Connector to reach the target instance(s) and the Admin SDK
Directory API to list current group membership, then reconciles: creates missing IAM
DB users, `GRANT`s roles to members, `REVOKE`s roles from anyone no longer in the
group.

**IAM prep, two separate systems:**

- **GCP IAM** on the runtime service account — Cloud Run Invoker (so Scheduler can
  call it), plus a custom role with at least: `cloudsql.instances.connect`,
  `cloudsql.instances.get`, `cloudsql.instances.login`, `cloudsql.users.create`,
  `cloudsql.users.list`, `iam.serviceAccounts.signBlob` (needed to mint the
  connection token itself).
- **Google Workspace admin role** (not a GCP IAM role — granted in the Workspace
  Admin console by a Workspace super admin) — the service account needs the
  **Groups Admin** role so it can call the Directory API's `members.list`. This is a
  cross-team dependency: whoever owns Cloud IAM likely doesn't own Workspace admin,
  so budget lead time to get this grant from the Workspace/IT team before a rollout
  date.

**Per-instance DB prep** the target Cloud SQL instance needs before GroupSync can
manage it: MySQL requires `SELECT` on `mysql.role_edges` plus `CREATE ROLE` and
`ROLE_ADMIN` granted to the service account's DB user; Postgres requires `ALTER ROLE
... WITH CREATEROLE`.

**Deployment:**

```bash
gcloud services enable run.googleapis.com cloudscheduler.googleapis.com \
  cloudbuild.googleapis.com sqladmin.googleapis.com admin.googleapis.com \
  iamcredentials.googleapis.com

gcloud iam service-accounts create iam-db-authn-groups

gcloud builds submit --tag gcr.io/my-project/iam-db-authn-groups

gcloud run deploy iam-db-authn-groups \
  --image gcr.io/my-project/iam-db-authn-groups \
  --no-allow-unauthenticated \
  --service-account iam-db-authn-groups@my-project.iam.gserviceaccount.com

gcloud scheduler jobs create http sync-db-groups \
  --schedule="*/10 * * * *" \
  --uri="SERVICE_URL/run" \
  --oidc-service-account-email="iam-db-authn-groups@my-project.iam.gserviceaccount.com" \
  --http-method="PUT" \
  --message-body-from-file="config.json"
```

`config.json` (the request body Scheduler sends on every trigger):

```json
{
  "iam_groups": ["db-readonly@example.com", "db-admin@example.com"],
  "sql_instances": ["my-project:us-central1:my-instance"],
  "group_roles": {
    "db-readonly@example.com": "readonly",
    "db-admin@example.com": "admin"
  },
  "private_ip": false,
  "log_level": "INFO"
}
```

`group_roles` is optional — omit it and GroupSync defaults the DB role name to the
group's email local-part.

## Pitfalls

- **Assuming IAM DB auth means no more passwords, full stop.** True in spirit for
  Postgres if you separately lock down native accounts; **not achievable at all on
  MySQL**, which always keeps native password auth available alongside IAM auth.
- **Transposing the Postgres/MySQL database flag names.**
  `cloudsql.iam_authentication` (Postgres, dot) vs `cloudsql_iam_authentication`
  (MySQL, underscore) — a single copy-paste from one engine's runbook into the
  other's silently does nothing (unrecognized flag) rather than erroring loudly in
  an obvious way.
- **Forgetting the two different username-truncation rules.** Postgres truncates the
  `.gserviceaccount.com` suffix on service accounts; MySQL truncates everything after
  `@` for *all* principals. A script written against one engine will create a
  differently-named — and therefore non-matching — user on the other.
- **Treating the IAM role grant as sufficient access.** `roles/cloudsql.instanceUser`
  only gates the login attempt; forgetting the in-database `GRANT` means an
  IAM-authenticated session that connects successfully and then can't query anything.
- **Not budgeting time for the Workspace-side Groups Admin grant** when standing up
  GroupSync — it's a different admin console and often a different team than whoever
  manages GCP IAM.
- **Long-running jobs holding a single access token past its ~60-minute lifetime.**
  Use the Auth Proxy or a connector library rather than a one-shot
  `gcloud sql generate-login-token` in anything that outlives an hour.
- **Confusing Secret Manager's rotation *notification* for actual credential
  rotation.** It fires a Pub/Sub message; you still need something subscribed that
  does the rotating.
