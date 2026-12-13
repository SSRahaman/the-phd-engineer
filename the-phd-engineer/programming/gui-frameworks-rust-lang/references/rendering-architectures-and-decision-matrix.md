# Rendering architectures and the full decision matrix

Contents: [The four architectures](#the-four-rendering-architectures) ·
[Full decision matrix — all nine frameworks](#full-decision-matrix--all-nine-frameworks) ·
[Binary size and memory, in depth](#binary-size-and-memory-in-depth) ·
[Web-dev talent reuse](#web-dev-talent-reuse) ·
[Native look-and-feel](#native-look-and-feel) ·
[Learning curve](#learning-curve) ·
[Cross-platform reach: desktop, mobile, web](#cross-platform-reach-desktop-mobile-web) ·
[A decision tree](#a-decision-tree) ·
[Pitfalls of the matrix itself](#pitfalls-of-the-matrix-itself)

## The four rendering architectures

Every trade-off in the SKILL.md decision matrix is a *consequence* of one of four
architectural choices. Understanding the mechanism, not just the label, is what lets you
predict how a framework will behave in a situation the marketing page doesn't cover.

### 1. Webview-hosted (Tauri)

Tauri does not contain a layout engine, a text shaper, or a rasterizer. It ships **zero**
rendering code. Instead, the Rust "Core" process opens a native OS webview component —
WebView2 (Chromium-based, Windows), WKWebView (Safari's engine, macOS/iOS), or WebKitGTK
(Linux) — and hands it your HTML/CSS/JS. The webview does 100% of the actual rendering
using an engine that has had two decades of investment poured into it. Rust's job is
everything *outside* the UI: filesystem access, OS integration, business logic, and a
message-passing IPC bridge (`invoke()` on the JS side, `#[tauri::command]` on the Rust
side) that the webview calls into. This is why Tauri is the odd one out in this list —
comparing it to Slint/Iced/egui is really comparing "a Rust backend for a web frontend" to
"a Rust-native UI toolkit." The engineering trade-offs follow directly: you get every CSS
framework, every JS charting library, and every web developer's existing skill for free,
but you pay with a second process per window and an IPC hop for anything that needs Rust.

### 2. Retained-mode (Slint, Iced, Xilem/Masonry, Dioxus's webview-based desktop target)

A retained-mode framework builds a tree of UI objects once and keeps it alive in memory.
State changes don't rebuild the tree from scratch — they **mutate** the existing tree (or
diff a new lightweight description against it and patch only what changed), and only the
changed regions get re-laid-out and re-painted. This is the same family GTK, Qt, WPF, and
the DOM itself belong to. Three genuinely different sub-strategies live under this label,
and conflating them is the most common mistake when comparing frameworks:

- **Compiled DSL → generated Rust (Slint).** You write UI in a separate `.slint` file. A
  build-time compiler (invoked from `build.rs` via the `slint-build` crate, or loaded
  dynamically at runtime via `slint-interpreter`) turns that DSL into either generated Rust
  structs/code or an interpreted scene graph. The tree Slint retains is generated code, not
  something you hand-assemble in Rust.
- **Elm Architecture / unidirectional data flow (Iced).** You own one `State` struct.
  User interaction produces a `Message` value. A single `update(&mut self, message)`
  function is the *only* place state changes. A `view(&self) -> Element` function
  describes what the UI *should* look like as a fresh, cheap-to-construct description;
  iced's runtime diffs that description against its actual retained widget tree and
  patches it. You never mutate widgets directly — you describe, and the framework applies.
- **Reactive view diffing over a widget toolkit (Xilem over Masonry).** Conceptually
  close to Iced/React/SwiftUI: a `View` tree, rebuilt cheaply from state on each update,
  which xilem_core diffs against the *previous* view tree to compute a minimal patch, then
  applies that patch to Masonry's actual retained widget tree. Masonry itself is a
  lower-level toolkit — it doesn't know or care that a reactive layer sits above it, the
  same way Iced's widget tree doesn't know about `Message`.

### 3. Immediate mode (egui)

No retained tree exists at all. Every frame, your code calls functions like
`ui.button("Save")` which *simultaneously* (a) declare that a button should appear there,
(b) check whether it was clicked *this frame*, and (c) emit draw commands for it — all in
one call, discarded and rebuilt from scratch 60-144 times a second. There is structurally
no way for "UI" and "state" to disagree, because the UI **is** a pure function of state,
recomputed continuously. The cost is that UI code and business logic are the same code by
construction — full architectural treatment, including the multi-pass layout trick that
avoids first-frame jitter, is out of scope here; see `egui-immediate-gui-rust-lang`.

### 4. Hybrid GPU-native (GPUI, Dioxus Native)

Neither a browser engine nor a thin wrapper over an existing native toolkit — these paint
their own retained scene directly to the GPU via `wgpu`/Vello (Dioxus Native's Blitz
engine) or a custom per-platform backend (GPUI: Metal on macOS, DirectX 11 on Windows).
The goal is webview-level visual flexibility (arbitrary CSS-like styling, smooth
animation) without a webview's process/IPC overhead. GPUI additionally blends in
immediate-mode ergonomics at the leaf-element level (see
`references/emerging-contenders-dioxus-gpui-xilem-freya.md`), which is why its own docs
call it "hybrid immediate and retained."

## Full decision matrix — all nine frameworks

Legend: ✓ solid/official · ~ partial/experimental/community · ✗ not supported.

| Framework | Architecture | Binary footprint | Process model | Web talent reuse | Mobile | Web/wasm |
|---|---|---|---|---|---|---|
| **Tauri 2** | Webview | Smallest download (no bundled browser) | Core + 1 webview process/window | ✓✓✓ (it *is* web) | ✓ stable API, catching up on plugin parity | ✗ (targets a shell, not a browser tab) |
| **Slint** | Compiled DSL, retained | Small-medium, scales with renderer | Single process | ✗ (own DSL) | ~ Android via `android-activity`; iOS Rust-only | ✓ via Winit backend + wasm interpreter |
| **Iced** | Elm architecture, retained | Medium (wgpu/tiny-skia statically linked) | Single process | ✗ (Rust-only) | ✗ official; ~ community NativeActivity hacks | ~ explicitly "very experimental" upstream |
| **egui** | Immediate | Smallest self-contained binary | Single process | ✗ (Rust-only) | ✓ via `eframe` | ✓✓✓ first-class, same code natively and in-browser |
| **Dioxus** | VDOM diffing → 5 renderer targets | Varies by target (webview target ≈ Tauri-like; Dioxus Native avoids webview) | Depends on target | ✓ via RSX's HTML/CSS-like model, no runtime web | ✓ webview-based mobile target | ✓✓ first-class (the framework's origin target) |
| **GPUI** | Hybrid immediate+retained, GPU-native | Small (no webview, no DSL runtime) | Single process | ✗ (Rust-only, Tailwind-*styled* API, not real CSS) | ✗ | ~ early wasm32 work merged 2026-02, not production |
| **Xilem/Masonry** | Reactive view diffing over retained widgets | Small-medium (Vello statically linked) | Single process | ✗ (Rust-only) | ✗ | ~ experimental web backend exists, being rewritten |
| **Freya** | Own reactive core (post-0.4) + retained, Skia | Small-medium (Skia statically linked) | Single process | ✗ (Rust-only) | unconfirmed — verify current docs | ✗ explicitly non-web by design |

This table intentionally omits precise MB/MHz numbers for anything but Tauri, because only
Tauri-vs-Electron has multiple independently reproduced public benchmarks; see below for
why the rest should be measured on *your* app rather than trusted from a table.

## Binary size and memory, in depth

The one comparison with real public benchmark data is Tauri vs. Electron, because both are
webview-shaped and the difference is structural (bundled Chromium+Node.js vs. none):
directionally, a "hello world" Tauri app lands around **2-3 MB** vs. Electron's
**60-85 MB**, and idle memory around **30-40 MB** vs. Electron's **150-300 MB** — roughly a
20-25x size reduction and 4-7x memory reduction. Treat these as **directional, not
current-exact** — the public benchmarks in circulation were run against specific Electron
versions and have not been uniformly re-run against the latest release of either project,
and your actual numbers depend heavily on what your frontend does.

For the native-Rust frameworks (Slint, Iced, egui, GPUI, Xilem/Masonry, Freya), binary size
is dominated by **which renderer you statically link**, not by the UI framework's own code:

- **Software rasterizers** (Slint's software renderer, `tiny-skia`) add the least — no GPU
  driver interop code, pure CPU pixel-pushing, but slower for complex scenes.
- **FemtoVG** (Slint's default) sits in the middle — a real GPU-accelerated 2D vector
  renderer, lighter than Skia.
- **Skia** (Slint's `renderer-skia` feature, Freya's only renderer) is the heaviest — it's
  the same rendering engine Chrome and Android use, full-featured but a multi-megabyte
  static dependency with a nontrivial build (it vendors a large C++ codebase).
- **wgpu + Vello** (Iced's default, Xilem/Masonry, Dioxus Native) sits between FemtoVG and
  Skia in practice — `wgpu` itself is a moderate dependency, and Vello adds a real but
  smaller GPU compute-shader-based vector pipeline on top.

Whatever the renderer, `strip = true`, `lto = "fat"`, and `panic = "abort"` in
`[profile.release]` typically shave 20-40% off any of these native binaries — the
differences *between* frameworks are usually smaller than the difference between a
default `cargo build --release` and a properly tuned release profile of the *same*
framework. Always compare frameworks with equivalent release-profile tuning, or the
comparison is measuring your Cargo.toml, not the framework.

Memory follows a similar pattern to size but adds a **process-count** multiplier: Tauri and
(when it uses a webview) Dioxus's desktop target pay for a full webview process per open
window on top of the Rust process; every other framework in this list runs one process for
the whole app regardless of window count.

## Web-dev talent reuse

This axis is close to binary: either the UI is literally written in HTML/CSS/JS/TS with a
real DOM (Tauri, and Dioxus's web/webview-desktop targets, which render actual HTML), or
it isn't. Dioxus's RSX macro is deliberately HTML/CSS-*shaped* ("designed to look and feel
like a blend between HTML and SwiftUI") to lower the learning curve for web developers,
but it is still Rust code compiled to a native VDOM diff — CSS knowledge transfers, a
literal HTML/CSS/JS *codebase* does not, except on Dioxus's actual web/webview targets
where real CSS is used. GPUI's element-styling API is intentionally Tailwind-CSS-*flavored*
(utility methods that read like Tailwind classes) for the same "lower the learning curve"
reason, but again: syntax familiarity, not CSS itself, not a DOM, and not transferable web
tooling (browser devtools, existing component libraries).

## Native look-and-feel

None of these frameworks except Tauri renders real OS-native widgets by default (Slint's
Qt backend is the one true exception — it renders via actual Qt widgets when that backend
is selected, at the cost of requiring Qt installed). Everything else custom-draws every
pixel, which buys perfect visual consistency across platforms at the cost of never being
pixel-identical to the OS's native controls:

- Tauri's UI is whatever your CSS says — closer to "a web app" than "a native app" unless
  you deliberately hand-build a native-mimicking theme (fonts, spacing, platform
  conventions) yourself.
- Slint ships built-in **Cupertino** (iOS/macOS-like), **Material** (Android-like), and
  **Fluent** (Windows-like) style presets that approximate native look without being an
  actual native widget — good enough for most business apps, distinguishable from real
  native by a careful eye.
- Iced, egui, GPUI, Xilem/Masonry, and Freya are all custom-drawn with no built-in
  OS-mimicking theme preset as of this writing — you get a consistent, framework-flavored
  look everywhere, and "native-looking" is a design exercise you do yourself if you want it.

## Learning curve

Ranking these from "a working web developer can start today" to "budget real ramp-up time":

1. **Tauri** — if you know any modern web frontend stack, the only new concept is the
   Rust↔JS IPC boundary and the capabilities/permissions model.
2. **Dioxus** — RSX reads like JSX; React experience transfers directly to the mental
   model (components, hooks/signals, one-way data flow), even though it compiles to
   native Rust.
3. **egui** — the API is just function calls returning bools/responses; you can build a
   working tool in an afternoon. The curve shows up later, as coupling between UI and
   state accumulates without an architecture to constrain it.
4. **Slint** — straightforward *if* you're comfortable learning a small new DSL and
   wiring a `build.rs`; friction shows up at the Rust↔`.slint` property/callback boundary.
5. **Iced** — the Elm Architecture (`Message`, `update`, `view`, `Task`) is a real,
   different mental model from imperative or OOP UI code; developers coming from
   React/Elm/SwiftUI acclimate fast, developers coming from Qt/WinForms/GTK slower.
6. **GPUI / Xilem-Masonry** — on top of a real architectural learning curve, both are
   pre-1.0 with sparse, fast-changing documentation; expect to read source and examples,
   not a stable book.

## Cross-platform reach: desktop, mobile, web

- **Broadest reach from one codebase today: Dioxus** — web (wasm, first-class), desktop
  (webview *or* Dioxus Native), mobile (webview-based iOS/Android), and server-rendered
  LiveView, all from one component model.
- **Best pure-web story: egui** — `eframe` runs identical code natively and compiled to
  wasm in-browser with no architectural compromise; this is closer to "web is a first-class
  target" than any other framework here except Dioxus.
- **Best embedded/MCU story: Slint** — the only framework in this list built to run with no
  operating system at all (sub-300 KiB RAM, ARM Cortex-M/ESP32/STM32 targets via the
  software renderer), a use case none of the others address.
- **Best mobile-from-desktop-code story: Tauri** — a stable 2.0 mobile API, though desktop
  plugin parity is still catching up as of this writing.
- **Weakest mobile/web stories: Iced, GPUI, Xilem/Masonry, Freya** — all desktop-first;
  mobile and web support ranges from nonexistent to early/experimental. If mobile or web
  is a near-term requirement, don't bet on these without a documented, working example in
  hand first — "the architecture doesn't prevent it" is not the same as "it's supported."

## A decision tree

Work through these in order; stop at the first "yes."

1. **Is most of your app's value already a web frontend, or is your team primarily web
   developers?** → **Tauri**. If you additionally want to avoid a webview specifically
   (smaller footprint, one process), evaluate **Dioxus Native** as an emerging alternative,
   but expect more rough edges since it shipped in 0.7 (2026).
2. **Are you targeting a microcontroller or another `no_std`/no-OS environment?** →
   **Slint** (software renderer). Nothing else here runs there at all.
3. **Do you want the UI defined in a format a non-Rust-developer (or a design tool) could
   plausibly touch, separate from business logic?** → **Slint** (`.slint` DSL) or
   **Tauri** (HTML/CSS, but couples you back to a webview).
4. **Do you want the smallest possible single native binary, are OK with UI code and
   application logic being tightly coupled, and are building a tool rather than a
   flagship product (dev tool, internal tool, debug overlay)?** → **egui**. (Full
   depth: `egui-immediate-gui-rust-lang`.)
5. **Do you want a type-safe, testable, pure-Rust architecture with a real production
   track record, and you're fine with — or want to learn — message-passing UI design?**
   → **Iced**.
6. **Do you need web + desktop + mobile + server from one codebase and can tolerate a
   framework that ships breaking changes across minor versions?** → **Dioxus**.
7. **Are you building something with GPUI-shaped requirements (a code-editor-class,
   extremely performance-sensitive tool) and willing to vendor a pre-1.0, sparsely
   documented framework maintained primarily for one company's own product?** → **GPUI**,
   eyes open.
8. **Do you want to bet early on a from-scratch reactive architecture backed by a team
   with a strong track record in 2D graphics/text (Vello, Parley, AccessKit), and are
   comfortable with explicitly pre-alpha software?** → **Xilem/Masonry**, as a watch-and-
   prototype choice, not (yet) a production default.
9. **Want a lightweight, webview-free, Skia-based native UI and don't need Dioxus's
   virtual-DOM machinery?** → **Freya** — but note its reactive core was rewritten from
   scratch in 0.4 (2026-07), so re-evaluate even if you looked at it before that release.

## Pitfalls of the matrix itself

- **Don't average axes.** A framework that "wins" on four axes and loses badly on the one
  axis your project actually depends on (e.g., Iced scoring well generally but having no
  official mobile story for a mobile-first product) is still the wrong choice. Weight the
  axes by what your project actually needs, don't just count checkmarks.
- **"Supports X" is not "X is production-ready."** Several entries above are marked ~
  (partial/experimental) for a reason — a GitHub example compiling is not the same bar as
  a documented, maintained, versioned platform target.
- **Binary size and memory numbers age fast and depend on your build config.** Re-run
  `cargo build --release` with `strip`/`lto` set, on the actual dependency set your app
  uses, before quoting a number to a stakeholder — see
  [Binary size and memory, in depth](#binary-size-and-memory-in-depth) above.
- **Pre-1.0 status is not a permanent disqualifier, but it is a real cost.** GPUI ships
  inside a widely-used, actively developed editor (Zed) despite pre-1.0 status on
  crates.io — maturity-of-product and stability-of-API-surface are different questions;
  answer both before committing.
- **License terms are part of the architecture decision, not an afterthought.** Slint's
  three-tier license (royalty-free-with-attribution / GPLv3 / commercial) can change which
  option is cheapest depending on whether you can accept the attribution requirement — read
  `references/slint-declarative-dsl.md`'s licensing section before assuming "open source
  toolkit" means "no strings attached."
