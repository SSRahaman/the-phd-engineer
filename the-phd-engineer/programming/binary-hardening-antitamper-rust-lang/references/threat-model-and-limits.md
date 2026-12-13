# Threat model and realistic limits: what this doesn't achieve, and when to escalate

Contents: [What still defeats all of this](#what-still-defeats-all-of-this) ·
[Why "uncrackable" is not a real claim](#why-uncrackable-is-not-a-real-claim) ·
[Server-side validation is still the real root of trust](#server-side-validation-is-still-the-real-root-of-trust) ·
[When to reach for commercial protectors](#when-to-reach-for-commercial-protectors) ·
[Legitimate-use framing](#legitimate-use-framing) · [The pre-release checklist](#the-pre-release-checklist)

## What still defeats all of this

Every technique in this skill raises cost. None of them are absolute, and a specific,
patient attacker profile defeats each layer in a well-understood way:

- **A live debugger reads memory after your code has already done the work.**
  `obfstr!` decodes into a real, unobfuscated value at the point of use (see
  `references/string-and-constant-obfuscation.md`) — an attacher who just lets your
  program run under a debugger and breaks after the decode reads the plaintext directly,
  no cryptanalysis required. This is exactly why this skill pairs with
  `anti-debugging-rust-lang`: detecting the debugger is the actual defense here, not the
  string obfuscation itself.
- **A patient attacker maps your control flow by hand.** Opaque predicates and control-
  flow flattening (`references/control-flow-obfuscation.md`) slow down static analysis,
  they don't stop dynamic analysis — single-step through a flattened dispatcher loop with
  a debugger for long enough and its real structure becomes apparent regardless of how
  it was compiled.
- **Interleaved integrity checks can still be found by someone willing to trace every
  write to the key/offset they corrupt on failure.** The technique in
  `references/control-flow-obfuscation.md` raises the cost from "find one branch" to
  "trace a data-flow graph," which is real, meaningful extra work — but data-flow
  analysis tools exist too, and a sufficiently motivated reverse engineer with taint-
  tracking tooling (symbolic execution frameworks, dynamic taint analysis) will
  eventually get there.
- **Post-link byte-patched checks (Pattern B in `references/self-integrity-checks.md`)
  and signed manifests (Pattern A) both assume the attacker doesn't have your signing
  key.** If they do — through a supply-chain compromise, a leaked CI secret, or an insider
  — every cryptographic guarantee in this skill and in the paired hardware-fingerprinting
  and licensing architecture (see `hardware-fingerprinting-rust-lang`) is void. Key
  management is out of scope here but is the actual foundation everything else stands on.
- **Attacker tooling keeps improving.** Ghidra 12.1 (2026-05-13) and continuously-shipped
  IDA Pro releases both have far better automatic structure-recovery than tooling from
  even a couple of years earlier — the "1.2–1.4/8 decompilation fidelity" result cited in
  `references/llvm-optimization-and-decompilation.md` is a snapshot from one 2026 study,
  not a permanent ceiling on what a decompiler can do to your specific binary.

## Why "uncrackable" is not a real claim

Even commercial, well-funded, purpose-built protectors — Themida, VMProtect, the source
research's own cited Arxan — get unpacked and cracked by the reverse-engineering
community with some regularity; there is a whole public ecosystem of unpacking scripts
and write-ups targeting exactly these tools. If dedicated commercial products with years
of engineering investment don't achieve permanent, unconditional tamper-resistance, a
handful of Cargo profile flags and a couple of macros from this skill certainly won't
either. The honest goal, stated plainly to stakeholders who ask "is this uncrackable
now": **raise the time and skill cost of a successful crack above the point where it's
worth a casual attacker's effort**, for a decompilation/patching threat model — not
achieve cryptographic-grade unbreakability for code whose execution environment you
don't control. Selling this internally or to a customer as "uncrackable" sets an
expectation that will eventually be publicly falsified by exactly one bored, competent
person with a debugger and a weekend.

## Server-side validation is still the real root of trust

Everything in this skill assumes the source research's specific scenario: **fully
offline, one-time-purchase software**, where there genuinely is no server to lean on for
runtime validation, and hardening the client is the only lever available. That's a real
and legitimate scenario — but it's a narrower one than "any paid software feature." If
your product has *any* server-side component at all (an API call, a sync feature, a
subscription check), route the economically-meaningful gate through the server, not the
client:

- A client-side check (however hardened) can always be patched out **for that one
  installed copy**. It doesn't stop redistribution of the patched binary itself, and it
  doesn't stop a determined user from disabling it once, permanently, for their own use.
- A server-side check means every bypass has to happen **per request**, against
  infrastructure you control and can rate-limit, log, rotate, and revoke — a
  fundamentally different (and much stronger) security property than anything achievable
  by hardening a binary you've already handed to the attacker.
- The right mental model: client-side hardening (this skill) protects the **last mile**
  for offline scenarios and raises the cost of casual keygen/crack sharing; server-side
  validation is the actual root of trust for anything with ongoing economic value. Use
  both where you can; don't substitute the former for the latter when the latter is
  available.

## When to reach for commercial protectors

Source-level Rust hardening (this skill) operates at the level of "what can I make the
compiler and a few macros do." Commercial protectors operate a level below that — full
binary virtualization, where sensitive functions are translated into a custom bytecode
interpreted by an obfuscated VM embedded in your binary, meaningfully raising the bar
beyond what compiler flags and hand-written obfuscation achieve. Consider one (Windows-
focused options like VMProtect/Themida are the most commonly cited; the source research
also names Arxan) when:

- The per-install economic value at risk genuinely justifies the added engineering
  complexity, licensing cost, and build-pipeline integration work.
- You've priced in the real operational cost: virtualized/packed binaries frequently trip
  antivirus and EDR heuristics (packing is a signal AV vendors specifically watch for),
  which can mean support tickets from legitimate customers whose security software
  quarantines your installer — a cost that's easy to underestimate up front.
- You still keep server-side validation for anything that matters — a commercial
  protector raises the same kind of cost this skill does, on the same client-side attack
  surface; it doesn't change the client-vs-server trust argument above.

## Legitimate-use framing

Everything in this skill is about hardening **your own binary**, compiled from **your own
source**, against reverse-engineering and tampering by a third party who has legitimately
purchased or otherwise obtained a copy — the same problem Arxan, VMProtect, and every
commercial software vendor with a paid desktop product has solved for decades. This is
categorically different from techniques aimed at evading security tooling on a system you
don't own, hiding malicious behavior, or defeating protections on software you don't have
the right to modify — none of that is in scope here, and the techniques in this skill
(compiler flags, string obfuscation of your own constants, self-integrity checks on your
own code) don't meaningfully transfer to that use case anyway, since they're specifically
about protecting *your* IP inside a binary *you* built and *you* ship.

## The pre-release checklist

Pulling every reference in this skill together into one checklist for a release pipeline:

- [ ] `[profile.release]` sets `strip`, `lto = "fat"`, `codegen-units = 1`,
      `panic = "abort"` (after auditing every workspace crate tolerates it), `opt-level`
      — see `references/release-profile-hardening.md`.
- [ ] Post-build `objcopy`/`strip` pass removes `.comment`/`.eh_frame*`/`.note.*` beyond
      what Cargo's own `strip` touches.
- [ ] `OBFSTR_SEED` (or equivalent for whichever obfuscation crate you chose) is set to a
      fresh random value **per release**, in CI, not left to default.
- [ ] Sensitive literals (endpoints, key material, diagnostic strings that reveal
      validation logic) are wrapped in `obfstr!`/`xref!`, verified absent from
      `strings target/release/mybin` output.
- [ ] A self-integrity check exists, is **not** a single obvious startup-only call site,
      and its failure path is interleaved into real data flow rather than a bare
      `if ... { abort() }` — see `references/self-integrity-checks.md` and
      `references/control-flow-obfuscation.md`.
- [ ] Any hand-rolled opaque predicate is verified (via `--emit asm`) to actually survive
      optimization, not silently constant-folded away.
- [ ] Anything longer-lived than a single decode is wrapped for proper zeroization — see
      `secret-zeroization-rust-lang`.
- [ ] Hardware binding, if used, is reviewed against `hardware-fingerprinting-rust-lang`.
- [ ] Live-debugger detection is reviewed against `anti-debugging-rust-lang` — this skill
      only covers the *static* half of the threat model.
- [ ] Anything with ongoing economic value has a server-side check that doesn't depend on
      the client binary at all.
- [ ] Stakeholders have been told, explicitly, that this is cost-raising defense-in-depth
      — not a claim of "uncrackable."
