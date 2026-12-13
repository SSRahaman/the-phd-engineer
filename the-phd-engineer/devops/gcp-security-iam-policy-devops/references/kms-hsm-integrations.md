# Cloud KMS, Cloud HSM, and legacy crypto stack integrations

Deep dive on: KMS key hierarchy, CMEK, envelope encryption, key rotation, IAM
separation of duties, and the `kms-integrations` PKCS#11/Windows CNG providers that
expose Cloud HSM to applications that only speak a standard crypto API.

## Contents
- [Key hierarchy and protection levels](#key-hierarchy-and-protection-levels)
- [IAM roles and separation of duties](#iam-roles-and-separation-of-duties)
- [Creating keys and rotation](#creating-keys-and-rotation)
- [CMEK on a consuming service](#cmek-on-a-consuming-service)
- [Envelope encryption for application data](#envelope-encryption-for-application-data)
- [kms-integrations: PKCS#11 (libkmsp11)](#kms-integrations-pkcs11-libkmsp11)
- [kms-integrations: Windows CNG provider](#kms-integrations-windows-cng-provider)
- [Binary Authorization tie-in](#binary-authorization-tie-in)
- [Pitfalls](#pitfalls)

## Key hierarchy and protection levels

```
KeyRing (regional or "global"; an IAM boundary and a naming/replication container)
  └─ CryptoKey (a purpose: ENCRYPT_DECRYPT | ASYMMETRIC_SIGN | ASYMMETRIC_DECRYPT | MAC | RAW_ENCRYPT_DECRYPT,
               and a protection level: SOFTWARE | HSM | EXTERNAL | EXTERNAL_VPC)
       └─ CryptoKeyVersion (the actual key material; states ENABLED | DISABLED | DESTROY_SCHEDULED | DESTROYED)
```

(Purpose names above are the resource-model/API enum values. The `gcloud kms keys
create --purpose=` flag instead takes lowercase-hyphenated aliases — `encryption`,
`asymmetric-signing`, `asymmetric-encryption`, `mac`, `raw-encryption` — verified
against the installed SDK; `--protection-level` similarly accepts `software`, `hsm`,
`hsm-single-tenant`, `external`, `external-vpc` as CLI values. Use the CLI aliases
when scripting, the enum names when reading the API/Terraform provider docs.)

Every crypto operation targets a CryptoKeyVersion (usually implicitly, via the
CryptoKey's current "primary" version). Key material never leaves the service
boundary — `SOFTWARE` keys never leave Google's KMS backend, `HSM` keys never leave a
FIPS 140-2 Level 3 validated Cloud HSM partition, and callers only ever interact via
RPC (encrypt/decrypt/sign/verify), never by reading raw key bytes. This is why
"integrating a legacy crypto stack with KMS" (see `kms-integrations` below) is really
"redirect a standard crypto API's calls to an RPC" rather than any kind of key
export.

A key ring's **location** matters for both latency and data residency: regional key
rings keep keys (and the metadata about their use) in one region for residency
requirements; `global` is simpler operationally but means every region's traffic
round-trips to a single control plane.

## IAM roles and separation of duties

| Role | Grants | Typical grantee |
|---|---|---|
| `roles/cloudkms.admin` | Create/manage keys, key rings, IAM on them — **cannot** encrypt/decrypt/sign | Platform/security team |
| `roles/cloudkms.cryptoKeyEncrypterDecrypter` | `encrypt` + `decrypt` on symmetric keys | App workload identity |
| `roles/cloudkms.cryptoKeyEncrypter` / `roles/cloudkms.cryptoKeyDecrypter` | Split halves of the above, for workloads that should only ever do one direction | App workload identity (narrower) |
| `roles/cloudkms.signerVerifier` | `useToSign`, `useToVerify`, `viewPublicKey` on asymmetric keys | Signing service, Binary Authorization attestor |
| `roles/cloudkms.publicKeyViewer` | Read the public half of an asymmetric key only | Verifiers that never sign |
| `roles/cloudkms.viewer` | List/describe keys, no crypto operations | Monitoring/auditing |

The point of splitting `admin` from the `*Decrypter`/`*Verifier` roles is separation
of duties: the person who can rotate or destroy a key should not, by default, also be
able to use it to read production data, and vice versa. Avoid basic roles
(`owner`/`editor`/`viewer`) on any resource in the KMS hierarchy — they collapse this
distinction entirely.

## Creating keys and rotation

```bash
gcloud kms keyrings create app-ring --location=us-central1

gcloud kms keys create app-key --keyring=app-ring --location=us-central1 \
  --purpose=encryption --protection-level=hsm \
  --rotation-period=7776000s \
  --next-rotation-time="2026-10-16T00:00:00Z"
```

`--rotation-period` (e.g. `7776000s` = 90 days) and `--next-rotation-time` (RFC 3339)
can be set at creation or updated later:

```bash
gcloud kms keys update app-key --keyring=app-ring --location=us-central1 \
  --rotation-period=2592000s --next-rotation-time="2026-08-18T00:00:00Z"
```

**Rotation only applies to symmetric `ENCRYPT_DECRYPT` keys.** It works by minting a
new primary CryptoKeyVersion on schedule; all *new* encrypt calls use the new
version, but every version stays `ENABLED` and usable for decryption unless you
explicitly disable/destroy it — **never destroy an old version that might still have
ciphertext outstanding**, or that data becomes permanently unreadable. Asymmetric
keys (`ASYMMETRIC_SIGN`/`ASYMMETRIC_DECRYPT`) have no automatic rotation; you create a
new CryptoKeyVersion by hand and manually update whatever references the "current"
signing version (e.g., a Binary Authorization attestor config, a CNG resource list —
see below).

## CMEK on a consuming service

Most GCP data services accept a CryptoKey to encrypt their storage layer with
(Customer-Managed Encryption Keys). The universal gotcha: the consuming service does
its own encrypt/decrypt calls **as its own Google-managed service agent**, not as the
human/workload that created the resource — you must separately grant that service
agent the crypto role on your key, or the *resource itself* creates successfully and
then every subsequent write fails with a permission error that looks unrelated to KMS:

```bash
# Grant the role ON THE KEY (not the bucket) — the bucket resource has no KMS role.
# GCS's own service agent is the caller that actually performs the encrypt/decrypt RPC.
gcloud kms keys add-iam-policy-binding app-key --keyring=app-ring --location=us-central1 \
  --member="serviceAccount:service-PROJECT_NUMBER@gs-project-accounts.iam.gserviceaccount.com" \
  --role="roles/cloudkms.cryptoKeyEncrypterDecrypter"

gcloud storage buckets create gs://my-cmek-bucket \
  --default-encryption-key="projects/my-project/locations/us-central1/keyRings/app-ring/cryptoKeys/app-key"
```

Every CMEK-capable service (Cloud SQL, BigQuery, Compute Engine disks, Secret
Manager, Pub/Sub, …) has its own service-agent email pattern — look it up per service
rather than assuming the GCS pattern above generalizes. The binding always goes on
the **key** (its resource-level IAM policy), never on the consuming resource — that's
the binding that actually gates the encrypt/decrypt RPC.

## Envelope encryption for application data

Symmetric `encrypt`/`decrypt` RPCs have a payload size ceiling (64 KiB for the
plaintext/ciphertext itself), which makes calling KMS directly on every blob
impractical for anything beyond small secrets. The standard pattern is envelope
encryption: generate a random Data Encryption Key (DEK) locally, encrypt your actual
payload with it (AES-GCM, entirely client-side, no size limit), then wrap only the
small DEK through KMS:

```
DEK = random 256-bit key                      # generated locally, never sent to KMS
ciphertext = AES-GCM-encrypt(payload, DEK)     # unlimited size, all local compute
wrapped_DEK = KMS.encrypt(DEK, key=projects/.../cryptoKeys/app-key)   # tiny payload, one KMS RPC
store(ciphertext, wrapped_DEK)
```

To read back: `KMS.decrypt(wrapped_DEK)` returns the DEK, then decrypt the payload
locally. This keeps bulk data off the KMS API entirely (lower latency, no size
ceiling) while the actual key-encrypting-key (KEK) never leaves KMS/HSM — exactly the
pattern most cloud SDKs' "client-side encryption" helpers implement for you.

## kms-integrations: PKCS#11 (libkmsp11)

`GoogleCloudPlatform/kms-integrations` (active, not archived) ships `libkmsp11`, a
PKCS #11 v2.40-compatible library that exposes Cloud KMS/HSM keys to any application
that already speaks the standard PKCS#11 C API — code-signing tools, OpenSSL/OpenSC
engines, CSR generation, TLS termination — without rewriting the calling
application's crypto calls.

Configuration is a YAML file, referenced via the `KMS_PKCS11_CONFIG` environment
variable (or passed programmatically to `C_Initialize`):

```yaml
---
tokens:
  - key_ring: "projects/my-project/locations/us/keyRings/my-key-ring"
    label: "my key ring"
  - key_ring: "projects/my-project/locations/us/keyRings/second-ring"
log_directory: "/var/log/kmsp11"
generate_certs: true
allow_software_keys: false
refresh_interval_secs: 0
rpc_timeout_secs: 30
```

- Tokens map to PKCS#11 **slots in declaration order, starting at slot 0** — the
  first `key_ring` entry is always slot 0, which matters for any tool that hardcodes
  a slot index instead of looking up by label.
- **The config file must be writable only by its owner** — the library refuses to
  load a world- or group-writable config as a defense against tampering. This is an
  easy, silent failure mode: a config deployed with the wrong umask just won't load,
  often with a generic-looking PKCS#11 init error.
- `allow_software_keys` must be explicitly opted into if you want `SOFTWARE`
  protection-level keys visible through the library — the default posture assumes
  you're here for HSM-backed keys.
- Individual keys are discoverable by PKCS#11 object attributes: `CKA_LABEL` (the
  CryptoKey's short name) or `CKA_ID` (the full CryptoKeyVersion resource name), for
  tools that enumerate objects rather than referencing a slot directly.
- The library authenticates to Google Cloud using standard Application Default
  Credentials on the host — a service account with
  `cloudkms.cryptoKeyVersions.useToSign`/`useToVerify` (asymmetric) or
  `cloudkms.cryptoKeyVersions.useToEncrypt`/`useToDecrypt` (symmetric via the
  raw-encrypt-decrypt purpose), same as any other KMS caller.

## kms-integrations: Windows CNG provider

The companion **kmscng** provider exposes the same keys through Microsoft's CNG
(Cryptography API: Next Generation) — used for scenarios that specifically need
`NCryptSignHash` (e.g., some code-signing tooling, certificate stores that expect a
CNG key storage provider rather than the older CryptoAPI/PKCS#11 surface).

- Installed via an MSI; verify its signature against Google's published public key
  with OpenSSL before trusting it. Supported on Windows Server (semi-annual channel)
  and Windows 8.1+/10+ amd64; pre-Windows-10 hosts additionally need the Visual C++
  2022 x64 Redistributable (14.34+).
- Config only needed if the calling application uses `NCryptEnumKeys`, at
  `C:\Windows\KMSCNG\config.yaml`:

  ```yaml
  resources:
    - crypto_key_version: "projects/my-project/locations/us/keyRings/key-ring/cryptoKeys/my-key/cryptoKeyVersions/1"
  ```

- **Hard constraint, verified from the provider's own docs**: every listed
  CryptoKeyVersion must have purpose `ASYMMETRIC_SIGN` **and** protection level
  `HSM` — software-protection-level keys are not exposed through this provider (only
  through the PKCS#11 one, and only if `allow_software_keys: true` there). Supported
  algorithms: ECDSA (P-256/P-384) and RSA-PKCS1 (2048–4096 bit).
- Required IAM on the calling identity: `cloudkms.cryptoKeyVersions.viewPublicKey`
  (for asymmetric public-key retrieval) and `cloudkms.cryptoKeyVersions.useToSign`.
- If gRPC can't locate a system CA bundle (common on minimal Windows Server images),
  download Google's `roots.pem` and point `GRPC_DEFAULT_SSL_ROOTS_FILE_PATH` at it —
  this is the documented fix for an otherwise opaque TLS handshake failure at
  provider load time.

## Binary Authorization tie-in

Binary Authorization attestors are backed by a Cloud KMS asymmetric-sign key: at
build time, something with `roles/cloudkms.signerVerifier` signs the image digest
(SHA-256 of the image content); at deploy time to GKE or Cloud Run, Binary
Authorization verifies that signature against the policy's required attestors before
allowing the image to run. This is the same KMS primitive as everything else in this
file — a signing key that never leaves KMS/HSM — applied to supply-chain integrity
instead of data encryption. See `references/app-hardening-talisman.md` for how this
fits into app-layer defense in depth.

## Pitfalls

- **Forgetting the consuming service's service-agent grant on the key.** The
  single most common CMEK support issue — the resource creates fine, writes fail
  later with an opaque permission error.
- **Destroying a CryptoKeyVersion that's still needed for old ciphertext.**
  `DESTROY_SCHEDULED` has a mandatory delay during which you can restore it —
  **30 days by default** (Google changed the default from 24 hours to 30 days
  effective February 2024; configurable from a 24-hour minimum up to a 120-day
  maximum via `--destroy-scheduled-duration`, but only **at key creation** — it can't
  be changed afterward). After the delay elapses, it's cryptographically permanent
  data loss with no recovery path, not even for Google. Never destroy a rotated-out
  version without first confirming nothing still depends on it.
- **Expecting automatic rotation on an asymmetric key.** It doesn't happen —
  `--rotation-period` is silently a no-op for `ASYMMETRIC_SIGN`/`ASYMMETRIC_DECRYPT`
  purposes; you own the rotation cadence and the "which version is current" pointer.
- **HSM protection level under load.** HSM-backed operations have lower per-region
  crypto-operation throughput quotas than `SOFTWARE` keys — check current quotas
  before assuming a `SOFTWARE`→`HSM` swap is a transparent drop-in under production
  traffic.
- **A world-writable `KMS_PKCS11_CONFIG` file.** Silently refused at load — check
  file permissions first when the PKCS#11 library "does nothing."
- **Assuming the CNG provider supports software-protection-level keys.** It doesn't —
  HSM + `ASYMMETRIC_SIGN` only; use the PKCS#11 provider (with
  `allow_software_keys: true`) if you need software keys on Windows.
- **Calling KMS `encrypt`/`decrypt` directly on large payloads.** Hits the 64 KiB
  ceiling — use envelope encryption for anything beyond small secrets/config blobs.
