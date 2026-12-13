# Theming, `Visuals`, and palettes — dark/light mode, `WidgetVisuals`, Catppuccin/Nord/Dracula

Contents: [Verified against](#verified-against) ·
[The theme system: `Theme`, `ThemePreference`, `Style`, `Visuals`](#the-theme-system-theme-themepreference-style-visuals) ·
[`Visuals` field reference](#visuals-field-reference) ·
[`Widgets`/`WidgetVisuals` — the interaction-state matrix](#widgetswidgetvisuals--the-interaction-state-matrix) ·
[Building a custom theme by hand](#building-a-custom-theme-by-hand) ·
[`catppuccin-egui`](#catppuccin-egui) ·
[Hand-rolled palettes: Catppuccin Mocha, Nord, Dracula](#hand-rolled-palettes-catppuccin-mocha-nord-dracula) ·
[`egui-thematic`](#egui-thematic) ·
[Pitfalls](#pitfalls)

## Verified against

`Theme`/`ThemePreference` checked against `crates/egui/src/memory/theme.rs`;
`Visuals`/`Widgets`/`WidgetVisuals` against `crates/egui/src/style.rs`; both at the
`0.35.0` git tag. Third-party crate versions (`catppuccin-egui`, `egui-thematic`)
checked against their crates.io API responses directly. Palette hex values checked
against each project's own published spec (catppuccin.com/palette,
nordtheme.com, draculatheme.com/spec) — treat those three as the source of truth
if a value here and an older copy of a palette you have on hand ever disagree.

## The theme system: `Theme`, `ThemePreference`, `Style`, `Visuals`

Four types, each one layer more concrete than the last:

```rust
// crates/egui/src/memory/theme.rs — the literal, resolved choice.
pub enum Theme { Dark, Light }

impl Theme {
    pub fn default_visuals(self) -> Visuals;  // Visuals::dark() or ::light()
    pub fn default_style(self) -> Style;
    pub fn from_dark_mode(dark_mode: bool) -> Self;
}

// The user/app's *preference*, which can defer to the OS:
#[derive(Default)]
pub enum ThemePreference {
    Dark,
    Light,
    #[default]
    System,   // follow Context::system_theme()
}

impl From<Theme> for ThemePreference { /* Dark -> Dark, Light -> Light */ }

impl ThemePreference {
    /// Ready-made settings UI: three radio buttons, System/Dark/Light,
    /// with a tooltip showing the OS's actual current theme on "System".
    pub fn radio_buttons(&mut self, ui: &mut Ui);
}
```

`ThemePreference::System` is genuinely the default (`#[default]` on the enum
variant, confirmed in source) — a fresh `eframe` app follows the OS light/dark
setting out of the box, without you writing any theme code at all.

Setting the theme, and the two ways to read it back (from
`crates/egui/src/context.rs`):

```rust
ctx.set_theme(egui::Theme::Light);           // force light...
ctx.set_theme(egui::ThemePreference::System); // ...or go back to following the OS

let resolved: egui::Theme = ctx.theme();               // Dark or Light, resolved
let os_pref: Option<egui::Theme> = ctx.system_theme();  // None if egui can't detect it
```

`set_theme` takes `impl Into<ThemePreference>` — both a bare `Theme` and a
`ThemePreference` convert, which is why both calls above compile. Drop
`ThemePreference::radio_buttons` straight into a settings panel for a correct,
zero-effort "Follow System / Dark / Light" picker:

```rust
let mut preference = ctx.options(|opt| opt.theme_preference);
if preference.radio_buttons(ui).changed() { // see note below
    ctx.set_theme(preference);
}
```

(`radio_buttons` itself returns `()`, not a `Response` — in practice, just call
`ctx.set_theme(preference)` unconditionally after the call, or keep the value in
your own state and set the theme whenever it changes; don't assume a `.changed()`
chain compiles without checking `Context::options` for the current preference
getter against your pinned version.)

`Style` is the layer above `Visuals` — it owns `visuals: Visuals` plus
non-color things like `text_styles` and `spacing`. `Context::global_style()` /
`global_style_mut(|style| ...)` reach the currently-active one; `Theme::
default_style()` builds a fresh one from scratch.

## `Visuals` field reference

`Visuals` (from `crates/egui/src/style.rs`) is the actual color/shape palette —
everything egui draws reads from here. The full field list, grouped:

```rust
pub struct Visuals {
    pub dark_mode: bool,                     // descriptive only — doesn't itself change colors
    pub widgets: Widgets,                    // see next section — the big one
    pub selection: Selection,                // { bg_fill, stroke } for selected text/elements
    pub override_text_color: Option<Color32>,
    pub weak_text_color: Option<Color32>,
    pub weak_text_alpha: f32,                // used if weak_text_color is None
    pub hyperlink_color: Color32,
    pub faint_bg_color: Color32,             // e.g. Grid::striped's alternate row color
    pub extreme_bg_color: Color32,           // TextEdit/scrollbar background — starkest contrast
    pub text_edit_bg_color: Option<Color32>, // defaults to extreme_bg_color
    pub code_bg_color: Color32,
    pub warn_fg_color: Color32,
    pub error_fg_color: Color32,
    pub window_corner_radius: CornerRadius,
    pub window_shadow: Shadow,
    pub window_fill: Color32,
    pub window_stroke: Stroke,
    pub menu_corner_radius: CornerRadius,
    pub panel_fill: Color32,
    pub popup_shadow: Shadow,
    pub striped: bool,                       // Grid/Table default stripe behavior
    pub slider_trailing_fill: bool,
    pub handle_shape: HandleShape,           // Circle | Rect { aspect_ratio }
    pub interact_cursor: Option<CursorIcon>, // e.g. Some(PointingHand) for web-like hover cursors
    pub disabled_alpha: f32,                 // alpha multiplier for disabled widgets
    // ...button_frame, collapsing_header_frame, indent_has_left_vline, resize_corner_size,
    //    image_loading_spinners, numeric_color_space, ime_composition, text_cursor, and more.
}
```

`Visuals::dark()` and `Visuals::light()` are the two built-in starting points
(`Visuals::default()` is `Visuals::dark()`). Concrete numbers from `dark()`, useful
as a reference when you're deciding how far your own theme should deviate:

| Field | Dark value |
|---|---|
| `window_fill` / `panel_fill` | `Color32::from_gray(27)` |
| `extreme_bg_color` | `Color32::from_gray(10)` |
| `window_corner_radius` | `CornerRadius::same(6)` |
| `hyperlink_color` | `rgb(90, 170, 255)` |
| `warn_fg_color` | `rgb(255, 143, 0)` (orange) |
| `error_fg_color` | `rgb(255, 0, 0)` |
| `disabled_alpha` | `0.5` |

`light()` mirrors most of this (e.g. `window_fill`/`panel_fill` become
`from_gray(248)`, `extreme_bg_color` becomes `from_gray(255)`) and is built as
`Visuals { dark_mode: false, widgets: Widgets::light(), ..Self::dark() }` — i.e.
it only overrides what actually needs to differ, and inherits everything else
from `dark()`. Mimic that pattern in your own theme: build one full palette, then
derive the other mode from it with `..base` rather than duplicating every field.

## `Widgets`/`WidgetVisuals` — the interaction-state matrix

This is the part people most often get wrong when hand-rolling a theme: colors
aren't set once per widget *kind*, they're set once per widget *interaction
state*, and every interactive widget looks up its current state's `WidgetVisuals`
on every frame:

```rust
pub struct Widgets {
    pub noninteractive: WidgetVisuals, // window/panel background & outline, normal text
    pub inactive: WidgetVisuals,       // a button/checkbox at rest
    pub hovered: WidgetVisuals,        // pointer is over it
    pub active: WidgetVisuals,         // being clicked/dragged, or has focus
    pub open: WidgetVisuals,           // a combo-box/menu button whose popup is open
}

pub struct WidgetVisuals {
    pub bg_fill: Color32,       // background that must never be transparent (checkbox box, etc.)
    pub weak_bg_fill: Color32,  // background that CAN be transparent (plain buttons)
    pub bg_stroke: Stroke,      // outline
    pub corner_radius: CornerRadius,
    pub fg_stroke: Stroke,      // text/icon color — WidgetVisuals::text_color() reads .fg_stroke.color
    pub expansion: f32,         // grow the widget's paint rect by this much (careful: breaks alignment)
}
```

`Widgets::style(&self, response: &Response) -> &WidgetVisuals` is the actual
selection logic every built-in widget calls: non-interactive senses always use
`noninteractive`; otherwise it's `active` if pressed/focused/clicked this frame,
`hovered` if hovered/highlighted, else `inactive`. If your custom theme makes
buttons look right at rest but wrong on hover, you edited the wrong one of the
five — check which state you're actually looking at.

Concrete dark-mode numbers, to calibrate how *little* typically changes between
states (mostly just gray-level and stroke width, not hue):

| State | `bg_fill`/`weak_bg_fill` | `fg_stroke` |
|---|---|---|
| `noninteractive` | `gray(27)` | `1.0px, gray(140)` |
| `inactive` | `gray(60)` | `1.0px, gray(180)` |
| `hovered` | `gray(70)` | `1.5px, gray(240)` |
| `active` | `gray(55)` | `2.0px, WHITE` |
| `open` | `gray(45)`/`gray(27)` | `1.0px, gray(210)` |

## Building a custom theme by hand

Start from a built-in `Visuals`, override only what your brand needs, and set it
once at startup — the same "derive, don't rebuild" approach `light()` itself uses:

```rust
fn brand_dark_visuals() -> egui::Visuals {
    let mut visuals = egui::Visuals::dark();

    visuals.window_fill = egui::Color32::from_rgb(0x1e, 0x1e, 0x2e); // Catppuccin Mocha "Base"
    visuals.panel_fill = visuals.window_fill;
    visuals.hyperlink_color = egui::Color32::from_rgb(0x89, 0xb4, 0xfa); // Mocha "Blue"

    visuals.widgets.inactive.weak_bg_fill = egui::Color32::from_rgb(0x31, 0x32, 0x44); // Surface0
    visuals.widgets.hovered.weak_bg_fill = egui::Color32::from_rgb(0x45, 0x47, 0x5a);  // Surface1
    visuals.widgets.active.weak_bg_fill = egui::Color32::from_rgb(0x58, 0x5b, 0x70);   // Surface2

    visuals
}

fn brand_light_visuals() -> egui::Visuals {
    // Same idea, starting from `Visuals::light()` and overriding the same fields
    // with your light-mode brand colors. Omitted here for space.
    egui::Visuals::light()
}

// In App::new / CreationContext:
cc.egui_ctx.set_visuals_of(egui::Theme::Dark, brand_dark_visuals());
cc.egui_ctx.set_visuals_of(egui::Theme::Light, brand_light_visuals());
```

egui internally keeps **two** `Style`s at all times — one for `Theme::Dark`, one
for `Theme::Light` — and `Context::theme()` (driven by `ThemePreference`, see
above) picks which one is active. That internal split matters for which setter
you reach for (all three exist, confirmed in `crates/egui/src/context.rs`):

```rust
ctx.set_visuals_of(egui::Theme::Dark, visuals);  // sets ONLY the dark style
ctx.set_visuals(visuals);                        // sets ONLY whichever theme is active *right now*
ctx.all_styles_mut(|style| { /* mutate both */ });
```

`set_visuals` (no `_of`) is a trap for startup code: it writes to
`style_mut_of(self.theme(), ...)`, i.e. only the *currently resolved* theme. Call
it once in `App::new` and your override survives exactly until the user (or the
OS, under `ThemePreference::System`) switches modes — then they fall back to
stock `Visuals::light()`/`::dark()` because you never touched the other slot. For
a theme meant to apply regardless of dark/light switching, call `set_visuals_of`
for **both** `Theme::Dark` and `Theme::Light` explicitly, or use
`all_styles_mut(|style| ...)` for properties (like spacing) that should be
identical in both modes.

## `catppuccin-egui`

A real, maintained crate providing the [Catppuccin](https://catppuccin.com)
pastel palette pre-wired into `egui::Visuals`. Verified against its crates.io
listing: **v5.7.0**, published 2025-11-15.

```toml
catppuccin-egui = { version = "5.7.0", default-features = false, features = ["egui33"] }
```

```rust
catppuccin_egui::set_theme(&ctx, catppuccin_egui::MOCHA); // also: LATTE, FRAPPE, MACCHIATO
```

**The version-lag gotcha (check this before adding it to a fresh project):** the
crate's Cargo features are named after the *egui* version they target
(`egui33` = egui 0.33.x), and as of `catppuccin-egui` 5.7.0 the newest available
feature is **`egui33`** — there is no `egui34` or `egui35` feature yet. If your
project is on egui 0.35 (this skill's baseline) and you add `catppuccin-egui`
without checking this, Cargo happily resolves a *second*, incompatible copy of the
`egui` crate (0.33.x) into your dependency graph to satisfy it. Symptoms: a wall
of `expected struct egui::Context, found struct egui::Context` — same type name,
two different crate versions, and `set_theme(&ctx, ...)` refuses to accept a
`Context` that came from your project's (different) egui. **Always check
crates.io for `catppuccin-egui`'s current max `eguiNN` feature against your
pinned egui minor version before adding the dependency** — if it lags, either pin
your project to the matching older egui, wait for an update, or hand-roll the four
palettes yourself (they're just `Color32::from_rgb` constants — see below).

## Hand-rolled palettes: Catppuccin Mocha, Nord, Dracula

Given the version-lag risk above, and that SKILL.md's own checklist recommends
hand-rolling as the safer default, here are the three palettes' verified hex
values as ready-to-paste `Color32` constants. (Catppuccin has three other
flavors — Latte, Frappé, Macchiato — omitted here for space; same structure,
different hex values, see catppuccin.com/palette.)

```rust
// Catppuccin Mocha — catppuccin.com/palette
mod mocha {
    use egui::Color32;
    pub const BASE: Color32 = Color32::from_rgb(0x1e, 0x1e, 0x2e);
    pub const MANTLE: Color32 = Color32::from_rgb(0x18, 0x18, 0x25);
    pub const CRUST: Color32 = Color32::from_rgb(0x11, 0x11, 0x1b);
    pub const SURFACE0: Color32 = Color32::from_rgb(0x31, 0x32, 0x44);
    pub const SURFACE1: Color32 = Color32::from_rgb(0x45, 0x47, 0x5a);
    pub const SURFACE2: Color32 = Color32::from_rgb(0x58, 0x5b, 0x70);
    pub const TEXT: Color32 = Color32::from_rgb(0xcd, 0xd6, 0xf4);
    pub const BLUE: Color32 = Color32::from_rgb(0x89, 0xb4, 0xfa);
    pub const MAUVE: Color32 = Color32::from_rgb(0xcb, 0xa6, 0xf7);
    pub const GREEN: Color32 = Color32::from_rgb(0xa6, 0xe3, 0xa1);
    pub const RED: Color32 = Color32::from_rgb(0xf3, 0x8b, 0xa8);
    pub const YELLOW: Color32 = Color32::from_rgb(0xf9, 0xe2, 0xaf);
}

// Nord — nordtheme.com/docs/colors-and-palettes
mod nord {
    use egui::Color32;
    // Polar Night (backgrounds, darkest to lightest):
    pub const NORD0: Color32 = Color32::from_rgb(0x2e, 0x34, 0x40);
    pub const NORD1: Color32 = Color32::from_rgb(0x3b, 0x42, 0x52);
    pub const NORD2: Color32 = Color32::from_rgb(0x43, 0x4c, 0x5e);
    pub const NORD3: Color32 = Color32::from_rgb(0x4c, 0x56, 0x6a);
    // Snow Storm (text/foreground):
    pub const NORD4: Color32 = Color32::from_rgb(0xd8, 0xde, 0xe9);
    pub const NORD5: Color32 = Color32::from_rgb(0xe5, 0xe9, 0xf0);
    pub const NORD6: Color32 = Color32::from_rgb(0xec, 0xef, 0xf4);
    // Frost (accents):
    pub const NORD7: Color32 = Color32::from_rgb(0x8f, 0xbc, 0xbb);
    pub const NORD8: Color32 = Color32::from_rgb(0x88, 0xc0, 0xd0);
    pub const NORD9: Color32 = Color32::from_rgb(0x81, 0xa1, 0xc1);
    pub const NORD10: Color32 = Color32::from_rgb(0x5e, 0x81, 0xac);
    // Aurora (semantic: red/orange/yellow/green/purple):
    pub const NORD11: Color32 = Color32::from_rgb(0xbf, 0x61, 0x6a); // error
    pub const NORD12: Color32 = Color32::from_rgb(0xd0, 0x87, 0x70);
    pub const NORD13: Color32 = Color32::from_rgb(0xeb, 0xcb, 0x8b); // warning
    pub const NORD14: Color32 = Color32::from_rgb(0xa3, 0xbe, 0x8c); // success
    pub const NORD15: Color32 = Color32::from_rgb(0xb4, 0x8e, 0xad);
}

// Dracula — draculatheme.com/spec (note: Current Line != Comment, easy to conflate)
mod dracula {
    use egui::Color32;
    pub const BACKGROUND: Color32 = Color32::from_rgb(0x28, 0x2a, 0x36);
    pub const CURRENT_LINE: Color32 = Color32::from_rgb(0x44, 0x47, 0x5a); // selection bg
    pub const FOREGROUND: Color32 = Color32::from_rgb(0xf8, 0xf8, 0xf2);
    pub const COMMENT: Color32 = Color32::from_rgb(0x62, 0x72, 0xa4);      // also good for "muted"
    pub const CYAN: Color32 = Color32::from_rgb(0x8b, 0xe9, 0xfd);
    pub const GREEN: Color32 = Color32::from_rgb(0x50, 0xfa, 0x7b);
    pub const ORANGE: Color32 = Color32::from_rgb(0xff, 0xb8, 0x6c);
    pub const PINK: Color32 = Color32::from_rgb(0xff, 0x79, 0xc6);
    pub const PURPLE: Color32 = Color32::from_rgb(0xbd, 0x93, 0xf9);
    pub const RED: Color32 = Color32::from_rgb(0xff, 0x55, 0x55);
    pub const YELLOW: Color32 = Color32::from_rgb(0xf1, 0xfa, 0x8c);
}
```

Wire whichever palette into `Visuals` the same way as the
[Building a custom theme by hand](#building-a-custom-theme-by-hand) example:
`BASE`/`BACKGROUND`/`NORD0` → `window_fill`/`panel_fill`; `SURFACE0..2`/
`NORD1..3`/`CURRENT_LINE` → the three `widgets.{inactive,hovered,active}.weak_bg_fill`
steps; `TEXT`/`FOREGROUND`/`NORD6` → `override_text_color`; one accent (`BLUE`/
`NORD8`/`CYAN` or similar) → `hyperlink_color` and `widgets.active.fg_stroke.color`.

## `egui-thematic`

A separate, real crate: a live-preview **theme editor**, not a set of pre-made
palettes. Verified against crates.io: **v0.1.1**, published 2025-12-14, single
maintainer, pre-1.0. Ships 9 built-in presets (Dark, Light, Dracula, Nord,
Gruvbox, Solarized Dark/Light, Monokai, One Dark, Tokyo Night, Catppuccin Mocha),
JSON persistence, and a panel you render inside your own `ui()` to let a
*developer* (not necessarily an end user) tweak colors live and export the result:

```rust
// Inside App::ui, gated behind a debug/dev flag:
if self.show_theme_editor {
    egui_thematic::render_theme_panel(ui.ctx(), &mut self.theme_editor_state, &mut self.show_theme_editor);
}

// theme.save_to_file(Path::new("my_theme.theme.json"))?;
// let theme = ThemeConfig::load_from_file(Path::new("my_theme.theme.json"))?;
```

Given its 0.1.x version and single-maintainer status, treat it as a **dev-time
tool** for arriving at a palette, not a runtime dependency of a shipped product —
export the final `Visuals` values (or JSON) once and vendor them as plain Rust
constants (as in the hand-rolled section above), the same way you'd treat a design
tool's color picker rather than embedding the picker itself in production.

## Pitfalls

- **Adding `catppuccin-egui` without checking its `eguiNN` feature against your
  egui version** — see [`catppuccin-egui`](#catppuccin-egui). This is the single
  most likely theming mistake in a fresh project, because the failure mode (two
  incompatible `egui` crate versions, cryptic type-mismatch errors) doesn't look
  like a version problem at first glance.
- **Editing `Visuals` fields but not the matching `Widgets` state.** Changing
  `window_fill` and expecting buttons to follow is a common surprise — buttons
  read `widgets.{inactive,hovered,active}.weak_bg_fill`, a separate set of fields.
- **Setting visuals repeatedly inside `ui()`** instead of once at startup — same
  cost/flash problem as fonts (see
  [Custom fonts and typography](custom-fonts-and-typography.md)).
- **Depending on a 0.1.x theme-editor crate (`egui-thematic`) in a shipped
  product's default code path** — fine as a dev tool, risky as a runtime
  dependency; export and vendor the palette instead.
- **Conflating Dracula's "Current Line" (`#44475a`) and "Comment" (`#6272a4`)** —
  they're visually similar but distinct colors in the official spec; several
  informal copies of the palette online get this wrong.
