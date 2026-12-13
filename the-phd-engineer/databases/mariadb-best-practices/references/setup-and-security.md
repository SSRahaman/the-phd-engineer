# Setup & security: database, users, hardening

## Create a database + least-privilege user

The app must **not** connect as `root`. Create one database and one user scoped
to it. Pick the auth style based on topology.

### Local (same host as the app) — socket auth, no password

MariaDB 10.4+ ships the `unix_socket` plugin: a local user authenticates by
their OS identity, so there's no password to store. Ideal for a same-host app.

```sql
-- Run as an admin: `sudo mariadb`  (unix_socket maps OS root -> DB root)
CREATE DATABASE IF NOT EXISTS appdb
  CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- Let the OS user that runs the app log in with no password, via the socket:
CREATE USER IF NOT EXISTS 'appsvc'@'localhost' IDENTIFIED VIA unix_socket;
GRANT ALL PRIVILEGES ON appdb.* TO 'appsvc'@'localhost';
FLUSH PRIVILEGES;
```

Here `appsvc` must equal the OS username that runs the app. The app connects
over the socket with **no password**. On Homebrew macOS the socket is
`/tmp/mysql.sock`; on Debian/Ubuntu it's `/run/mysqld/mysqld.sock`.

### Remote (DB on a separate server) — password + restricted host + TLS

```sql
CREATE DATABASE IF NOT EXISTS appdb
  CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- Restrict to the app subnet, not @'%'. Require TLS.
CREATE USER IF NOT EXISTS 'appsvc'@'10.0.0.%'
  IDENTIFIED BY 'a-long-random-password' REQUIRE SSL;
GRANT ALL PRIVILEGES ON appdb.* TO 'appsvc'@'10.0.0.%';
FLUSH PRIVILEGES;
```

`GRANT ALL ON appdb.*` gives full control of *that one database* but nothing
global — the user cannot create other databases, read `mysql.*`, or grant
privileges. That's the right blast radius for an app account. If you want to be
even tighter, grant only what the app uses:
`GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, INDEX, ALTER ON appdb.* TO ...`.

## bind-address: don't expose the DB by accident

- **Same-host app:** keep `bind-address = 127.0.0.1` (or use the socket only).
  Nothing off the machine can reach the DB. This is the safe default.
- **Separate DB server:** set `bind-address` to the private interface IP (e.g.
  `10.0.0.5`), **never** `0.0.0.0` on a public interface without a firewall.
  Restrict the port (3306) with the OS/cloud firewall to the app host(s) only.

Config lives in `/etc/mysql/mariadb.conf.d/50-server.cnf` (Debian/Ubuntu),
`/etc/my.cnf.d/` (RHEL), or `$(brew --prefix)/etc/my.cnf` (macOS). Restart the
service after changes.

## TLS for remote connections

Generate or provision certs, then in the server config:

```ini
[mariadbd]
ssl_cert = /etc/mysql/certs/server-cert.pem
ssl_key  = /etc/mysql/certs/server-key.pem
ssl_ca   = /etc/mysql/certs/ca-cert.pem
require_secure_transport = ON   # refuse non-TLS connections
```

Clients then connect with the CA (and optionally client certs). Never send DB
credentials across a network in the clear.

## Password hygiene

MariaDB can enforce strong passwords with the `simple_password_check` or
`cracklib_password_check` plugins. Enable on servers that create users
interactively. One gotcha: if you provision a **PAM** user (password validated
by the OS), the internal check may reject the statement — temporarily
`UNINSTALL PLUGIN simple_password_check`, create the user, then reinstall it.

## Hardening checklist

- [ ] App connects as a dedicated user, not `root`.
- [ ] User privileges limited to the app's own database.
- [ ] `unix_socket` auth for local; password + `REQUIRE SSL` for remote.
- [ ] `bind-address` is loopback or a private IP — never public `0.0.0.0` unfirewalled.
- [ ] Port 3306 firewalled to known app hosts when remote.
- [ ] Run `mariadb-secure-installation` once on a fresh server (removes anonymous
      users, the test DB, and remote root login).
- [ ] Backups scheduled and a restore tested (see backup-restore.md).
- [ ] Server kept on a supported LTS release (e.g. 10.11, 11.4, 11.8).

## Recovering a lost root password

Stop the server, restart with `--skip-grant-tables --skip-networking`, then:

```sql
FLUSH PRIVILEGES;
ALTER USER 'root'@'localhost' IDENTIFIED BY 'new-strong-password';
```

Restart normally afterwards. Only do this on a host you control; skip-grant mode
disables all auth, so keep networking off while it's active.
