# Multi-pass layout and performance — `request_discard`, repaint control, animation, profiling

Contents: [Verified against](#verified-against) ·
[Why immediate mode ever needs a second pass](#why-immediate-mode-ever-needs-a-second-pass) ·
[`request_discard` in depth](#request_discard-in-depth) ·
[A worked sizing-pass pattern](#a-worked-sizing-pass-pattern) ·
[Repaint control: `request_repaint`/`request_repaint_after`](#repaint-control-request_repaintrequest_repaint_after) ·
[Animation helpers](#animation-helpers) ·
[Profiling with `puffin`](#profiling-with-puffin) ·
[Pitfalls](#pitfalls)

## Verified against

`request_discard`/`will_discard`/`max_passes` and the repaint-request family
checked directly against `crates/egui/src/context.rs` at the `0.35.0` git tag.
`puffin_egui` version checked against its crates.io API response.

## Why immediate mode ever needs a second pass

The core immediate-mode promise — the whole UI is rebuilt from state every frame,
so it can't drift out of sync — has one structural hole: **some layout decisions
need to know a size that isn't available until after you've already tried to lay
things out.** The canonical example, straight from `Context::request_discard`'s
own doc comment: a `Grid`'s column widths depend on the content of every cell in
that column, but egui lays out cells left-to-right, top-to-bottom, in one linear
pass — it can't know column 3's widest cell's width before it has already
positioned columns 1 and 2 relative to it.

egui's answer is **multi-pass layout**: do a first pass with a best guess, capture
what you actually measured, then — *if and only if a widget explicitly asks for
it* — immediately discard that pass's visual output and do another pass armed with
the measurements from the first. This is opt-in and rare by design, not something
that happens automatically for every widget every frame; the whole point is to
keep immediate mode's "one pass per frame" cost model true almost all the time.

## `request_discard` in depth

The exact API, from `crates/egui/src/context.rs`:

```rust
impl Context {
    /// Request to discard the visual output of this pass, and immediately do
    /// another one. Governed by `Options::max_passes` (default 2) — the request
    /// may be declined once the limit is hit.
    #[track_caller]
    pub fn request_discard(&self, reason: impl Into<Cow<'static, str>>);

    /// Will the visual output of THIS pass be discarded? If true, you can
    /// early-out of expensive graphics work for this pass.
    pub fn will_discard(&self) -> bool;
}
```

Key behaviors confirmed straight from the source and its doc comments:

- **`max_passes` defaults to 2** (one initial pass, one re-do) — set via
  `ctx.options_mut(|o| o.max_passes = N.try_into().unwrap())` if you have a
  widget that genuinely needs more (rare; the source's own test harness sets it to
  `1` specifically to *disable* multi-pass for deterministic snapshot tests).
- **Multiple calls in the same pass collapse into one discard**, not one-per-call
  — "call as many times as you wish, only one [extra pass] will be issued" is the
  same philosophy `request_repaint` uses (see below).
- **The `reason` argument is not decorative.** It's surfaced in debug tooling —
  when a pass gets discarded unexpectedly, the reason strings tell you which
  widget asked for it. Always pass something specific (`"Grid column width
  unknown on first layout"`, not `"resize"`), because you will be the one reading
  it back at 2am.
- **`will_discard()` is the escape hatch for expensive work.** If you're about
  to do something costly purely for visual output — rasterizing a complex custom
  shape, running a heavy `PaintCallback` — check `will_discard()` first and skip
  the work when it's `true`, since that output is about to be thrown away anyway.
- **egui warns on runaway discards.** The source logs a "PERF WARNING:
  `request_discard` has been called N frames in a row" once discards start
  chaining across *frames* (not just passes within one frame) — a strong signal
  a widget is requesting a discard unconditionally instead of only when its
  measured size actually changed.

## A worked sizing-pass pattern

The shape every "measure, then decide" widget follows — centering a button group
whose total width isn't known until you've laid out every button once:

```rust
let id = ui.id().with("centered_group");
let last_frame_width: Option<f32> = ui.data(|d| d.get_temp(id));

ui.horizontal(|ui| {
    if let Some(width) = last_frame_width {
        // We know the width from last pass — center properly this time.
        let available = ui.available_width();
        ui.add_space(((available - width) / 2.0).max(0.0));
    }

    let response = ui.horizontal(|ui| {
        ui.button("One");
        ui.button("Two");
        ui.button("Three");
    });

    let measured_width = response.response.rect.width();
    if last_frame_width != Some(measured_width) {
        ui.data_mut(|d| d.insert_temp(id, measured_width));
        ui.ctx().request_discard("centered group: measured width changed");
    }
});
```

The pattern in three parts: (1) read a size you cached from the previous pass via
`Ui::data`/`Memory`, (2) use it if present, (3) after laying out for real, compare
what you *actually* measured against what you assumed — only call
`request_discard` when they disagree, so a stable layout converges to zero extra
passes instead of looping every frame. This is exactly why the production
checklist item "don't call `request_discard` unconditionally" matters: skipping
the comparison and discarding every pass regardless doesn't crash (it's capped at
`max_passes`), but it silently burns a pass every single frame for no benefit,
and can leave you permanently on a stale layout that never actually resolves
before the pass budget runs out.

## Repaint control: `request_repaint`/`request_repaint_after`

Where `request_discard` is about layout correctness, `request_repaint*` is about
*scheduling* — telling the backend "run another `ui()` pass," typically because
something changed outside of user input (a background thread finished, an
animation needs its next frame, a timer needs to tick):

```rust
impl Context {
    /// Repaint ASAP. Safe to call from any thread (wakes the UI thread via the
    /// integration's repaint callback — this works out of the box with eframe).
    /// Multiple calls in one frame collapse to a single extra repaint.
    pub fn request_repaint(&self);
    pub fn request_repaint_of(&self, id: ViewportId); // target a specific viewport/window

    /// Repaint after AT LEAST `duration`. Multiple calls: only the SMALLEST
    /// requested duration wins. Use this over a bare `request_repaint()` for
    /// anything on a schedule (e.g. a clock widget) to avoid burning CPU/battery
    /// repainting every frame when nothing is visually changing.
    pub fn request_repaint_after(&self, duration: Duration);
    pub fn request_repaint_after_secs(&self, seconds: f32);
}
```

The doc comment flags a genuinely non-obvious timing quirk worth internalizing
before you rely on `request_repaint_after` for anything precise: *"Duration
begins at the next frame"* — if your app is currently running slowly (say, 1 fps
because of an unrelated bottleneck), a requested 500ms repaint is measured from
whenever the *next* frame actually starts, not from "now." Treat it as "repaint
no sooner than roughly this long from now," not a hard real-time guarantee.

Calling `request_repaint()` from a background thread is the standard way to wake
the UI when async work completes — e.g. a `std::thread::spawn`'d download,
finishing, storing its result behind a `Mutex`/channel, then calling
`ctx.request_repaint()` (having cloned `egui::Context` into the thread beforehand
— `Context` is cheap to clone, it's an `Arc` internally) so the next `ui()` pass
picks the result up instead of waiting for the next input event.

## Animation helpers

egui ships small stateful animation helpers on `Context` so you don't hand-roll
easing/timing for common cases like a slide-in panel or a hover fade — from
`crates/egui/src/context.rs`:

```rust
impl Context {
    /// Returns [0,1]: "how on" a bool value is, animated. Calls request_repaint()
    /// internally while animating. Duration from Style::animation_time.
    pub fn animate_bool(&self, id: Id, value: bool) -> f32;

    /// Same, but eased (fast start, slow finish) instead of linear.
    pub fn animate_bool_responsive(&self, id: Id, value: bool) -> f32;

    pub fn animate_bool_with_easing(&self, id: Id, value: bool, easing: fn(f32) -> f32) -> f32;
    pub fn animate_bool_with_time(&self, id: Id, target_value: bool, animation_time: f32) -> f32;
    pub fn animate_value_with_time(&self, id: Id, target_value: f32, animation_time: f32) -> f32;
}
```

```rust
let openness = ui.ctx().animate_bool(ui.id().with("panel_open"), self.panel_open);
if openness > 0.0 {
    // Interpolate size/position by `openness` — the same mechanism Panel::show_collapsible
    // uses internally for its own slide animation (see widgets-layout-and-state.md).
}
```

`Style::animation_time` (default source for the un-suffixed helpers) was bumped
from 0.1s to 0.2s in the 0.35.0 cycle (CHANGELOG: *"Slow down animation time from
0.1s to 0.2s"*, PR [#8176](https://github.com/emilk/egui/pull/8176)) — if a
hand-tuned animation suddenly looks slower after an upgrade, that default moved,
not your code.

## Profiling with `puffin`

For frame-time profiling beyond "does it feel slow," `puffin_egui` (verified via
crates.io: latest **v0.30.0**, released 2026-03-18; description: *"Show puffin
profiler flamegraph in-game using egui"*) renders a `puffin` flamegraph as an
egui window inside your own running app — no separate profiler process to attach:

```toml
puffin = "0.19"
puffin_egui = "0.30"
```

```rust
fn main() -> eframe::Result {
    puffin::set_scopes_on(true); // off by default — profiling has overhead
    eframe::run_native(/* ... */)
}

impl eframe::App for MyApp {
    fn ui(&mut self, ui: &mut egui::Ui, frame: &mut eframe::Frame) {
        puffin::profile_function!(); // or puffin::profile_scope!("name") for a sub-block
        puffin_egui::profiler_window(ui.ctx());

        egui::CentralPanel::default().show(ui, |ui| {
            // ... your normal UI ...
        });

        puffin::GlobalProfiler::lock().new_frame(); // call once per frame, at the end
    }
}
```

Note that egui's own 0.35.0 release separately added a first-party **inspection**
protocol (`egui_inspection`/`egui_mcp`, gated behind eframe's `inspection`
feature, activated at runtime via the `EGUI_INSPECTION=1` env var) aimed more at
letting an external tool or agent read a running app's accessibility tree and
drive it — a debugging/automation aid, not a frame-time profiler. `puffin_egui`
remains the tool for "where did my frame time go."

## Pitfalls

- **Calling `request_discard` unconditionally every frame** instead of only when
  a measured size actually changed — capped at `max_passes` so it won't hang, but
  wastes a pass every frame and can leave layout permanently unresolved. See
  [A worked sizing-pass pattern](#a-worked-sizing-pass-pattern).
- **Treating `request_repaint_after`'s duration as wall-clock-precise** — it's
  measured from the next frame's start, not the call site; see the quirk noted
  above.
- **Forgetting `Context` is cheap to `.clone()`** and instead trying to share a
  `&Context` across threads with lifetime gymnastics — clone it into the thread,
  the clone is a cheap `Arc`-backed handle.
- **Profiling with `puffin::set_scopes_on(true)` left on in a release build** —
  it's not free; gate it behind a debug flag/env var for shipped builds.
- **Assuming the 0.35.0 `inspection` feature is a profiler** — it's an
  agent/automation/accessibility-tree tool, not a frame-time flamegraph; reach for
  `puffin_egui` for performance work instead.
