# Auditing, compliance logging & change ledgers

For financial/healthcare compliance you need an immutable, forensically-rich trail
of schema changes and data access. Three complementary layers: structured server
logs, **pgAudit**, and surgical PL/pgSQL **audit triggers**.

## Structured server logging

- The default `stderr` sink is inadequate. Turn on **`logging_collector = on`** so a
  dedicated background process writes logs reliably to disk (rotate with
  `log_rotation_age`/`log_rotation_size`).
- Set **`log_destination = 'csvlog'`** or **`'jsonlog'`** so aggregation platforms
  (Loki, Splunk, ELK, CloudWatch) ingest/parse/alert without regexing free text.
- Enrich every line via **`log_line_prefix`** with forensic context — e.g.:
  ```
  log_line_prefix = '%m [%p] %q%u@%d %a %h %Q '
  #  %m millisecond ts · %p pid · %u user · %d db · %a app · %h host
  #  %q = "only in session context" · %Q = query id (needs compute_query_id=on)
  ```
- **Query ID integration:** With `compute_query_id = auto` (PG 14+), every query gets a stable, normalized identifier that flows into `pg_stat_statements`, `pg_stat_activity`, and log output (`%Q` in `log_line_prefix`). This lets you correlate a slow query in your logs directly to its aggregate stats in `pg_stat_statements` — the foundation of modern PostgreSQL observability.
- Useful signal knobs: `log_min_duration_statement` (log slow queries),
  `log_connections`/`log_disconnections`, `log_lock_waits`, `log_temp_files`,
  `log_checkpoints`, `log_autovacuum_min_duration`, and
  `log_statement = 'ddl'` (schema changes) — but see the pgAudit note below before
  reaching for `log_statement = 'all'`.

## pgAudit — real audit, not log noise

`log_statement = 'all'` is noisy **and** loses context — it can't tell you which
base **tables** a `SELECT` through a View actually touched.

**pgAudit** hooks deep into the executor:
- Via `ProcessUtility_hook` it logs **DDL** (schema-qualified, normalised) before
  execution.
- Via `ExecutorCheckPerms_hook` it logs **DML** with the **actual base tables**
  accessed, regardless of view/CTE complexity — critical for proving data-locality
  and access-control compliance.

Setup: add `pgaudit` to `shared_preload_libraries`, `CREATE EXTENSION pgaudit`, then
scope it:
```
pgaudit.log = 'ddl, write, role'     # session auditing classes
# or per-role/object auditing via the pgaudit.role + grants (object auditing)
pgaudit.log_relation = on
pgaudit.log_parameter = on           # careful: may log sensitive values
```
Choose session vs object auditing to keep volume sane; be deliberate about
`log_parameter` so you don't log PII into the audit trail itself.

## Row-level change ledgers with triggers

For "who changed this row, from what, to what", use a PL/pgSQL trigger writing to an
**append-only audit table**:
```sql
CREATE TABLE audit_log (
  id bigint GENERATED ALWAYS AS IDENTITY,
  tbl text, op text, changed_by text, changed_at timestamptz DEFAULT now(),
  old_row jsonb, new_row jsonb
);

CREATE FUNCTION audit_trg() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO audit_log(tbl, op, changed_by, old_row, new_row)
  VALUES (TG_TABLE_NAME, TG_OP, current_user,
          to_jsonb(OLD), to_jsonb(NEW));
  RETURN NULL;  -- AFTER trigger
END $$;

CREATE TRIGGER t_audit AFTER INSERT OR UPDATE OR DELETE ON accounts
  FOR EACH ROW EXECUTE FUNCTION audit_trg();
```
- Inside the trigger: **`TG_OP`** (INSERT/UPDATE/DELETE), **`OLD`/`NEW`** pseudo-rows,
  `current_user`, `now()`. Serialise with `to_jsonb()` for a schema-flexible ledger.
- **Suppress no-op updates:** attach the built-in
  `suppress_redundant_updates_trigger` as a **BEFORE UPDATE** trigger — if `OLD` and
  `NEW` are identical it returns `NULL`, skipping the heap rewrite → no dead tuple,
  no bogus audit row.
- Keep the ledger **append-only** (revoke UPDATE/DELETE from the app role); consider
  partitioning it by time (see partitioning reference) so old audit data is cheap to
  archive/drop.

## Prometheus/Grafana integration

For production monitoring, export PostgreSQL metrics to Prometheus using `postgres_exporter` (grant `pg_monitor` to the exporter role). Build Grafana dashboards combining `pg_stat_statements` query performance, `pg_stat_io` I/O patterns, and `pg_stat_wal` write amplification for complete observability.

## Topic-wise official reference URLs

- Error reporting & logging config — https://www.postgresql.org/docs/current/runtime-config-logging.html
- Log file maintenance — https://www.postgresql.org/docs/current/logfile-maintenance.html
- Trigger functions (PL/pgSQL) — https://www.postgresql.org/docs/current/plpgsql-trigger.html
- `CREATE TRIGGER` — https://www.postgresql.org/docs/current/sql-createtrigger.html
- Built-in trigger functions (`suppress_redundant_updates_trigger`) — https://www.postgresql.org/docs/current/functions-trigger.html
- pgAudit — https://github.com/pgaudit/pgaudit (README = the authoritative config reference)
