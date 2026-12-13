# Production security: permissions, sandbox reality, supply chain, app-layer

## The Permission Model (`--permission`)

Least-privilege for the *runtime itself*:

```bash
node --permission \
     --allow-fs-read=/var/log/* --allow-fs-write=/tmp/app \
     --allow-child-process --allow-worker \
     app.js
```

- Unlisted capabilities throw `ERR_ACCESS_DENIED`. Wildcards supported.
- Introspect/drop at runtime: `process.permission.has("fs.read", path)` and
  `process.permission.drop(...)` — e.g. read config at boot, then drop fs.read
  to shrink the blast radius of a later compromise.
- **Honest framing:** it's a *seat belt* for trusted-but-vulnerable code (a
  path-traversal bug can no longer read `/etc/passwd`). It is **NOT** a
  sandbox against deliberately malicious code — Node trusts what it executes.
- Gotcha: a permission-restricted process can still call
  `process._debugProcess(pid)` against processes of the same OS user —
  potential local escalation; isolate by user/container in multi-tenant hosts.

## `node:vm` is NOT a sandbox — ever

`vm.createContext` isolates *globals*, not *reachability*. Escapes are
routine via the prototype chain (`({}).constructor.constructor` → host
`Function`) or `Error.prepareStackTrace` leaking host references. For
untrusted code use OS-level isolation: containers (with seccomp), gVisor /
Firecracker, or a Wasm runtime. Never present `vm` (or `vm2` — repeatedly
escaped and abandoned) as a security boundary.

## Supply chain (npm) — the biggest real-world risk

- **Commit lockfiles**; deploy with `npm ci` (exact, immutable installs), not
  `npm install`.
- **`--ignore-scripts`** (or `npm config set ignore-scripts true` in CI)
  blocks arbitrary post-install script execution — most npm worms run there.
  Allowlist the few packages that genuinely need builds.
- **Release cooldown:** `--min-release-age=1440` (minutes; also npm config
  `minimumReleaseAge`) refuses packages published in the last day — hijacked
  versions are usually yanked within hours.
- Pin exact versions for direct deps; audit with `npm audit` +
  `npm outdated`; prefer `overrides` to hot-patch a nested vulnerable dep.
- Integrity/loading policy: the old `--experimental-policy` manifest (SRI
  hashes per file + dependency redirection) was removed from current lines —
  check `node --help` before recommending it; prefer lockfile integrity +
  provenance (`npm publish --provenance`) + minimal dependency count.
- Private registries: scope-map (`@corp:registry=…`) to kill dependency
  confusion; never mix public fallback for internal names.

## Application-layer attacks specific to JS

- **Prototype pollution:** merging user JSON into objects can set `__proto__`
  keys and poison every object. Mitigate: `Object.create(null)` for maps —
  or real `Map`s; validate/deny `__proto__`/`constructor`/`prototype` keys in
  deep-merge; `Object.freeze(Object.prototype)` in hardened services;
  `--disable-proto=delete` removes the accessor at the runtime level.
- **ReDoS:** untrusted input × backtracking regex. Length-cap first, prefer
  RE2-style linear engines for user-supplied patterns.
- **Command injection:** see concurrency reference — args arrays, no shell.
- **Path traversal:** see event-loop-and-runtime.md (resolve + prefix check).
- **HTTP parameter pollution:** use `URLSearchParams`/framework parsing;
  decide explicitly how repeated keys behave.
- Cookies/session secrets from env or a secret manager — never in the repo;
  rotate on leak; `httpOnly` + `secure` + `sameSite`.

## Debugger/inspector exposure

- `node --inspect` on `0.0.0.0:9229` = unauthenticated **remote code
  execution** for anyone who can reach it. Bind to `127.0.0.1` (default) and
  tunnel over SSH (`ssh -L 9229:localhost:9229 host`) for remote debugging.
- Node rejects DNS-rebinding by validating the `Host` header is an IP or
  `localhost` — don't proxy the inspector through hostnames.
- Never leave `--inspect` in production entrypoints; `SIGUSR1` can enable the
  inspector on a running process — another reason processes shouldn't share OS
  users with untrusted workloads.

## Reporting & patch cadence

Vulnerabilities in Node itself: HackerOne (nodejs), 72-hour embargo pipeline,
CVEs + coordinated releases across supported lines. Operationally: subscribe
to the nodejs.org blog **Vulnerability** category and apply security releases
promptly on every supported line you run (see versions-and-updates.md).

## Official docs
- Security best practices: https://nodejs.org/en/learn/getting-started/security-best-practices
- Permissions: https://nodejs.org/api/permissions.html
- VM (read the caveat): https://nodejs.org/api/vm.html
- CLI flags: https://nodejs.org/api/cli.html
- Security reporting: https://nodejs.org/en/about/security-reporting
