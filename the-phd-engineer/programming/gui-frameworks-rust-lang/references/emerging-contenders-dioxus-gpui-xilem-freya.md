# Emerging contenders — Dioxus, GPUI, Xilem/Masonry, and Freya

Contents: [Why these are grouped together](#why-these-are-grouped-together) ·
[Dioxus](#dioxus) · [GPUI](#gpui) · [Xilem and Masonry](#xilem-and-masonry) ·
[Freya](#freya) · [Other names you'll hear](#other-names-youll-hear) ·
[When to bet on a pre-1.0 framework](#when-to-bet-on-a-pre-10-framework) ·
[Pitfalls](#pitfalls)

## Why these are grouped together

Tauri, Slint, and Iced (the other three references in this skill) are boring in the best
sense — stable APIs, multi-year track records, real shipping products beyond their own
maintainers' use. The four frameworks here are architecturally interesting and moving
fast, but each carries a real cost that the four anchors mostly don't: a pre-1.0 API, thin
documentation, or a framework that just rewrote a core piece of itself. None of that makes
them wrong choices — GPUI ships inside a widely-used editor today — but it changes the
question from "which is better" to "which risk profile matches your project."

## Dioxus

**Version:** latest stable **0.7.9** (2026-05-08); **0.8.0-alpha.0** in progress
(2026-05-19) with further breaking changes expected. **Architecture:** a virtual-DOM-
diffing model directly modeled on React — components are functions returning `Element`,
state lives in reactive `Signal`s, and RSX (a JSX-like macro, "designed to look and feel
like a blend between HTML and SwiftUI") describes the tree. What sets Dioxus apart from
every other framework in this skill is that the *same* component code targets five
different renderers:

| Target | Renderer | Notes |
|---|---|---|
| Web | Compiles to `wasm`, renders real DOM | First-class, Dioxus's original target |
| Desktop (webview) | System webview via Tao/Wry (the same libraries Tauri uses) | The traditional desktop path |
| **Dioxus Native** (new in 0.7) | **Blitz** (a modular HTML/CSS layout/rendering engine) + **Vello** + `wgpu` — no webview at all | Paints directly to the GPU; Dioxus's own team describes Blitz as "not yet recommended for production" as of its introduction |
| Mobile | Webview-based, iOS/Android | Shares the desktop webview approach |
| LiveView | Server-rendered; a thin client interprets diffs pushed over a WebSocket | For server-driven UI without shipping a client bundle |

A minimal component, using the confirmed current signal syntax:

```rust
use dioxus::prelude::*;

fn main() {
    dioxus::launch(App);
}

#[component]
fn App() -> Element {
    let mut count = use_signal(|| 0);

    rsx! {
        div {
            h1 { "Count: {count}" }
            button { onclick: move |_| count += 1, "+1" }
            button { onclick: move |_| count -= 1, "-1" }
        }
    }
}
```

```bash
cargo install dioxus-cli
dx new my-app && cd my-app
dx serve                       # defaults to the web target with hot reload
dx serve --platform desktop    # webview desktop target
# Dioxus Native is a very recent (0.7) addition — check `dx serve --help` on your
# installed CLI for the current exact flag/target name before relying on it.
```

Dioxus wins when you need the **broadest platform spread from one codebase** — genuinely
web + desktop + mobile + server from one component tree, which nothing else here matches —
and can budget migration time for a project that ships breaking changes across minor/major
versions on a fast cadence (0.7 → 0.8-alpha within months).

## GPUI

**Version:** `gpui` on crates.io is at **0.2.2** (2025-10-22), but most real consumers —
including Zed itself — track the git `main` branch directly rather than the crates.io
release, since the published-crate cadence lags active development; verify which you
actually want before pinning a version. **Status:** pre-1.0, and its own documentation
states breaking changes between versions are routine. **What it is:** "a hybrid immediate
and retained mode, GPU accelerated, UI framework for Rust," built by Zed Industries for —
and largely still primarily documented via — the **Zed** code editor, which reached its
own **1.0** release on **2026-04-29**. Zed's Windows port reached stable in October 2025
using **DirectX 11** for rendering and DirectWrite for text; macOS uses **Metal**;
Linux/FreeBSD render through Wayland or X11. Rendering is per-platform-native rather than
going through `wgpu`, which is architecturally distinct from every other framework in this
collection. An early `wasm32-unknown-unknown` web target landed in GPUI's codebase in
February 2026, but is not a production-ready web story yet.

Architecturally, GPUI layers three levels: an **Entity**-based state system (roughly:
reactive cells that notify dependents on change) at the bottom, **Views** (entities that
implement a `Render` trait to build an element tree, styled with a Tailwind-CSS-*flavored*
utility API) in the middle, and low-level **Elements** for fully custom rendering at the
top. A sketch mirroring the shape of GPUI's own `examples/hello_world.rs` (illustrative —
GPUI is pre-1.0 and its exact entry-point API shifts between versions; check
`crates/gpui/examples` in `zed-industries/zed` for the current exact code):

```rust
use gpui::{App, Application, Bounds, Context, Window, WindowBounds, WindowOptions,
           div, prelude::*, px, rgb, size};

struct HelloWorld {
    text: String,
}

impl Render for HelloWorld {
    fn render(&mut self, _window: &mut Window, _cx: &mut Context<Self>) -> impl IntoElement {
        div()
            .flex()
            .flex_col()
            .size(px(500.0))
            .bg(rgb(0x505050))
            .child(format!("Hello, {}!", &self.text))
    }
}

fn main() {
    Application::new().run(|cx: &mut App| {
        let bounds = Bounds::centered(None, size(px(500.0), px(500.0)), cx);
        cx.open_window(
            WindowOptions {
                window_bounds: Some(WindowBounds::Windowed(bounds)),
                ..Default::default()
            },
            |_, cx| cx.new(|_| HelloWorld { text: "World".into() }),
        )
        .unwrap();
    });
}
```

GPUI wins when your project is genuinely GPUI-shaped: an extremely performance-sensitive,
editor-or-IDE-class native tool, where you're willing to vendor a pre-1.0 dependency
maintained primarily for one company's own flagship product and read source code in place
of documentation.

## Xilem and Masonry

**Version:** `masonry` **0.4.0** (2025-10-29). **MSRV 1.92.** **Status:** Linebender
describes the stack explicitly as **pre-alpha/experimental**. **Architecture:** Xilem is a
reactive `View` layer, closely inspired by SwiftUI/React/Elm, that diffs a cheaply-rebuilt
view tree and patches the result onto **Masonry**'s retained widget tree — Masonry is the
lower-level toolkit (event handling, layout, accessibility passes over a widget tree) and
is usable on its own if you want to build a different high-level API over it, the same
relationship Iced's `Message`/`update`/`view` layer has to its own internal widget tree.
The rendering stack underneath is notable for its provenance: **Vello** (GPU vector
graphics via `wgpu`), **Parley** and **Fontique** (text layout and font enumeration), and
**AccessKit** (accessibility) are all Linebender projects with real adoption *outside*
Xilem too (Vello, in particular, is also what powers Dioxus Native's rendering) —
windowing is handled by `winit`. Linebender's own guidance: "if you're not sure what to
use between Xilem and Masonry, you probably want Xilem" (the full framework, not the
lower-level toolkit).

The shape of a Xilem app (conceptual — Xilem is explicitly pre-alpha and its exact widget/
view function names are actively in flux; treat this as illustrating the architecture, not
as copy-pasteable code, and check `linebender/xilem`'s own `examples/` directory for the
current API before writing real code against it):

```rust
// Illustrative only — verify current names/signatures against linebender/xilem examples.
struct Counter {
    count: i32,
}

fn app_logic(data: &mut Counter) -> impl xilem::WidgetView<Counter> {
    // A reactive view tree: a vertical flex container with a label and a button,
    // rebuilt cheaply from `data` on every update and diffed onto Masonry's
    // retained widget tree by xilem_core.
    // (exact view-constructor names — flex_col/button/label or similar — are
    // still moving; check the repo's examples/ directory for the current API)
}
```

Xilem/Masonry is a "watch and prototype" choice today, not a production default — bet on
it early if you specifically want to align with the team behind Vello/Parley/AccessKit and
can tolerate genuinely pre-alpha software.

## Freya

**Version 0.4.0** (2026-07-16) is a **major architectural break**: Freya 0.1-0.3 were
built directly on Dioxus's core crates (reusing its virtual-DOM/signal machinery); as of
**0.4, Freya no longer depends on Dioxus at all** — it ships its own reactive/component
core, built from scratch, "partially inspired by Dioxus but yet with lots of differences,"
plus its own layout engine, **Torin**. Rendering is **Skia**-based throughout (via
`skia-safe`), and Freya explicitly bills itself as a **non-web** GUI library — there is no
browser/wasm target, by design, unlike every other framework in this reference. State
management uses a `use_state()` hook (confirmed from Freya's own homepage example); beyond
that, treat exact component/macro syntax as something to verify fresh against
`freyaui.dev`'s current docs rather than trust a pre-0.4 tutorial, given how much changed
in the rewrite. Freya ships a fairly rich built-in component set for a framework this young
(Button, Switch, Slider, VirtualScrollView, Calendar, ColorPicker, plus animations, rich
text editing, a syntax-highlighting code editor widget, routing, and terminal emulation via
PTY), which is unusually broad for a pre-1.0 project and worth a look if Slint's licensing
or Iced's message-passing model aren't a fit but you still want a lightweight, webview-free
native UI.

## Other names you'll hear

Two more Rust-ecosystem options exist outside this skill's scope but are worth knowing by
name: **floem** (a reactive framework by the author of the Lapce editor, conceptually
similar to Xilem/SwiftUI-style reactivity, built on its own renderer) and **relm4**
(idiomatic Rust bindings over **GTK4** via `gtk4-rs`, for teams that specifically want
real GTK-native widgets and are fine with the GTK dependency and its own theming/
packaging story). Neither gets a deep dive here — if either becomes a serious candidate
for your project, evaluate it with the same decision-matrix axes from
`references/rendering-architectures-and-decision-matrix.md`.

## When to bet on a pre-1.0 framework

Ask, in order:

1. **Is the maintainer shipping a real product on it?** GPUI inside Zed 1.0 is a strong
   signal; a framework with only toy examples and no dogfooding is a weaker bet.
2. **Can you pin and control your own upgrade cadence** (an exact version, or a vendored
   git commit) rather than floating on `main` and discovering breakage in CI?
3. **Is your team's tolerance for "the source code is the documentation" realistic** given
   your team size and deadline?
4. **Is the timeline long enough to absorb breaking changes** — a weekend prototype can
   ride out API churn a six-month contracted delivery cannot?
5. **Would one of the four boring anchors (Tauri/Slint/Iced/egui) actually satisfy the
   requirements?** If yes, reaching for a pre-1.0 framework needs a specific, articulable
   reason (platform reach, GPU-native performance, betting on a team) — not novelty alone.

## Pitfalls

- **crates.io version numbers can be misleading for pre-1.0 frameworks.** GPUI's published
  crate lags its actual development; pin a git commit if you depend on it, and treat
  `cargo update` as something to review, not something to run blindly.
- **Dioxus's fast release cadence means real migration cost.** 0.7 → 0.8-alpha shipped
  within months of 0.7's own final release — budget time each upgrade cycle and read the
  migration notes before bumping the version.
- **A framework "rewriting its core" (Freya 0.4 dropping Dioxus) can be as big a
  compatibility break as switching frameworks entirely**, while keeping the same package
  name. If your knowledge of a pre-1.0 framework is more than a couple of months old,
  re-verify before writing code against it, not just before upgrading.
- **"It compiles and runs the demo" is not "it's documented and supported."** This is
  most acute for GPUI and Xilem/Masonry, where the primary documentation for large swaths
  of the API is the source tree itself, not a stable book or reference site.
- **Don't let architectural novelty substitute for a requirements check.** Every framework
  in this reference is genuinely interesting; only some of them are the right choice for
  a given project's actual constraints — run the decision tree in
  `references/rendering-architectures-and-decision-matrix.md` before committing.
