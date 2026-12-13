---
name: mariadb-best-practices
description: >-
  Production best practices for using MariaDB (or MySQL) as an application
  database — secure setup, connection configuration, backups, schema design, and
  troubleshooting. Use this whenever you are wiring an app to MariaDB/MySQL,
  writing DB connection or config code, choosing a driver, creating a database
  or user, setting up backups/restore, deploying a DB (same host or a separate
  server), or debugging connection errors (2002/2003/1044/1045/1959, "access
  denied", "can't connect", socket vs TCP). Trigger even when the user just says
  "set up the database", "connect to MariaDB", "add a DB", "back up my data", or
  hits a DB connection/permission error — don't wait for them to ask for "best
  practices" explicitly.
---

# MariaDB best practices for applications

Use this when an application needs a relational database and you're standing up
or wiring MariaDB/MySQL. The goal is a setup that is **secure by default**,
**easy for a non-expert to run**, and **easy to distribute** — while leaving the
door open to a separate/remote DB server later.

MariaDB is a drop-in-compatible fork of MySQL, so this all applies to MySQL too
(the `mysql`/`mariadb` CLIs and `mysqldump`/`mariadb-dump` are aliases).

## The 8 rules that matter most

1. **Never make the app log in as `root`.** Create a dedicated user that owns
   exactly one database, with privileges only on that database. A leaked app
   credential should never be able to touch other schemas or grant privileges.
2. **Prefer the unix socket + `unix_socket` auth for local, same-host setups.**
   MariaDB 10.4+ authenticates local admins by their OS identity — no password
   to store or leak. Use this whenever the app and DB share a host.
3. **Only open a TCP port when the DB is on a separate server.** Localhost-only
   deployments keep `bind-address = 127.0.0.1`. Opening `0.0.0.0` without a
   firewall is the #1 way DBs get compromised.
4. **When remote, require TLS and a strong password**, and restrict the user's
   host (`'appuser'@'10.0.0.%'`), not `@'%'`.
5. **Use `utf8mb4` everywhere** (charset + collation). `utf8` in MySQL/MariaDB is
   a 3-byte legacy encoding that can't store emoji or many characters.
6. **Use InnoDB** (the default) for anything transactional — ACID, row locking,
   crash recovery. Don't use MyISAM for app data.
7. **Store connection settings in config/env, never hard-coded.** Support both a
   local socket and a remote host so the same code works in both topologies.
8. **Automate logical backups** with `mariadb-dump --single-transaction` and
   test a restore. A backup you've never restored is a hope, not a backup.

## Workflow: standing up a database for an app

1. **Decide the topology** — DB on the same host as the app (simplest, use the
   socket) or a separate DB server (needs TCP + TLS + firewall). Design the
   connection code to support both from day one (see
   [references/connection-config.md](references/connection-config.md)).
2. **Create the database and a least-privilege user.** Use the ready-made SQL in
   [references/setup-and-security.md](references/setup-and-security.md). Pick
   socket auth (local) or password+host (remote).
3. **Wire the app** with a driver that fits the language (PyMySQL for
   pure-Python, mysqlclient/MariaDB Connector for speed). Read settings from
   config/env. See [references/connection-config.md](references/connection-config.md).
4. **Set the schema conventions** — `utf8mb4`, InnoDB, sensible indexes, and
   consider system-versioned tables for audit trails. See
   [references/schema-conventions.md](references/schema-conventions.md).
5. **Set up backup + restore** and schedule it. See
   [references/backup-restore.md](references/backup-restore.md).
6. **When something won't connect**, don't guess — the errors are systematic.
   See [references/troubleshooting.md](references/troubleshooting.md).

## Reference files

Read the one that matches the task; don't load them all up front.

- **[references/setup-and-security.md](references/setup-and-security.md)** —
  create DB + least-privilege user (socket or password), `unix_socket` auth,
  `bind-address`, TLS, hardening checklist, lost-root-password recovery.
- **[references/connection-config.md](references/connection-config.md)** —
  local-vs-remote connection strings, driver choice per language, config/env
  patterns, connection pooling, safe defaults.
- **[references/troubleshooting.md](references/troubleshooting.md)** — the common
  error codes (2002, 2003, 1044, 1045, 1049, 1698, 1959) and their fixes.
- **[references/backup-restore.md](references/backup-restore.md)** — logical dumps
  with `mariadb-dump`, restore, scheduling, and what NOT to do.
- **[references/schema-conventions.md](references/schema-conventions.md)** —
  charset/engine, indexing, CTEs, JSON, system-versioned tables, migrations.

## Scope note

This skill targets the common case: one app, one database, on one host or a
small remote server. MariaDB also ships enterprise features — Galera synchronous
clustering, MaxScale proxy/routing, ColumnStore (OLAP), Spider (sharding), and
native `VECTOR` search for RAG. Those solve high-availability, analytics, and
scale problems; reach for them only when the app genuinely needs HA, heavy
analytics, or vector similarity search, and consult the official Knowledge Base
(https://mariadb.com/kb/en/) rather than improvising.
