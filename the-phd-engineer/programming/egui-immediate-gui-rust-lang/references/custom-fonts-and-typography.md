# Custom fonts and typography — `FontDefinitions`, `include_bytes!`, fallback chains

Contents: [Verified against](#verified-against) ·
[Why fonts don't "just work"](#why-fonts-dont-just-work) ·
[Installing a custom font — the canonical example](#installing-a-custom-font--the-canonical-example) ·
[`FontData`, `FontTweak`, and variable fonts](#fontdata-fonttweak-and-variable-fonts) ·
[`set_fonts` vs. the newer `add_font`/`FontInsert`](#set_fonts-vs-the-newer-add_fontfontinsert) ·
[`TextStyle` and `FontId`](#textstyle-and-fontid) ·
[CJK, emoji, and fallback fonts](#cjk-emoji-and-fallback-fonts) ·
[Pitfalls](#pitfalls)

## Verified against

Checked directly against `crates/epaint/src/text/fonts.rs` and
`crates/egui/src/style.rs` at the `0.35.0` git tag, including the crate's own
doc-comment example for installing a custom font, reproduced verbatim below.

## Why fonts don't "just work"

Unlike a web UI, egui never touches OS font APIs or reads system-installed fonts.
Every glyph egui can render was compiled into the binary (via `include_bytes!`) or
loaded from disk at runtime and handed to `Context::set_fonts`/`add_font`. With
the `default_fonts` Cargo feature (on by default), `FontDefinitions::default()`
ships four bundled faces — `Hack` (monospace), `Ubuntu-Light` (proportional), and
two emoji faces (`NotoEmoji-Regular`, `emoji-icon-font`) — which between them
cover Latin and Cyrillic plus a reasonable emoji set. Anything outside that
(Korean, Chinese, a brand's custom typeface, more complete emoji coverage) needs a
font you supply.

## Installing a custom font — the canonical example

This is `FontDefinitions`'s own doc comment, essentially verbatim (from
`crates/epaint/src/text/fonts.rs`):

```rust
let mut fonts = egui::FontDefinitions::default();

// Install my own font (maybe supporting non-latin characters):
fonts.font_data.insert(
    "my_font".to_owned(),
    std::sync::Arc::new(
        // .ttf and .otf both work
        egui::FontData::from_static(include_bytes!("../assets/MyFont.ttf")),
    ),
);

// Put my font first (highest priority) for proportional text:
fonts
    .families
    .get_mut(&egui::FontFamily::Proportional)
    .unwrap()
    .insert(0, "my_font".to_owned());

// Put my font as the last fallback for monospace text:
fonts
    .families
    .get_mut(&egui::FontFamily::Monospace)
    .unwrap()
    .push("my_font".to_owned());

ctx.set_fonts(fonts);
```

Do this exactly once, in `App::new`/`CreationContext` (see
[App skeleton and lifecycle](app-skeleton-and-lifecycle.md)) — not inside `ui()`.
`set_fonts` rebuilds the whole glyph atlas; calling it every frame is wasted CPU
and means the very first frame paints with fallback "tofu" boxes before your font
swaps in.

The two moving pieces:

- **`FontDefinitions::font_data: BTreeMap<String, Arc<FontData>>`** — the pool of
  loaded font files, keyed by a name you choose (it doesn't have to match the
  file's internal font name).
- **`FontDefinitions::families: BTreeMap<FontFamily, Vec<String>>`** — for each
  logical `FontFamily` (`Proportional`, `Monospace`, or a custom
  `FontFamily::Name(Arc<str>)`), an ordered list of keys into `font_data`. When
  egui needs a glyph, it tries the first font in the list, then the next, and so
  on — so **list order is fallback priority**. `.insert(0, ...)` makes a font the
  *primary* choice; `.push(...)` appends it as a *last-resort fallback*.

Because `set_fonts` **replaces** the entire `FontDefinitions`, always start from
`FontDefinitions::default()` (to keep the bundled fonts as fallbacks) rather than
building one from scratch, unless you deliberately want zero bundled glyphs —
in which case use `FontDefinitions::empty()`, which still pre-populates empty
`Vec`s for both `Proportional` and `Monospace` (so `.get_mut(...).unwrap()` is
always safe against a `default()` or `empty()` base — you only need
`.entry(...).or_default()` if you introduce a brand-new `FontFamily::Name(...)`
key that neither constructor created).

## `FontData`, `FontTweak`, and variable fonts

```rust
pub struct FontData {
    pub font: Cow<'static, [u8]>,
    pub index: u32,       // which face, for font files with multiple faces; 0 when in doubt
    pub tweak: FontTweak,
}

impl FontData {
    pub fn from_static(font: &'static [u8]) -> Self;  // for include_bytes!
    pub fn from_owned(font: Vec<u8>) -> Self;          // for a Vec<u8> loaded at runtime
    pub fn tweak(self, tweak: FontTweak) -> Self;
}
```

`from_static` is what you want for `include_bytes!` (compiled into the binary —
the common case). `from_owned` is for fonts read from disk/network at runtime
(e.g. a user-selectable font, or a plugin system) — trades the `'static` lifetime
requirement for an owned `Vec<u8>`.

`FontTweak` lets you correct a specific font's rendering without touching every
font in the family — most commonly `scale` (egui's bundled emoji fonts are tweaked
to `0.81`/`0.90` scale in `FontDefinitions::default()` itself, so they visually
match the body text size) and `y_offset_factor`/`y_offset` for vertical alignment:

```rust
egui::FontData::from_static(MY_ICON_FONT)
    .tweak(egui::FontTweak {
        scale: 0.85,
        y_offset_factor: -0.1,
        ..Default::default()
    })
```

For **variable fonts** (one file, multiple weights/widths via OpenType variation
axes), `FontData::variation_axes(&self) -> Vec<FontVariationAxis>` introspects
which axes a font supports (e.g. `wght`, `wdth`) and their valid ranges — use it to
build a UI that offers the right knobs instead of guessing tags/values, then set
`FontTweak::coords` to pin a specific instance (e.g. a fixed weight) of the
variable font.

## `set_fonts` vs. the newer `add_font`/`FontInsert`

Two ways to change fonts at runtime, and they behave differently — from
`crates/egui/src/context.rs`:

```rust
impl Context {
    /// REPLACES the entire font set. Effective at the start of the next pass.
    pub fn set_fonts(&self, font_definitions: FontDefinitions);

    /// ADDS one font, keeping everything already installed. Effective next pass.
    pub fn add_font(&self, new_font: FontInsert);
}
```

`set_fonts` is the classic, general-purpose API shown above — you own the whole
`FontDefinitions`, including fallback order. `add_font` (newer) is the lighter-weight
"I just want to layer one more font in" API, and takes a `FontInsert`:

```rust
pub struct FontInsert {
    pub name: String,
    pub data: FontData,
    pub families: Vec<InsertFontFamily>,
}
pub struct InsertFontFamily {
    pub family: FontFamily,
    pub priority: FontPriority, // Highest | Lowest
}
```

```rust
ctx.add_font(egui::FontInsert::new(
    "NotoSansKR",
    egui::FontData::from_static(include_bytes!("../assets/NotoSansKR-Regular.otf")),
    vec![egui::InsertFontFamily {
        family: egui::FontFamily::Proportional,
        priority: egui::FontPriority::Lowest, // fallback, after existing fonts
    }],
));
```

`FontPriority::Highest` inserts at the front of the family's fallback list (same
effect as `.insert(0, ...)` above); `Lowest` appends. Prefer `add_font` when you're
layering in a single fallback font (e.g. CJK support) and don't want to reconstruct
the rest of `FontDefinitions` by hand; prefer `set_fonts` when you're doing a
full, deliberate font-stack setup once at startup.

## `TextStyle` and `FontId`

Text size/family is selected indirectly through `TextStyle`, resolved against
`Style::text_styles` to a concrete `FontId { size: f32, family: FontFamily }`
(from `crates/egui/src/style.rs` and `crates/epaint/src/text/fonts.rs`):

```rust
pub enum TextStyle {
    Small,
    Body,       // the default for labels
    Monospace,
    Button,
    Heading,
    Name(std::sync::Arc<str>), // your own named style, registered in Style::text_styles
}

pub struct FontId {
    pub size: f32,
    pub family: FontFamily, // Proportional | Monospace | Name(Arc<str>)
}
```

Everyday usage: either pick a semantic style —

```rust
ui.label(egui::RichText::new("Section header").text_style(egui::TextStyle::Heading));
```

— or bypass the indirection and specify an exact size/family directly with
`FontId::proportional(20.0)` / `FontId::monospace(14.0)`. Prefer `TextStyle` for
anything that should track a user's global "text size" preference or theme
changes; use a raw `FontId` for one-off exceptions.

To add a custom named style (e.g. a distinct size for a status bar), insert into
`Style::text_styles` (a `BTreeMap<TextStyle, FontId>`) once at startup:

```rust
ctx.all_styles_mut(|style| {
    style.text_styles.insert(
        egui::TextStyle::Name("small_caps".into()),
        egui::FontId::new(11.0, egui::FontFamily::Proportional),
    );
});
```

## CJK, emoji, and fallback fonts

The bundled `default_fonts` cover Latin/Cyrillic only — CJK (Chinese/Japanese/
Korean) glyphs will render as tofu boxes until you install a font that has them,
using either pattern above. Two practical notes specific to CJK/large character
sets:

- **File size.** A full CJK font (covering all of a language's common characters)
  routinely runs tens of megabytes — embedding it whole via `include_bytes!`
  directly inflates your binary by that much. Subset it to the glyphs you actually
  ship (e.g. with the Python `fonttools` package's `pyftsubset` tool) before
  embedding, unless you genuinely need arbitrary user-generated CJK text.
- **Fallback order for mixed scripts.** If your UI mixes English and CJK text in
  the same labels, put the CJK font as a `Lowest`-priority fallback (or
  `.push(...)`, not `.insert(0, ...)`) on `FontFamily::Proportional` rather than
  replacing your primary Latin font — that way Latin glyphs still render from your
  primary (usually better-hinted, smaller) font, and egui only reaches into the
  CJK font for characters the primary font lacks.

## Pitfalls

- **Calling `set_fonts`/`add_font` inside `ui()` instead of once at startup** —
  wasteful, and causes a visible first-frame flash of fallback glyphs.
- **Building `FontDefinitions` from scratch instead of `::default()`/`::empty()`**
  and then calling `.get_mut(&family).unwrap()` — panics, because the family key
  was never inserted. Start from one of the two constructors, both of which
  pre-populate `Proportional` and `Monospace` keys with empty `Vec`s.
- **Forgetting `font_data` values are `Arc<FontData>`, not bare `FontData`** —
  `fonts.font_data.insert(name, FontData::from_static(...))` fails to compile;
  wrap it in `std::sync::Arc::new(...)`.
- **Embedding an un-subsetted CJK/emoji font "just in case"** — see
  [CJK, emoji, and fallback fonts](#cjk-emoji-and-fallback-fonts); this is the
  single biggest avoidable contributor to bloated release binaries in font-heavy
  egui apps.
- **Confusing `set_fonts`'s replace semantics with `add_font`'s additive
  semantics** — calling `set_fonts` with a hand-built `FontDefinitions` that omits
  the bundled fonts silently drops emoji/Latin fallback coverage you were
  previously getting "for free" from `FontDefinitions::default()`.
