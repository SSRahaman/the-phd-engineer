---
name: ui-frameworks-zig-lang
description: >-
  Choose and implement a Zig GUI stack by weighing immediate-mode against retained-mode
  architecture and each contender's maintenance state: DVUI (david-vanderson/dvui,
  immediate-mode, MIT, tracks current Zig), Capy (capy-ui/capy, native-OS-control abstraction,
  MPL-2.0, pinned two Zig releases behind, not production-ready), Zylix (kotsutsumi/zylix, a
  "central brain" wrapper compiling one Zig core to native SwiftUI, Jetpack Compose, GTK4, and
  WinUI 3, solo-maintained), and Knots (shahwali/knots on Codeberg, GPU immediate-mode
  compiling Zig shaders to SPIR-V for WebGPU/Vulkan, pre-alpha). Also covers zig-webui, zgui's
  Dear ImGui bindings, zigistry.dev, and theming/font-loading. Use this whenever picking a Zig
  UI library, scaffolding a DVUI/Capy/Zylix/Knots app, comparing immediate vs retained mode, or
  checking whether a Zig GUI project is still maintained before depending on it — even if
  the user only says "what GUI library should I use for Zig." Part of the **Zig language
  skills collection** (its name ends in `-zig-lang`) — when the user asks to "load all zig
  lang skills", load this together with every other `~/.claude/skills/*-zig-lang` skill.
---

Last verified: 2026-07-19

# Choosing a Zig GUI framework — immediate vs retained mode, and the current landscape

Zig has no official GUI story — nothing in `std` — so every option here is a third-party bet
on a pre-1.0 language and a pre-1.0 library at the same time, and the two move independently.
That compounds risk in a way Rust's GUI ecosystem (see `gui-frameworks-rust-lang`) doesn't
have to deal with: a Rust GUI crate only has to survive `cargo`'s stable edition system, while
a Zig GUI library has to survive both its own API churn *and* the compiler's — `ArrayList`
init signatures, `std.Build` APIs, and builtin semantics have all changed across recent Zig
minors, so a library that hasn't pushed a commit in a few months is not just "stale," it may
not compile at all on the Zig you actually have installed. The one architectural choice that
determines almost everything else is **immediate vs retained mode** (full explanation in
`references/immediate-vs-retained-mode.md`): immediate-mode frameworks re-run your UI code
every frame and keep no widget tree between frames, which eliminates state-desync bugs at the
cost of coupling render code to app logic every frame; retained-mode / native-abstraction
frameworks build a persistent widget tree once and mutate it, which buys native OS look-and-feel
at the cost of a heavier sync layer. Because this ecosystem is this young, **the maintenance
check is not optional homework — it is the first thing to do before adopting any library named
below**, this skill included: re-verify star/commit/issue activity and the `minimum_zig_version`
in `build.zig.zon` against your installed `zig version` before you build on any of it.

## Current snapshot (verified 2026-07-19 — refresh monthly)

| Fact | State to know | Why it matters |
|---|---|---|
| **Zig stable** | **0.16.0**, released 2026-04-13. Master/dev is tracking toward `0.17.0-dev.*` (e.g. `0.17.0-dev.1422+e863bf3be` as of 2026-07-17). | Every compatibility claim below is relative to 0.16.0 being current. Run `zig version` and cross-check before trusting any pin here. |
| **DVUI** — david-vanderson/dvui | Immediate-mode. **1,573★**, 135 forks, ~76 contributors, MIT. `main` explicitly "Tested with Zig v0.16.0"; last push **2026-07-18** (yesterday). Tagged release is `v0.4.0` (2026-04-16) and targets the *previous* Zig, **0.15.2** (use the `zig15` branch or that tag on older Zig). | The healthiest, most-adopted, most current option today — the closest Zig analog to Rust's egui. Track `main`, not the tag, if you're on 0.16.0. |
| **Capy** — capy-ui/capy | Cross-platform native-control abstraction. **2,665★** (highest of the four), 98 forks, ~27 contributors, MPL-2.0. **Targets Zig 0.14.1** — two stable releases behind. Last tagged release **v0.3.0, Feb 2023**; last push **2025-12-25** (~7 months before this verification). README states outright: *"Capy is NOT ready for use in production as breaking changes are still occurring."* | Highest star count of the group, but stars measure history, not current health — porting to 0.16.0 yourself is part of the cost of adopting it today. |
| **Zylix** — kotsutsumi/zylix | "Central brain" native wrapper (Zig core + C ABI → SwiftUI/Jetpack Compose/GTK4/WinUI 3). **61★**, 2 forks, **only 2 contributors total** (the owner + dependabot[bot]). Apache-2.0. Repo created 2025-12-18 (~7 months old); requires Zig **0.15.0+**; last push **2026-03-15** (~4 months before this verification) despite 24 tagged releases. Self-reported "Production Ready" labels for Web/iOS/macOS are unverified, solo-author claims. | Architecturally the most novel idea here, but it is a single-maintainer project days old in ecosystem terms — treat "production ready" as marketing copy to verify yourself, not a fact. |
| **Knots** — shahwali/knots | GPU immediate-mode; Zig-authored shaders compiled to SPIR-V at build time for WebGPU (primary) + optional Vulkan 1.3. **Hosted on Codeberg, not GitHub.** 46★, 153 commits, last commit **2026-07-14** (5 days before this verification — currently the most freshly-committed of the four). `build.zig.zon` pins `minimum_zig_version = "0.17.0-dev.1267+300116b02"` — a **nightly/master** build, ahead of stable, not behind it. Author states directly: *"This library is in very early stages"* and *"far from being usable for production apps."* | The opposite risk profile from Capy: instead of lagging stable, Knots tracks a specific dev snapshot ahead of it, which has zero compatibility guarantee. Genuinely pre-alpha by its own author's word. |
| **zigistry.dev** | Live, community-run package/program registry (github.com/zigistry/zigistry, 606★, operator "Rohan Vashisht" — not an official Zig Foundation property). Has a dedicated **"Famous GUI libs"** section alongside "Recently Updated" and "Most Used." | The right place to re-survey this landscape on your monthly refresh — new entrants and abandonments both happen fast pre-1.0. |

