# Security, access control & cryptography

Defence in depth: **network authorization → cryptographic transit → in-database
privileges → column-level crypto.** No single layer is enough.

## `pg_hba.conf` — host-based authentication

- Governs who may connect, evaluated by: connection type (`local`, `host`,
  `hostssl`, `hostnossl`), target database, role, and origin **CIDR**.
- **Rules are matched top-down, first match wins (no fall-through).** Order
  **most-specific/most-restrictive first**; a broad early rule can accidentally
  grant everything. Reload with `SELECT pg_reload_conf()` (no restart needed).
- Prefer `hostssl` (require TLS) and tight CIDRs; never leave a wide
  `host all all 0.0.0.0/0 trust` anywhere.
- **Includes (PG 16+):** Use `include`, `include_if_exists`, and `include_dir` for
  modular security configuration (e.g., separate files for app, admin, and monitor roles).
  Much easier to manage with configuration tools like Ansible or Terraform.

## Identity mapping — `pg_ident.conf`

- Maps external identities (Kerberos/GSSAPI, client-cert CN, OS user) to internal
  DB roles, e.g. `admin@CORP.LOCAL` → `dbadmin`. Supports **regex** capture to
  derive the DB role from a substring of the system identity — the bridge to a
  central IdP.

## Passwords — SCRAM-SHA-256 (never md5)

- Set `password_encryption = scram-sha-256`; use `scram-sha-256` in `pg_hba.conf`.
  SCRAM (Salted Challenge Response) defeats offline dictionary attacks via random
  salting and never sends the password.
- With **TLS channel binding (`tls-server-end-point`)** a man-in-the-middle running
  a rogue PostgreSQL server can't relay the auth exchange — the server's cert
  signature is mixed into the hash. `md5` is deprecated and fundamentally broken;
  migrate off it.
- **`auth_delay`:** Load `auth_delay` via `shared_preload_libraries` and set
  `auth_delay.milliseconds = 500` to slow down brute-force password attacks.
  Each failed authentication attempt is delayed by the configured duration.

## TLS & client-certificate authentication

- Turn on globally: `ssl = on`, provide `ssl_cert_file`/`ssl_key_file`
  (+ `ssl_ca_file` for client certs), and require it via `hostssl` rules.
- **Clients in zero-trust nets must use `sslmode=verify-full`** — validates the CA
  chain **and** matches the server's SAN/hostname (defeats spoofing). `require`
  encrypts but does not authenticate the server.
- **Password-less auth:** `cert` method + `clientcert=verify-full` challenges the
  client for a valid X.509 cert signed by a trusted CA; the CN maps (via
  `pg_ident.conf`) to a DB role — no static credentials in transit.

## Privileges & Row-Level Security (RLS)

- **Least privilege:** the app role owns exactly one database and holds only the
  grants it needs — **never superuser**. Use **predefined roles** for automation:
  `pg_monitor`, `pg_read_all_data`, `pg_write_all_data`, `pg_read_all_stats` — give
  a backup/observability service account power without superuser.
- Manage grants at scale with **`GRANT ... ON ALL TABLES IN SCHEMA`** +
  **`ALTER DEFAULT PRIVILEGES`** so new objects inherit correct grants.
- **Row-Level Security** for multitenancy:
  ```sql
  ALTER TABLE t ENABLE ROW LEVEL SECURITY;
  CREATE POLICY tenant_isolation ON t
    USING (tenant_id = current_setting('app.tenant_id')::int)
    WITH CHECK (tenant_id = current_setting('app.tenant_id')::int);
  ```
  `USING` filters what's **read/updatable**; `WITH CHECK` validates rows **after**
  INSERT/UPDATE (stops a tenant rewriting the owner id). **Watch out:** table
  **owners** and `BYPASSRLS`/superuser roles skip policies — run the app as a
  non-owning, non-bypass role, and remember RLS is bypassed by `FORCE ROW LEVEL
  SECURITY` being *off* for the owner. Test as the real app role.
- **`sepgsql`** bridges to SELinux for Mandatory Access Control (security labels
  overriding SQL grants) in high-assurance environments.

## Column-level crypto — `pgcrypto`

- Disk encryption (LUKS) stops physical theft but **not** a compromised OS admin or
  SQL injection. **`pgcrypto`** does column-level crypto:
  - Symmetric: `pgp_sym_encrypt(data, key)` / `pgp_sym_decrypt(...)`.
  - Asymmetric: `pgp_pub_encrypt(pii, pubkey)` — the ciphertext is opaque to the
    server; **decryption needs the private key held off-box**, so a DB compromise
    doesn't expose the PII.
  - Also `gen_random_uuid()`, `gen_random_bytes()`, digests, and `crypt()`/`gen_salt()`
    for password hashing.
- Keep keys out of the database; pass them per-request from the app / a KMS. (For
  whole-cluster Transparent Data Encryption, that's a fork/extension concern, not
  core PostgreSQL.)

## Zero-downtime migrations & lock safety

- **Always use `SET lock_timeout = '2s'`** (or similar) in migration sessions to avoid
  pile-ups of blocked queries when acquiring AccessExclusiveLocks.
- **Adding constraints:** Add with `NOT VALID` first, then `VALIDATE CONSTRAINT`
  separately (which takes a weaker lock).
- **Indexing:** Always use `CREATE INDEX CONCURRENTLY` in production.
- Tools like **pgroll** automate the expand-contract migration pattern for seamless
  schema evolution.

## Topic-wise official reference URLs

- `pg_hba.conf` — https://www.postgresql.org/docs/current/auth-pg-hba-conf.html
- User name maps (`pg_ident.conf`) — https://www.postgresql.org/docs/current/auth-username-maps.html
- Password auth / SASL(SCRAM) — https://www.postgresql.org/docs/current/auth-password.html · https://www.postgresql.org/docs/current/sasl-authentication.html
- Preventing server spoofing — https://www.postgresql.org/docs/current/preventing-server-spoofing.html
- SSL/TLS setup — https://www.postgresql.org/docs/current/ssl-tcp.html · libpq SSL: https://www.postgresql.org/docs/current/libpq-ssl.html
- Certificate authentication — https://www.postgresql.org/docs/current/auth-cert.html
- Row security policies — https://www.postgresql.org/docs/current/ddl-rowsecurity.html · `CREATE POLICY`: https://www.postgresql.org/docs/current/sql-createpolicy.html
- Predefined roles — https://www.postgresql.org/docs/current/predefined-roles.html
- Encryption options — https://www.postgresql.org/docs/current/encryption-options.html
- `pgcrypto` — https://www.postgresql.org/docs/current/pgcrypto.html
- `sepgsql` — https://www.postgresql.org/docs/current/sepgsql.html
