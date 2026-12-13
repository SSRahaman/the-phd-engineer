# Production-Grade Security Paradigms

## The Permission Model
- Use the experimental `--permission` flag to enforce the principle of least privilege.
- Restrict resources using flags: `--allow-fs-read`, `--allow-fs-write`, `--allow-child-process`.
- Utilize `process.permission.drop(scope)` to permanently forfeit a privilege immediately after initial startup (e.g., dropping file read access after reading configs).
- *Caveat:* It acts as a safety belt against vulnerable code, not an impenetrable barrier against dedicated malware.

## The Illusion of the VM Module Sandbox
- Do not use `node:vm` as a secure sandbox for untrusted user input.
- Attackers easily achieve sandbox escapes by manipulating the `constructor` property or exploiting `Error.prepareStackTrace` to gain references to the host environment.
- True sandboxing requires OS-level isolation (Docker, WebAssembly, gVisor).

## Policy Manifests and Integrity Checks
- Use `--experimental-policy` to define a policy file that strictly permits only authorized modules to load.
- Mandate cryptographic Subresource Integrity (SRI) hashes (e.g., `sha384-...`) for loaded modules.
- Supports "Dependency Redirection" to transparently map vulnerable third-party modules to secure, local hot-patched files without altering their source code.

## Mitigating Application-Layer Attacks
- **Prototype Pollution:** Mitigate by creating prototype-less objects via `Object.create(null)`, freezing prototypes with `Object.freeze(Object.prototype)`, or utilizing the `--disable-proto` startup flag.
- **Dependency Poisoning:** Use `npm ci` over `npm install` in CI/CD. Use `--ignore-scripts` to block malicious post-install shell scripts.
- **Release Cooldowns:** Use the `--min-release-age=1` flag to mandate installed packages must be at least one day old, avoiding short-lived zero-day supply chain attacks.
