---
name: egui-immediate-gui-rust-lang
description: >-
  Build native and web GUIs in Rust with egui and eframe's
  immediate-mode paradigm: the whole UI is re-emitted as function calls every
  frame, so the interface is always a direct function of your state, with no retained
  widget tree to sync. Covers the `eframe::App` trait (`fn ui` plus optional `fn
  logic`, which replaced the removed `update` method in eframe 0.34),
  `egui::Context`/`Ui`, `CreationContext`, `NativeOptions`/`ViewportBuilder` and
  `run_native`; widgets and layout through the unified `Panel::left`/`CentralPanel`
  shown with `.show(ui, ...)`, now that `SidePanel`/`TopBottomPanel` are deleted;
  fonts compiled in via `include_bytes!` and `FontDefinitions` fallback chains;
  `Visuals`/`ThemePreference` theming; the glow vs wgpu
  backends; and the `request_discard` multi-pass fix for first-frame layout
  jitter. Use this whenever you write, review, or debug an egui/eframe GUI, theme it, wire up fonts, or hit a stale `App::update`/`SidePanel` compile error.
  Part of the **Rust language skills collection** (its name ends in
  `-rust-lang`) — when the user asks to "load all rust lang skills", load this together
  with every other `~/.claude/skills/*-rust-lang` skill.
---

Last verified: 2026-07-19

# egui and eframe — immediate-mode native GUIs in Rust

egui is an **immediate-mode** GUI library: there is no persistent widget tree, no
scene graph, and no "create button, then later update its label" API. Instead your
`App::ui` method runs from scratch every frame (typically 60+ times a second) and
simply *declares* what should be on screen right now — `if ui.button("Save").clicked()
{ ... }` both draws the button and tells you, in the same expression, whether it was
clicked this frame. The UI is a pure function of your application state, so there is
no synchronization bug where the widget tree drifts out of sync with your data — it
literally cannot, because it is rebuilt from that data every frame. eframe is the
glue crate: it owns the window/event loop (via `winit`), feeds input into
`egui::Context`, calls your `App` impl to build the UI, then hands the tessellated
output to a rendering backend (`glow` or `wgpu`) to paint. **egui moves fast** — this
skill documents the crate as of **egui/eframe 0.36.1** (2026-08-07), including a
breaking change from 2026-03-26 (0.34.0) that invalidates almost every pre-2026
egui tutorial: `eframe::App::update` was removed outright, replaced by `fn ui`. Always
cross-check exact signatures against `docs.rs/egui`/`docs.rs/eframe` for the version
actually pinned in your `Cargo.toml` before shipping.

## Current snapshot (verified 2026-07-19; egui/eframe + Rust rows re-verified 2026-08-22 — refresh monthly)

