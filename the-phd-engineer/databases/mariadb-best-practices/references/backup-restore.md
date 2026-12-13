# Backup & restore

For app-sized databases, use **logical backups** (`mariadb-dump`) — a portable
`.sql` file you can inspect, diff, move between machines, and restore with the
standard client. It's the right default up to tens of GB. (Physical/hot backups
via `mariabackup` matter for very large or HA setups; not needed for a typical
app DB.)

`mariadb-dump` and `mysqldump` are the same tool under two names.

## Create a backup

```bash
mariadb-dump \
  --single-transaction \   # consistent snapshot without locking (InnoDB)
  --routines --events \     # include stored procedures/functions and events
  --add-drop-table \        # restore is idempotent (drops+recreates tables)
  --databases appdb \       # include CREATE DATABASE + USE
  -u appsvc \               # or an admin; add --socket / -h -P as needed
  > "appdb-$(date +%Y%m%d-%H%M%S).sql"
```

- `--single-transaction` gives a consistent point-in-time snapshot for InnoDB
  without blocking writers. Don't use `--lock-all-tables` on a live app.
- `--databases appdb` writes `CREATE DATABASE IF NOT EXISTS` + `USE`, so the dump
  is self-contained.
- Compress for storage/transfer: pipe through `gzip` (`… | gzip > file.sql.gz`).
- **Credentials:** avoid `-p<password>` on the command line (it's visible in the
  process list). Use socket auth locally, or a `~/.my.cnf` with `chmod 600`:
  ```ini
  [client]
  user = appsvc
  password = ...
  ```

## Restore

```bash
mariadb -u appsvc < appdb-20260101-030000.sql
# gzipped:
gunzip -c appdb-20260101-030000.sql.gz | mariadb -u appsvc
```

Because the dump was made with `--add-drop-table --databases`, restoring
recreates the database and tables cleanly, replacing current contents. Restore
into a scratch database first if you want to diff before committing.

## Schedule it

A cron entry (or `systemd` timer / `launchd` job) that dumps nightly and prunes
old files:

```cron
15 3 * * *  /usr/local/bin/mariadb-dump --single-transaction --routines --events \
  --add-drop-table --databases appdb > /var/backups/appdb-$(date +\%F).sql \
  && find /var/backups -name 'appdb-*.sql' -mtime +14 -delete
```

## The rules

- **Test a restore.** Restore into a scratch DB on a schedule. An untested backup
  is not a backup.
- **Keep copies off the machine.** A backup next to the data is lost with the
  data. Sync to another host / object storage.
- **Retain more than one.** Keep a rolling window (e.g. 14 daily), so corruption
  that goes unnoticed for a few days is still recoverable.
- **Guard filenames on restore/download endpoints** if you expose backups in an
  app: accept a basename ending in `.sql` only — never a path — to avoid path
  traversal.
