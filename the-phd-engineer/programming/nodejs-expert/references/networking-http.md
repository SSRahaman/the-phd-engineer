# Network Infrastructure and HTTP Interfaces

## The HTTP Module
- Node.js native `http` module is performant but must be strictly configured to mitigate severe Denial of Service (DoS) attacks.
- **Resource Limits:** Tune `headersTimeout`, `requestTimeout`, and `keepAliveTimeout` to drop idle connections and defend against Slowloris attacks.
- Define outbound socket pooling using the `http.Agent` class (tune `maxSockets` and `maxRequestsPerSocket`) to prevent file descriptor exhaustion during traffic spikes.
- **Topology:** Place the Node.js API behind a dedicated reverse proxy (Nginx, Cloudflare) for SSL termination, IP blocklisting, and static file caching. Do not use Node.js natively for serving static assets.

## Cryptography and TLS
- Rely on `node:tls` and `node:crypto`.
- Modern Node.js (OpenSSL 3.2+) defaults to Security Level 2. This mandates larger key sizes and modern ciphers (throws `ERR_SSL_EE_KEY_TOO_SMALL` on legacy certs).
- Leverage Server Name Indication (SNI) for multi-tenant architectures.
- Mitigate client-initiated renegotiation attacks by tuning `tls.CLIENT_RENEG_LIMIT` and `tls.CLIENT_RENEG_WINDOW`.
- **Timing Attacks:** Never use standard JS string comparisons (`==` or `===`) for verifying passwords or webhooks. Exclusively utilize `crypto.timingSafeEqual()` combined with CPU-intensive key derivation functions like `crypto.pbkdf2Sync()`.
