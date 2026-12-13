# Production security & operations

Deploy under a **zero-trust** model (HIPAA/PCI-DSS/GDPR). In Atlas, the **Shared
Responsibility Model** splits duties: MongoDB secures the platform + patches; **you**
configure network access, data classification, and user roles.

## Access control — RBAC

Authorization is **Role-Based**, **deny-by-default** until privileges are granted. A
**privilege** = a **resource** (db/collection) + **actions** (`find`, `insert`, …).
Assign **roles** (built-in or granular custom) to users, not individual perms. In
enterprises, offload authentication to an **IdP** via **LDAP / Active Directory /
OIDC-OAuth 2.0** and **map IdP groups → MongoDB roles** for Just-In-Time access and
centralized credential lifecycle (no orphaned accounts). Never run the app as a
cluster admin; scope its role to its database.

## Network isolation

- **Self-managed:** bind to private interfaces with **`net.bindIp`** (never
  `0.0.0.0` on the open internet); use an IP **access list**.
- **Cloud/Atlas:** **VPC Peering** keeps traffic off the public internet; the most
  secure option is **Private Endpoints** (**AWS PrivateLink / Azure Private Link / GCP
  Private Service Connect**) — a **unidirectional** tunnel: the app VPC reaches the
  DB, but the DB VPC **cannot** initiate back, preserving your trust boundary.
- **TLS/SSL is mandatory** for all traffic (client↔node and node↔node).

## Encryption tiers (defense in depth)

| Tier | What | Protects against | Limit |
|---|---|---|---|
| **Encryption at Rest (EaR)** | WiredTiger encrypts files, **AES-256**; envelope keys via **KMIP** (AWS KMS / Azure Key Vault / Vault), master key never paged to disk | physical disk theft | data is decrypted **into RAM** to query → **no** protection from a compromised DBA / memory scraping |
| **CSFLE** (Client-Side Field Level Encryption) | driver encrypts fields **before** sending; server stores/handles ciphertext only. Deterministic or randomized | DBA snooping | **deterministic** mode enables equality queries but is vulnerable to **frequency analysis** on low-cardinality fields (e.g. blood type) |
| **Queryable Encryption (QE)** | structured, **fully-randomized** encryption; server runs **equality, range, prefix, suffix** queries **without** decryption keys | DBA + server compromise; **defends against frequency analysis** | newer; generates metadata collections + a `__safeContent__` field; check version support |

Rule of thumb: EaR always; **QE** for sensitive fields you must query; avoid
deterministic CSFLE on low-cardinality data.

## Backups & disaster recovery

**A replica set is NOT a backup** — an errant `drop`/`delete` replicates to all
secondaries instantly. Use **Continuous Cloud Backups** = storage snapshots +
continuous **oplog** archiving → **Point-In-Time (PIT) recovery**: restore the latest
snapshot and **replay the oplog forward to the exact second** before the incident
(near-zero RPO), the defense against ransomware / fat-finger deletes.

## OS & storage tuning (self-managed)

- **Filesystem: XFS** (not EXT4) for WiredTiger on Linux — EXT4 causes stalls.
- **Dedicated NVMe/SSD**, **RAID10** for `dbPath`; **avoid NFS**.
- **Disable NUMA** interleaving; manage **Transparent Huge Pages (THP)** per version
  (often disable) to prevent lockups.
- Enable comprehensive **auditing** (admin actions, schema changes, auth attempts) for
  SOC 2 / PCI-DSS / HIPAA non-repudiation.

## Topic-wise official reference URLs

- Security checklist — https://www.mongodb.com/docs/manual/administration/security-checklist/
- RBAC / authorization — https://www.mongodb.com/docs/manual/core/authorization/
- Private endpoints — https://www.mongodb.com/docs/atlas/security-private-endpoint/
- Encryption at rest — https://www.mongodb.com/docs/manual/core/security-encryption-at-rest/
- CSFLE — https://www.mongodb.com/docs/manual/core/csfle/
- Queryable Encryption — https://www.mongodb.com/docs/manual/core/queryable-encryption/quick-start/
- Operations checklist — https://www.mongodb.com/docs/manual/administration/production-checklist-operations/
- Atlas backups — https://www.mongodb.com/docs/atlas/architecture/current/backups/
- Shared responsibility — https://www.mongodb.com/resources/products/capabilities/mongodb-atlas-shared-responsibility-model
