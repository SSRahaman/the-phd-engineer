# Connection configuration: local vs remote, drivers, config

The single most important design choice: **write connection code that supports
both a local socket and a remote host/port from the start.** Then the same build
runs whether the DB is on the same box or a separate server — the user only
changes config, never code.

## Config, not hard-coding

Read connection settings from a config file and/or environment variables, with
safe local defaults. A good shape:

| Setting | Local default | Remote |
|---------|---------------|--------|
| host | *(unset → use socket)* | `db.internal` / `10.0.0.5` |
| port | 3306 | 3306 |
| socket | auto-detect (`/tmp/mysql.sock`, `/run/mysqld/mysqld.sock`) | *(unused)* |
| user | OS username | `appsvc` |
| password | *(empty, socket auth)* | *(strong secret)* |
| database | `appdb` | `appdb` |
| tls | off | on (CA path) |

Rule of thumb: **if a host is set, use TCP; otherwise use the socket.** That one
branch is all it takes to support both topologies.

## Python (PyMySQL — pure Python, easiest to distribute)

```python
import os, getpass, pymysql

def connect():
    kw = dict(
        user=os.environ.get("DB_USER", getpass.getuser()),
        password=os.environ.get("DB_PASSWORD", ""),
        database=os.environ.get("DB_NAME", "appdb"),
        charset="utf8mb4",
        autocommit=True,
        cursorclass=pymysql.cursors.DictCursor,
    )
    host = os.environ.get("DB_HOST")
    if host:                              # remote → TCP (+ optional TLS)
        kw["host"] = host
        kw["port"] = int(os.environ.get("DB_PORT", "3306"))
        if os.environ.get("DB_SSL_CA"):
            kw["ssl"] = {"ca": os.environ["DB_SSL_CA"]}
    else:                                 # local → unix socket
        for s in ("/tmp/mysql.sock", "/run/mysqld/mysqld.sock",
                  "/var/run/mysqld/mysqld.sock"):
            if os.path.exists(s):
                kw["unix_socket"] = s
                break
        else:
            kw["host"], kw["port"] = "127.0.0.1", 3306
    return pymysql.connect(**kw)
```

- **PyMySQL** is pure Python: no compiler, no system libs — best for easy
  distribution. `mysqlclient` and **MariaDB Connector/Python** are faster (C
  extensions) but need build tools / MariaDB Connector-C installed.
- `unix_socket` auth works over PyMySQL because the plugin verifies the OS peer
  credentials of the socket connection — no password packet is exchanged.

## Other ecosystems

- **Node.js:** the official `mariadb` connector (or `mysql2`). Accepts
  `{ socketPath }` for local, `{ host, port, ssl }` for remote.
- **Java:** MariaDB Connector/J. JDBC URL `jdbc:mariadb://host:3306/appdb`;
  for local socket use `jdbc:mariadb:///appdb?localSocket=/run/mysqld/mysqld.sock`.
- **C++:** MariaDB Connector/C++ (object-oriented, smart-pointer memory mgmt);
  its URL parser accepts both `tcp://host:port` and `unix:localhost/`.

MariaDB maintains native connectors (rather than relying on GPL
`libmysqlclient`), so prefer the MariaDB-branded connector for the language when
you want first-class socket + TLS handling.

## Connection lifetime & pooling

- Short-lived scripts: open a connection, use it, close it.
- Long-running servers / web apps: use a **connection pool** (most connectors
  offer one) and validate connections before use — MariaDB closes idle
  connections after `wait_timeout` (default 8h), and stale handles surface as
  "server has gone away" (error 2006). Reconnect rather than crash.

## Safe defaults to set on every connection

- `charset=utf8mb4` — match the schema.
- `autocommit` on for simple apps; use explicit transactions for multi-statement
  invariants.
- `sql_mode` including `STRICT_TRANS_TABLES` so bad data errors instead of being
  silently truncated (MariaDB enables strict mode by default; don't disable it).