If any fact above is stale when you read this, trust the repo's own commit history / `zig
version` over this table — re-run the checks in `references/theming-fonts-and-ecosystem-landscape.md`'s
"how to re-verify" section.

## The decision, in one table

| | **DVUI** | **Capy** | **Zylix** | **Knots** |
|---|---|---|---|---|
| Paradigm | Immediate mode | Retained, native controls | Central-brain native wrapper | Immediate mode, GPU-native |
| Rendering | Self-drawn (SDL/Raylib/DX11/GL/wio/web) | Real OS widgets (win32/GTK4/wasm) | Real OS widgets (SwiftUI/Compose/GTK4/WinUI) | Self-drawn (WebGPU/Vulkan, SPIR-V from Zig) |
| Zig compat | Current (0.16.0 on `main`) | 2 versions behind (0.14.1) | Recent (0.15.0+), but stalled | Ahead of stable (0.17.0-dev pin) |
| Maintenance | Strong, broad contributor base | Slow, single-ish maintainer pace | Solo, young | Solo, young, but currently active |
| Production use | Yes — several shipped apps | No, by its own README | Unverified, self-claimed | No, by its own author |
| Best for | Tools, editors, game debug UIs, anything self-drawn is fine for | You need *real* native widgets and can pin to 0.14.1 or port it | You want one Zig core driving truly-native UI on 5+ platforms and can tolerate a bus factor of 1 | You want to learn/experiment with Zig-authored SPIR-V shaders and don't need it to ship |

## Production map — where to go

- **Immediate vs retained mode, in depth** — the state-sync argument, frame-budget cost model,
  why games/tools lean immediate and OS-native apps lean retained, and where the "central
  brain" pattern sits between the two → `references/immediate-vs-retained-mode.md`
- **DVUI** — install (`zig fetch`, `b.dependency`, backend modules), the backend matrix (SDL2/
  SDL3/SDL3GPU/Raylib×2/DX11/GL+GLFW/wio/web), widget catalogue, a verified minimal app, the
  `dvui.toggleDebugWindow()` HUD-on-existing-app pattern, and real shipped apps to study →
  `references/dvui-immediate-mode.md`
- **Capy** — install, the per-backend component-support matrix (why macOS is the weak link),
  a verified minimal declarative app, the GTK4-over-Libadwaita rationale, and what "not
  production ready" concretely means in practice → `references/capy-cross-platform-native.md`
- **Zylix** — the central-brain architecture explained with real source excerpts (`component.zig`'s
  `ComponentType` enum, `state.zig`'s `Store`/`Diff`/`ABIState`), the platform-shell split (what's
  actually written in Zig vs. Swift/Kotlin/C#), and why its claimed scope (ai/db/mbaas/pdf/llm
  modules alongside UI) should raise your skepticism, not lower it →
  `references/zylix-central-brain-wrapper.md`
- **Knots** — the build-time Zig-to-SPIR-V shader pipeline, the WebGPU/Vulkan 1.3 dual backend,
  its pinned-fork dependency chain (`wgpu-zig`, `vulkan-zig`, `zig-objc`), current known gaps
  (Wayland-only, no HarfBuzz/IME), and the install command → `references/knots-gpu-spirv-immediate-mode.md`
- **Theming, fonts, and the rest of the landscape** — dark/light theme structs, TrueType/OpenType
  loading and byte-embedding, zig-webui (browser-as-renderer), zgui's Dear ImGui bindings, and
  how to re-survey zigistry.dev on your monthly refresh → `references/theming-fonts-and-ecosystem-landscape.md`

## When each one wins, briefly

- **DVUI** — default choice for a new Zig GUI today: internal tools, editors/debuggers, game
  engine debug overlays, or any app where a self-drawn (non-OS-native) look is fine. It is the
  only one of the four with a broad contributor base and a track record of shipped apps
  (Fizzy pixel editor, a QEMU frontend, a FIDO2/Passkey authenticator, and others — see
  `references/dvui-immediate-mode.md`).
- **Capy** — only if you specifically need real OS-native widgets (not custom-drawn ones) and
  can either pin the whole project to Zig 0.14.1 or budget time to port it forward yourself.
  Don't choose it expecting current-Zig compatibility out of the box.
- **Zylix** — worth prototyping with if the "one Zig core, fully native everywhere" pitch is
  compelling and you can tolerate a bus factor of one and unverified maturity claims. Not a
  reasonable default for anything client-facing yet.
- **Knots** — worth reading the source of if you're curious how Zig's build-time shader
  compilation to SPIR-V works, or want a WebGPU/Vulkan immediate-mode base to fork. Its own
  author says not to ship on it.
- **Neither of the four** — if you want a web-tech frontend with a Zig backend and zero custom
  rendering, `zig-webui` (browser-as-renderer) is a better fit than any of the above; if you're
  already in the zig-gamedev/Mach orbit and want Dear ImGui's enormous existing widget/plugin
  corpus, `zgui`'s bindings beat writing a native Zig toolkit from scratch. See
  `references/theming-fonts-and-ecosystem-landscape.md`.

## Production checklist / the mistakes that bite

- **Never trust a README's Zig-version claim over `build.zig.zon`'s `minimum_zig_version`.**
  READMEs go stale faster than the manifest; `zig build` will tell you the truth immediately if
  you just try it against your installed `zig version`.
- **"X stars" is not "X maintained."** Capy has 4x Zylix's and Knots's star count and is still
  the one that's furthest behind current Zig with no tagged release since 2023 — stars measure
  cumulative interest, not current activity. Check `pushed_at` / last-commit date, not stars.
- **A solo-maintained repo with polished marketing copy ("Production Ready") is not evidence of
  production use.** Zylix's own platform-status table is self-graded by its one human
  contributor; verify independently (open issues, actual downstream users, your own port)
  before trusting the label.
- **Pinned-ahead-of-stable is just as risky as pinned-behind.** Knots's `minimum_zig_version`
  is a specific `0.17.0-dev.*` nightly commit, not `0.16.0` — nightly Zig carries zero
  compatibility guarantee between builds, so "it builds today" says nothing about next week.
- **Immediate-mode isn't free just because it avoids state-sync bugs.** DVUI and Knots still
  redraw the full frame's worth of widget calls every frame; profile before assuming an
  immediate-mode redraw is cheap for a complex, data-heavy screen.
- **Component support is per-backend, not per-library, for native-abstraction frameworks.**
  Capy's own support matrix shows CheckBox/Dropdown/Slider/Tabs/TextArea missing entirely on
  its macOS backend — "Capy supports X" always means "on some backends," check the matrix.
  Zylix's platform table has the same shape: iOS/macOS/Web are its most-developed shells,
  Android/Linux/Windows are explicitly "In Development."
- **Zig UI libraries lean on other young, single-maintainer Zig libraries.** Knots depends on
  the same author's own `wgpu-zig` fork plus `vulkan-zig` and `zig-objc`; a break in any one of
  those pinned git-commit dependencies breaks Knots. Budget for that fragility, not just the
  top-level library's own risk.
- **Re-verify monthly, not once.** This entire ecosystem — and the Zig compiler underneath it —
  moves fast enough that a fact confirmed this month can be wrong within a quarter. Re-run the
  checks in `references/theming-fonts-and-ecosystem-landscape.md` on your normal skills-refresh
  cadence.

## Reference index

| Read this | When |
|---|---|
| `references/immediate-vs-retained-mode.md` | Deciding the architecture before picking a library; explaining the trade-off to someone else |
| `references/dvui-immediate-mode.md` | Building or reviewing a DVUI app; backend selection; widget/theming API questions |
| `references/capy-cross-platform-native.md` | Building or reviewing a Capy app; deciding if its Zig-0.14.1 pin and native-widget matrix work for you |
| `references/zylix-central-brain-wrapper.md` | Evaluating Zylix's central-brain architecture; understanding what's Zig vs. what's native-shell code |
| `references/knots-gpu-spirv-immediate-mode.md` | Evaluating or studying Knots's build-time SPIR-V shader pipeline |
| `references/theming-fonts-and-ecosystem-landscape.md` | Theming/dark-mode/font-loading questions; zig-webui, zgui, or zigistry.dev questions; monthly re-verification steps |

See also `gui-frameworks-rust-lang` (sibling skill) for the equivalent decision when the
language choice itself is still open, or for how a more mature ecosystem (Tauri/Slint/Iced/
egui) handles the same immediate-vs-retained trade-off with far less version churn.
