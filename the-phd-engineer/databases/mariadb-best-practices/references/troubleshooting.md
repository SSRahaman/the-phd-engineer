# Connection & permission troubleshooting

MariaDB connection failures are systematic — the error code tells you exactly
which layer failed. Diagnose by code, don't guess.

## Can't connect at all

### Error 2002 — "Can't connect ... through socket '/tmp/mysql.sock'"
The client tried a **unix socket** that isn't there. Either:
- the server isn't running → start it (`brew services start mariadb`,
  `sudo systemctl start mariadb`), or
- the client is using the wrong socket path. Find the real one:
  `mariadb -e "SHOW VARIABLES LIKE 'socket'"` (common: `/tmp/mysql.sock` on
  Homebrew, `/run/mysqld/mysqld.sock` on Debian/Ubuntu). Point the app's
  `unix_socket` there.

### Error 2003 — "Can't connect to MariaDB server on 'host' (111)"
A **TCP** connection was refused. Causes, in order of likelihood:
- server not listening on TCP because `bind-address = 127.0.0.1` (it's local-only)
  — expected for same-host setups; connect via socket or `127.0.0.1` instead of a
  hostname, or set `bind-address` to the private IP for a real remote server;
- a firewall/security group is blocking port 3306;
- the server is down or on a different port.
Test reachability: `nc -vz <host> 3306`.

### Error 2006 / "server has gone away"
The connection was idle past `wait_timeout` (or a packet exceeded
`max_allowed_packet`). Use pooling with validation and reconnect; raise
`max_allowed_packet` if you legitimately send large blobs.

## Authentication & authorization

### Error 1045 — "Access denied for user 'x'@'host' (using password: YES/NO)"
Credentials rejected. Check:
- **Right user@host?** Grants are per host pattern. `'app'@'localhost'` (socket /
  loopback) is a different account from `'app'@'%'` (TCP). `SELECT user, host
  FROM mysql.user;`
- **unix_socket user mismatch:** if the account uses `IDENTIFIED VIA
  unix_socket`, the DB username must equal the OS username, and you must connect
  over the socket. Connecting as `root` over the socket fails if root requires a
  password — connect as your OS user instead, or `sudo mariadb`.
- **Wrong password** for a password account.

### Error 1044 — "Access denied for user to database 'x'"
Authentication succeeded but the user lacks rights on that schema. Grant them:
`GRANT ALL PRIVILEGES ON appdb.* TO 'appsvc'@'localhost'; FLUSH PRIVILEGES;`
(Fix the host pattern to match how the app actually connects.)

### Error 1049 — "Unknown database 'x'"
The database doesn't exist yet. Create it (`CREATE DATABASE appdb CHARACTER SET
utf8mb4 ...`) — a first-run installer should do this automatically.

### Error 1698 — "Access denied for user 'root'@'localhost'"
Classic `unix_socket` surprise: `root` authenticates by OS identity, so
`mysql -uroot` as a normal user fails. Use `sudo mariadb`, or create/log in as a
normal DB user. This is expected behavior on modern MariaDB, not a bug.

### Error 1959 — "Invalid role specification"
`SET ROLE` (or a default role) references a role the user isn't granted or that
doesn't exist. Grant it (`GRANT rolename TO 'user'@'host';`) or fix the role
name.

## Fast triage sequence

1. Is the server up? `mariadb -e "SELECT 1"` locally (or `sudo mariadb`).
2. Socket or TCP? Socket errors are 2002; TCP errors are 2003.
3. Right socket path / reachable host:port? (`SHOW VARIABLES LIKE 'socket'`,
   `nc -vz host 3306`).
4. Auth vs authz? 1045 = credentials/host; 1044/1049 = grants/missing DB.
5. Confirm the exact `user@host` the app presents and grant accordingly.
