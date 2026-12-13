# Widgets, layout, and state — `Response`, panels, `Grid`/`ScrollArea`, `Id`

Contents: [Verified against](#verified-against) ·
[The `Response` type](#the-response-type) ·
[Core widget catalog](#core-widget-catalog) ·
[Layout: horizontal/vertical/Grid](#layout-horizontalverticalgrid) ·
[Panels — the real current API](#panels--the-real-current-api) ·
[`ScrollArea`](#scrollarea) ·
[Floating `Window`](#floating-window) ·
[`Id`, and why immediate mode still needs identity](#id-and-why-immediate-mode-still-needs-identity) ·
[Borrow-checker friction inside `ui()`](#borrow-checker-friction-inside-ui) ·
[Pitfalls](#pitfalls)

## Verified against

Checked directly against `crates/egui/src/{response,grid,ui,id}.rs` and
`crates/egui/src/containers/{panel,combo_box,scroll_area,window}.rs` at the
`0.35.0` git tag. The panel API in particular has moved twice in the last two
releases (0.34.0, then again inside the 0.35.0 cycle) — this file states the
*current* verified shape and the exact PR history, because "which method name is
current" is precisely the kind of thing that goes stale fastest.

## The `Response` type

Every widget call returns a `Response` — this is the other half of "immediate
mode": the same call that draws the widget also tells you what happened to it
*this frame*. From `crates/egui/src/response.rs`, the methods you'll reach for
constantly:

```rust
impl Response {
    pub fn clicked(&self) -> bool;
    pub fn clicked_by(&self, button: PointerButton) -> bool;
    pub fn clicked_elsewhere(&self) -> bool;
    pub fn hovered(&self) -> bool;
    pub fn dragged(&self) -> bool;
    pub fn dragged_by(&self, button: PointerButton) -> bool;
    pub fn changed(&self) -> bool;         // value-holding widgets: Slider, TextEdit, Checkbox...
    pub fn gained_focus(&self) -> bool;
    pub fn lost_focus(&self) -> bool;      // e.g. "commit on Enter/blur" for a TextEdit
    pub fn on_hover_text(self, text: impl Into<WidgetText>) -> Self;   // tooltip, chainable
    pub fn context_menu(&self, add_contents: impl FnOnce(&mut Ui)) -> Option<InnerResponse<()>>;
}
```

The pattern that makes immediate mode click (pun intended): draw-and-query in one
expression, no separate "add event listener" step:

```rust
if ui.button("Save").clicked() {
    save_document();
}

if ui.add(egui::Slider::new(&mut self.volume, 0.0..=1.0)).changed() {
    apply_volume(self.volume);
}
```

`on_hover_text` and friends return `Self`, so tooltips chain directly onto the
widget call: `ui.button("Delete").on_hover_text("Permanently deletes the file")`.

## Core widget catalog

The widgets named in this skill's frontmatter, with their standard construction
pattern. All of these are stable, long-lived parts of the API (unlike panels or
`App`, they have not had breaking renames recently):

```rust
ui.label("plain text");
ui.heading("Bigger text");

if ui.button("Click me").clicked() { /* ... */ }
if ui.small_button("small").clicked() { /* ... */ }

ui.add(egui::Slider::new(&mut value, 0.0..=100.0).text("volume"));

ui.text_edit_singleline(&mut single_line_string);
ui.text_edit_multiline(&mut multi_line_string);
ui.add(egui::TextEdit::singleline(&mut s).hint_text("Search…").password(true));

ui.checkbox(&mut enabled, "Enabled");
ui.radio_value(&mut choice, Choice::A, "A");

egui::ComboBox::from_label("Select one!")
    .selected_text(format!("{:?}", selected))
    .show_ui(ui, |ui| {
        ui.selectable_value(&mut selected, Enum::First, "First");
        ui.selectable_value(&mut selected, Enum::Second, "Second");
        ui.selectable_value(&mut selected, Enum::Third, "Third");
    });
```

The `ComboBox` snippet above is `egui`'s own doc example, verbatim (from
`crates/egui/src/containers/combo_box.rs` — yes, containers, not widgets;
`ComboBox` moved there because it's really a button plus a popup). Two
constructors: `ComboBox::new(id_salt, label)` when you need an explicit id, or
`ComboBox::from_label(label)` when the label text is already unique enough to
double as the id.

`ui.add(...)` vs. the `ui.button("...")`-style shorthand methods: the shorthands
are just `ui.add(Button::new(...))` etc. under the hood. Reach for `ui.add(...)`
whenever you need a builder method (`.text(...)`, `.hint_text(...)`,
`.password(true)`) the shorthand doesn't expose.

## Layout: horizontal/vertical/Grid

```rust
ui.horizontal(|ui| {
    ui.label("Name:");
    ui.text_edit_singleline(&mut name);
});

ui.vertical(|ui| {
    ui.label("Line 1");
    ui.label("Line 2");
});
```

`Grid` (from `crates/egui/src/grid.rs`) for tabular layout — the standard
label-left/control-right settings-panel pattern:

```rust
egui::Grid::new("settings_grid") // id_salt: impl AsIdSalt
    .num_columns(2)
    .spacing([40.0, 8.0])
    .striped(true)
    .show(ui, |ui| {
        ui.label("Name:");
        ui.text_edit_singleline(&mut name);
        ui.end_row();

        ui.label("Volume:");
        ui.add(egui::Slider::new(&mut volume, 0.0..=1.0));
        ui.end_row();
    });
```

`Grid::new` takes `id_salt: impl AsIdSalt` (a string, integer, or anything
hashable) — required because a `Grid` remembers each column's width/each row's
height across frames (see [`Id`](#id-and-why-immediate-mode-still-needs-identity)
below for why). `.striped(true)` alternates row background colors using
`Visuals::faint_bg_color`. Call `ui.end_row()` after each logical row — forgetting
it is a common bug that silently produces one giant row.

## Panels — the real current API

This is the part of the egui surface that has moved the most recently, so treat
this section as the ground truth over any older phrasing you've seen (including
in this skill's own top-level snapshot table, which predates the rename below by
one release cycle — both describe the same underlying mechanism, this section is
just more current on the exact method name).

**Verified timeline, from `CHANGELOG.md`:**

- **0.34.0** (2026-03-26) — `Panel` was added to replace `SidePanel`/
  `TopBottomPanel` (PR [#5659](https://github.com/emilk/egui/pull/5659), closing
  tracking issue [#5643](https://github.com/emilk/egui/issues/5643)).
  `SidePanel`/`TopBottomPanel` became deprecated aliases, and calling a panel
  method directly on a `Context` (the old `.show(ctx, ...)` shape) was also
  deprecated in favor of `.show_inside(ui, ...)` acting on a `Ui`.
- **0.35.0** (2026-06-25) — a blanket *"remove everything marked `#[deprecated]`"*
  pass (PR [#8105](https://github.com/emilk/egui/pull/8105)) deleted `SidePanel`
  and `TopBottomPanel` outright. Neither symbol exists in the 0.35.0 source at
  all (confirmed by grepping the crate — zero hits). **Separately**, in the same
  0.35.0 cycle, `Panel`'s own methods were renamed (PR
  [#8192](https://github.com/emilk/egui/pull/8192)): `show_inside` was renamed to
  plain **`show`**. The old name still exists as a deprecated one-line forwarding
  shim (`#[deprecated = "Renamed to \`show\`"]`), so `show_inside` still compiles
  today — with a warning — but new code should use `show`.

**What that means for code you write today**, straight from
`crates/egui/src/containers/panel.rs`:

```rust
// CentralPanel — a separate, non-deprecated struct that always fills whatever
// space is left after other panels. MUST be added last.
egui::CentralPanel::default().show(ui, |ui| {
    ui.label("Hello World!");
});

// Panel — the unified side/top/bottom panel type. Add these BEFORE CentralPanel.
egui::Panel::left("my_left_panel")   // also: ::right, ::top, ::bottom
    .resizable(true)
    .default_size(200.0)
    .show(ui, |ui| {
        ui.label("Sidebar");
    });
```

Both `show` methods take `ui: &mut Ui` and return `InnerResponse<R>` where `R` is
whatever your closure returns. `Panel` also exposes `show_collapsible(ui,
&mut is_expanded, add_contents) -> Option<InnerResponse<R>>` for a panel that
slides in/out with an animation (returns `None` while fully collapsed), and
`show_switched` for swapping between a "collapsed" and "expanded" panel that share
one resize handle.

**Ordering still matters** — this part of the mental model has not changed and
egui's own doc comment states it explicitly: *"The first panel you add will
always be the outermost, and the last you add will always be the innermost... 
Always add any `CentralPanel` last."* Panels claim screen space in call order; add
`SidePanel`/`Panel::left`/`Panel::top` etc. first, `CentralPanel` last. Reversing
the order silently squeezes or clips whichever panel you added second.

`CentralPanel::default()` (it derives `Default`) is the everyday constructor; use
`CentralPanel::no_frame()` for zero margin/background (e.g. hosting a
[`PaintCallback`](rendering-backends-glow-wgpu.md)-drawn scene edge-to-edge), or
`.frame(custom_frame)` to override background/margins explicitly.

## `ScrollArea`

```rust
egui::ScrollArea::vertical() // also: ::horizontal(), ::both()
    .max_height(300.0)
    .auto_shrink([false, false]) // don't shrink smaller than available space
    .stick_to_bottom(true)       // e.g. a chat/log view that tracks new content
    .show(ui, |ui| {
        for line in &log_lines {
            ui.label(line);
        }
    });
```

For large lists (thousands of rows) use `show_rows` instead of `show` — it only
lays out the rows currently in view instead of measuring every row every frame:

```rust
let row_height = ui.text_style_height(&egui::TextStyle::Body);
egui::ScrollArea::vertical().show_rows(ui, row_height, items.len(), |ui, row_range| {
    for i in row_range {
        ui.label(&items[i]);
    }
});
```

## Floating `Window`

A `Window` is a draggable, optionally-resizable/collapsible floating area — think
a tool palette or an inspector, not your main layout:

```rust
egui::Window::new("Settings")   // title: impl IntoAtoms — usually just a &str
    .resizable(true)
    .collapsible(true)
    .default_pos([20.0, 20.0])
    .show(ui.ctx(), |ui| {
        ui.label("Window content");
    });
```

Note `Window::show` takes `&Context` (via `ui.ctx()`), unlike `Panel`/
`CentralPanel` — windows are independent floating layers on top of your panel
layout, not nested inside the current `Ui`'s flow, so they're positioned relative
to the whole viewport rather than a parent container.

## `Id`, and why immediate mode still needs identity

Immediate mode rebuilds the whole UI from scratch every frame, so *most* state
doesn't need cross-frame identity — but a few things genuinely can't be inferred
from a single frame's function calls alone: which text field currently has
keyboard focus, whether a given `CollapsingHeader` is open, an in-progress drag.
egui tracks these in an internal `Memory` map keyed by `Id` — a hashed identifier
each interactive widget carries.

By default, `Id` is derived from things like the widget's label text and its
position in the call tree. That default breaks down the moment you have two
widgets with the same label in the same frame — e.g. a `TextEdit` per row inside a
`for` loop over a `Vec`. All of them hash to the same default `Id`, so egui
either warns (debug builds) or silently misattributes focus/drag state between
rows (release builds).

Fix it with `Ui::push_id`, straight from its own doc example in
`crates/egui/src/ui.rs`:

```rust
for i in 0..10 {
    // ui.collapsing("Same header", |ui| { }); // ID CLASH — same title every iteration!

    ui.push_id(i, |ui| {
        ui.collapsing("Same header", |ui| { }); // fine — `i` salts the id
    });
}
```

`push_id(id_salt: impl AsIdSalt, add_contents)` creates a child `Ui` whose id
incorporates `id_salt`, so everything built inside the closure gets a
disambiguated id "for free." The equivalent salt exists directly on many widget
builders too, e.g. `TextEdit::singleline(&mut s).id_salt(i)`, when you don't want
to wrap the whole row in a closure. `AsIdSalt` (and the related `IdSalt` type) is
a 0.35.0-cycle addition (PR
[#8184](https://github.com/emilk/egui/pull/8184)) that widened what you can pass
as a salt beyond `impl Hash` — strings, integers, and existing `Id`s all work.

## Borrow-checker friction inside `ui()`

Because `ui()`/`logic()` take `&mut self`, and your widgets need `&mut` access to
individual fields of `self` to bind to (`Slider::new(&mut self.volume, ...)`), you
routinely hit the ordinary Rust rule that you can't hold two `&mut` borrows of
`self` at once inside the same closure. The idiomatic fixes, in order of
preference:

1. **Destructure fields up front** so each closure only captures the specific
   field it needs, not all of `self`:
   ```rust
   let Self { volume, muted, .. } = self;
   ui.add(egui::Slider::new(volume, 0.0..=1.0));
   ui.checkbox(muted, "Muted");
   ```
2. **Extract a sub-struct** for state a particular panel/widget group owns, and
   pass `&mut that_substruct` into a helper function instead of threading `&mut
   self` everywhere.
3. **Collect intents, apply after the closure.** For cases where you must call a
   `&mut self` method *and* build UI reading `self` in the same block, have
   widget closures push an enum/message into a local `Vec` instead of mutating
   directly, then `match` over the collected messages after `ui.horizontal(...)`
   (etc.) returns. This is the same shape as an Elm/Iced `update` function, just
   applied locally instead of framework-wide.

## Pitfalls

- **`show_inside` still works but is deprecated as of 0.35.0** — see
  [Panels — the real current API](#panels--the-real-current-api). Don't be
  alarmed by the deprecation warning; it's a rename, not a behavior change.
- **`SidePanel`/`TopBottomPanel` are gone, full stop, as of 0.35.0** — not
  deprecated, not present. If you're reading an older tutorial or blog post using
  either name, mentally substitute `Panel::left`/`Panel::right`/`Panel::top`/
  `Panel::bottom`.
- **`CentralPanel` must be added last**, and **skipping it entirely** leaves
  `App::ui`'s bare `Ui` with no margin/background — see
  [App skeleton and lifecycle](app-skeleton-and-lifecycle.md).
- **Duplicate `Id`s in a loop** — the single most common "why did my checkbox
  toggle the wrong row" bug. Wrap with `push_id` or salt the widget directly.
- **Forgetting `ui.end_row()` in a `Grid`** silently collapses every cell into one
  row instead of erroring.
- **`Window::show` takes `&Context`, panels take `&mut Ui`** — don't assume every
  container follows the same calling convention; windows float independently of
  the surrounding layout, panels are part of it.