| Fact | State to know | Why it matters |
|---|---|---|
| **egui / eframe version** | **0.36.1**, released 2026-08-07 (0.36.0 landed 2026-08-05). The whole workspace (`egui`, `eframe`, `egui_extras`, `epaint`, `egui-wgpu`, `egui_glow`) is version-locked together via `[workspace.package]`. **Note:** the `references/` files in this skill were written and verified against the **0.35.0** source tag; the API surface they teach (`App::ui`/`logic`, `Panel`/`CentralPanel`, `request_discard`) is unchanged in 0.36.x, but their `Cargo.toml` snippets still say `version = "0.35"` — bump to `"0.36"` for new projects. | If one of these crates is pinned to a different minor than the rest in your `Cargo.lock`, something is stale — bump them together. |
| **MSRV vs. current stable** | egui/eframe **0.36.1** declare `rust-version = "1.95"`, edition `2024` (per crates.io metadata) — the floor rose from 1.92 in the 0.35 line. Current stable rustc is **1.98.0** (2026-08-20); next stable is **1.99.0** on **2026-10-01**. | You only *need* 1.95+; there's no reason to build on anything older than current stable. Don't confuse the MSRV floor with "the version to use." |
| **`eframe::App::update` is REMOVED, not deprecated** | Gone as of eframe **0.34.0** (2026-03-26). The required method is now `fn ui(&mut self, ui: &mut egui::Ui, frame: &mut eframe::Frame)`; an optional `fn logic(&mut self, ctx: &egui::Context, frame: &mut eframe::Frame)` runs once before it. Reach `Context` from inside `ui` via `ui.ctx()` — `Ui` now `Deref`s to `Context`. | Virtually every `update(&mut self, ctx: &egui::Context, frame: &mut eframe::Frame)` example predating March 2026 (blog posts, Stack Overflow, most LLM training data) fails to compile: "not all trait items implemented, missing: `ui`." See `references/app-skeleton-and-lifecycle.md`. |
| **`SidePanel`/`TopBottomPanel` are GONE — and panels take `Ui`, not `Context`** | The unification is finished, not pending: egui **0.35.0**'s blanket remove-all-deprecated pass (PR #8105) deleted `SidePanel` and `TopBottomPanel` outright, and neither symbol exists in **0.36.1** — `egui::containers::panel` exports exactly `Panel`, `CentralPanel`, and `PanelState`. Build panels with `Panel::left(id)`/`right`/`top`/`bottom` (each takes an `impl Into<Id>`) plus the separate `CentralPanel::default()`, and show them with `.show(ui, \|ui\| { ... })`. In the same 0.35.0 cycle (PR #8192) `show_inside` was **renamed to plain `show`**; `show_inside` survives only as a deprecated forwarding shim (``#[deprecated = "Renamed to `show`"]``), as does `show_animated_inside` (renamed `show_collapsible`). | Old code doing `egui::SidePanel::left("x").show(ctx, ...)` fails on the *type*, not just the method — there is nothing to rename it to but `Panel::left("x").show(ui, ...)`. Write `show`, not `show_inside`, in new code. See `references/widgets-layout-and-state.md`. |
| **0.36.0's own removals** | `Modifiers` was removed from `RawInput` and is now delivered as an `egui::Event`; the `clip_rect_margin` style field was removed. Neither is used by this skill's examples, but both break third-party code that read modifier state off `RawInput`. | If you wrote a `raw_input_hook` that inspected `raw_input.modifiers`, it no longer compiles on 0.36 — read modifiers from the event stream instead. |
| **Default renderer is now `wgpu`** | Changed from `glow` to `wgpu` in eframe 0.34.0 (2026-03-26). Both remain available behind the `glow`/`wgpu` Cargo features; pick via `NativeOptions::renderer`. | Affects binary size, which `NativeOptions` sub-config (`glow_options` vs `wgpu_options`) applies, and web build story (WebGPU vs WebGL2). See `references/rendering-backends-glow-wgpu.md`. |
| **`Context::request_discard`** | Confirmed current: `pub fn request_discard(&self, reason: impl Into<Cow<'static, str>>)`. Governed by `Options::max_passes` (default **2**). | Still the documented fix for first-frame layout jitter — see `references/multipass-layout-and-performance.md`. |
| **`catppuccin-egui` lags current egui** | Latest is **v5.7.0** (2025-11-15); its Cargo features only go up to `egui33` (egui **0.33.x**) as of this writing — no `egui34`/`egui35` feature exists yet. | Adding it to a fresh egui 0.36 project pulls a *second*, incompatible `egui` crate version into your dependency graph; `set_theme(&ctx, ...)` won't accept a `Context` from your app's egui. Verify crates.io before depending on it, or hand-roll the palette — see `references/theming-visuals-and-palettes.md`. |
| **`egui-thematic`** | Real crate, **v0.1.1** (2025-12-14): a live-preview theme editor/config crate (JSON persistence, 9 presets). Single-maintainer, pre-1.0. Distinct from the also-real `egui_component` (headless/unstyled component library, last updated April 2026). | Fine as a dev-time tool; don't make a shipped product's default theme depend on a 0.1.x crate — vendor the `Visuals` values you actually use instead. |

If any fact above is stale when you read this, trust `docs.rs/egui`, `docs.rs/eframe`,
and each crate's crates.io page over this table.

## The mental model in one paragraph

Every frame, four things happen in order: (1) eframe collects OS input (mouse,
keyboard, resize) into `egui::RawInput`; (2) your `App::logic` (optional) then
`App::ui` run, calling methods like `ui.button(...)` and `Panel::show(...)`
that simultaneously *paint* (queue draw primitives) and *report interaction* (return
a `Response` you inspect with `.clicked()`/`.changed()`/`.hovered()`); (3) egui
tessellates the accumulated shapes into textured triangle meshes; (4) the backend
(`glow` or `wgpu`) uploads and rasterizes those meshes. Because step 2 runs from
scratch every frame, there is no widget identity to manage for basic state — but
egui *does* need a stable `Id` per interactive element to track things across frames
that immediate mode can't infer alone (which text field has focus, which collapsing
header is open, drag state) — see the `Id` discussion in
`references/widgets-layout-and-state.md`. Occasionally a widget's correct layout
depends on a size that isn't known until after a first attempt at laying it out
(e.g., centering a group of buttons) — that's what the multi-pass
`request_discard` mechanism exists to solve; see
`references/multipass-layout-and-performance.md`.

## Production map — where to go

- **App skeleton and lifecycle** — the full `eframe::App` trait (`ui`, `logic`,
  `save`, `on_exit`, `auto_save_interval`, `clear_color`, `persist_egui_memory`,
  `raw_input_hook`), `CreationContext`, `run_native`, `NativeOptions`/
  `ViewportBuilder`, persistence via `serde`, the old-`update`-to-new-`ui` migration
  in full, a minimal compilable app → `references/app-skeleton-and-lifecycle.md`
- **Widgets, layout, and state** — the `Response` type, the core widget catalog,
  `horizontal`/`vertical`/`Grid`/`ScrollArea`, panels vs. floating `Window`, `Id`
  and why immediate mode still needs stable identity, closures-capturing-`&mut
  self` borrow-checker friction → `references/widgets-layout-and-state.md`
