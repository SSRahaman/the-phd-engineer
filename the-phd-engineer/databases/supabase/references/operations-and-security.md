# Operations, backups & network governance

**Shared Responsibility:** the platform guarantees infra availability; **you own
schema design, index performance, query efficiency, and security policies.** Most
"Supabase is slow" issues are missing indexes or bad RLS — see the RLS + `postgresql`
references.

## Backups & disaster recovery

- Default HA gives durability across AZs, but that does **not** protect against
  **logical** corruption (a `DELETE` with no `WHERE`). Modern projects use **physical
  WAL-archiving backups** (legacy `pg_dump` logical extracts are deprecated for DR).
- **Point-in-Time Recovery (PITR)** is mandatory for mission-critical projects: WAL
  is continuously archived so you can roll the whole DB back to a **precise second**.
  Recovery time is proportional to data volume (physical WAL replay) → proportional
  downtime.
- To investigate/verify safely, use **"Restore to a New Project"**: clones schemas,
  roles, indexes, and data (but **not** object storage or edge functions) into an
  isolated instance, so you validate the restore before rerouting production traffic.

## Network governance

- **Network Restrictions:** define CIDR allow-lists (Dashboard or Management API) so
  unauthorized requests are dropped at the gateway before reaching the pooler. If you
  run **IPv6**, add **both IPv4 and IPv6** CIDRs. Note: enabling restrictions
  **severs the direct DB connection** Edge Functions had — account for it.
- **Temporary (JIT) Access:** instead of handing out static DB passwords, request
  **ephemeral** access mapped to a specific Postgres role (`postgres`,
  `authenticator`), bound by CIDR + an expiry timestamp, after which the grant
  auto-terminates. Minimal standing attack surface.

## Forensic auditing (pgAudit) — selectively

SOC 2 / HIPAA need unalterable audit trails. The Log Explorer captures external REST/
Edge logs, but **internal SQL** needs the **pgaudit** extension (logs statements
executed directly against Postgres, bypassing the API layer).

- **Don't log everything.** `pgaudit.log = 'read, write, ddl'` across all tables
  **destroys IOPS and fills disk** with log bloat.
- **Best practice:** create a dedicated **uninheritable auditor role** (e.g.
  `auth_auditor`), grant it precise access to sensitive schemas, and set it as
  `pgaudit.role` — so auditing is scoped to critical events only.
- **Connection logging** is off by default (volume); enable `log_connections` via the
  Management API when compliance requires session-establishment telemetry.

## Going to production — the short list

- RLS enabled + pgTAP-tested on every table exposed via the API.
- Pooling sized (≤80%, or ≤40% with heavy Data-API use); serverless on Transaction
  mode (6543) with **no** global session state.
- PITR on; a restore actually tested via clone-to-new-project.
- Network Restrictions (v4+v6) + JIT access; pgAudit scoped to an auditor role.
- Async pipelines (pgmq/pg_net/pg_cron) for anything calling external APIs.

## Topic-wise official reference URLs

- Backups — https://supabase.com/docs/guides/platform/backups · PITR — https://supabase.com/docs/guides/platform/manage-your-usage/point-in-time-recovery
- Restore to a new project — https://supabase.com/docs/guides/platform/clone-project
- Network Restrictions — https://supabase.com/docs/guides/platform/network-restrictions
- Temporary (JIT) access — https://supabase.com/docs/guides/platform/temporary-access
- pgAudit — https://supabase.com/docs/guides/database/extensions/pgaudit
- Connection logging — https://supabase.com/docs/guides/platform/postgres-connection-logging
- Production checklist — https://supabase.com/docs/guides/deployment/going-into-prod
- Shared responsibility model — https://supabase.com/docs/guides/deployment/shared-responsibility-model