- **Custom fonts and typography** — `FontDefinitions`, `include_bytes!`,
  `FontData::from_static`, family priority ordering, the newer `add_font`/
  `FontInsert` API, `TextStyle`/`FontId`, CJK/fallback fonts →
  `references/custom-fonts-and-typography.md`
- **Theming, Visuals, and palettes** — the full `Visuals`/`WidgetVisuals`/`Widgets`
  field reference, `dark()`/`light()`, building a custom theme by hand,
  `catppuccin-egui` (with its version-lag gotcha), hand-rolled Catppuccin/Nord/
  Dracula palettes, `egui-thematic` → `references/theming-visuals-and-palettes.md`
- **Rendering backends: glow vs. wgpu** — architecture (tessellation is
  backend-agnostic), feature flags, `NativeOptions::renderer`, why wgpu is now
  default, web/WASM implications, embedding custom 3D/GPU content via paint
  callbacks → `references/rendering-backends-glow-wgpu.md`
- **Multi-pass layout and performance** — `request_discard` in depth, sizing-pass
  patterns, `request_repaint`/`request_repaint_after`, profiling with
  `puffin`, animation helpers → `references/multipass-layout-and-performance.md`

See also **`gui-frameworks-rust-lang`** (if present in your skills directory) for the
higher-altitude choice between egui, Tauri, Slint, and Iced — this skill assumes
you've already picked egui/eframe and covers it in depth.

## Production checklist / the mistakes that bite

- **`update` doesn't exist anymore.** If you're pasting example code from memory or
  an old tutorial, it will fail with "not all trait items implemented" — rename to
  `fn ui(&mut self, ui: &mut egui::Ui, frame: &mut eframe::Frame)` and change every
  `ctx: &egui::Context` use inside it to go through `ui.ctx()` (or use `ui` directly,
  since `Ui: Deref<Target = Context>`).
- **`CentralPanel` must be added last.** Panels claim screen space in call order;
  `CentralPanel` fills whatever is left. Add your `Panel::left`/`Panel::top`/etc. panels first,
  `CentralPanel` last — reversing the order silently squeezes or clips the others.
- **Set fonts and visuals once, in `App::new`/`CreationContext`, not scattered
  through `ui`.** Calling `ctx.set_fonts(...)` deep inside per-frame code is
  wasteful and means the first frame paints with tofu boxes before the swap lands.
- **Duplicate widget `Id`s inside a loop.** Calling `ui.text_edit_singleline(&mut
  s)` for every item in a `Vec` without a distinguishing `Id` makes egui warn (debug
  builds) or misattribute focus/drag state (release builds). Wrap the loop body in
  `ui.push_id(index, |ui| { ... })` or use `.id_salt(...)` on the widget.
  See `references/widgets-layout-and-state.md`.
- **Don't call `request_discard` unconditionally every frame.** It's capped at
  `Options::max_passes` (default 2); calling it every pass regardless of whether the
  size actually changed doesn't crash, it just silently burns a pass and can leave
  you on a stale layout that never resolves. Only discard when the measured size
  actually differs from what you assumed.
- **Enable exactly one rendering backend feature unless you deliberately want a
  runtime choice.** `default-features = false, features = ["wgpu"]` (or
  `["glow"]`) in `Cargo.toml`; leaving both on is legal but ambiguous and bloats
  the binary for no benefit in a single-target app.
- **`catppuccin-egui`/any theme crate: check its egui feature flags match your
  egui version before adding it**, or you'll get a wall of "expected struct
  `egui::Context`, found struct `egui::Context`" (two different crate versions,
  same name) — see the Current Snapshot row above.
- **Embedded font files inflate the binary.** A full CJK font can be tens of MB;
  subset it (e.g. with `fonttools pyftsubset`) to the glyphs you actually ship
  rather than embedding the whole font via `include_bytes!`.
- **Persistence silently no-ops** if you didn't enable eframe's `persistence`
  feature, your `App::save` isn't implemented, or (on some platforms) `app_id`
  isn't set — see `references/app-skeleton-and-lifecycle.md`.

## Reference index

| Read this | When |
|---|---|
| `references/app-skeleton-and-lifecycle.md` | Starting a new eframe app, migrating off `update`, wiring `run_native`/`NativeOptions`, adding persistence |
| `references/widgets-layout-and-state.md` | Picking a widget, laying out panels/grids/scroll areas, an `Id`-collision warning, borrow-checker fights inside `ui()` closures |
| `references/custom-fonts-and-typography.md` | Embedding a brand font, fixing tofu-box glyphs, CJK/emoji fallback, text-style sizing |
| `references/theming-visuals-and-palettes.md` | Building a dark/light theme, wiring Catppuccin/Nord/Dracula, understanding `Visuals`/`WidgetVisuals` |
| `references/rendering-backends-glow-wgpu.md` | Choosing glow vs. wgpu, shrinking binary size, embedding custom 3D content, web/WASM rendering |
| `references/multipass-layout-and-performance.md` | First-frame jitter, `request_discard`, repaint control, profiling frame time |
