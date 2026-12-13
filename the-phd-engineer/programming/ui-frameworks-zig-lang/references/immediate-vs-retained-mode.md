# Immediate vs retained mode — the architecture decision underneath every Zig GUI choice

Every trade-off in `SKILL.md`'s decision table traces back to one question: does the library
keep a persistent object for each widget between frames, or does it rebuild the whole UI from
scratch every time it draws? Answer that first; the rest (binary size, native look, how hard
state bugs are to write, how hard "show a dialog from an async callback" is) follows from it
mechanically.

## Retained mode — the traditional model

Retained-mode toolkits (GTK, Win32, Cocoa/AppKit, and Capy's abstraction over all three) build
a tree of persistent objects once — a `Button`, a `Window`, a `TextArea` — and keep them alive
in memory for the life of the UI. You mutate properties on those objects (`button.setLabel(...)`,
`checkbox.checked = true`) and the toolkit's own event loop and layout engine figure out what
changed and repaints only that. This is what "native controls" *means*: the OS's real widget
objects are what's on screen, so you get the OS's accessibility tree, OS-native text input
(IME composition, spell-check), and pixel-perfect OS look-and-feel for free — Capy's entire
value proposition is exactly this.

The cost is a **synchronization problem**: your application's data model and the widget tree
are now two separate copies of the truth that must be kept consistent by hand. Forget to call
`checkbox.setChecked(newValue)` after a background job changes the underlying setting, and the
UI silently lies to the user. This class of bug — "the model says X, the widget tree still
shows Y" — is the single most common source of GUI bugs in large retained-mode codebases, and
it's exactly what immediate mode was invented to eliminate.

## Immediate mode — rebuild every frame

Immediate-mode GUIs (IMGUIs) — DVUI and Knots — take the opposite bet: there is no persistent
widget tree at all. Instead, a function call *is* the widget: calling `dvui.button(...)` inside
your per-frame `frame()` function simultaneously processes this frame's input events for that
button, draws it, and returns whether it was clicked this frame — all three in one call, every
single frame (typically 60 fps or more), whether or not anything changed. DVUI's own docs put
it plainly:

> "Widgets are not stored between frames like in traditional GUI toolkits (GTK, Win32, Cocoa).
> ... `dvui.button()` processes input events, draws the button on the screen, and returns true
> if a button click happened this frame."

```zig
if (dvui.button(@src(), "Ok", .{}, .{})) {
    dialog.close();
}
```

Because the whole UI is reconstructed from your application's own state every frame, there is
no second copy of the truth to desync — the checkbox you draw this frame reads `myBool` this
frame, full stop. This is the actual mechanism behind "immediate mode eliminates state-sync
bugs," not a marketing claim: there is structurally nowhere for a stale widget to hide, because
no widget survives past the frame it was drawn in.

### The `@src()` identity trick

A practical question immediate-mode GUIs have to solve: if a button is just a function call
with no persistent object, how does the library remember *which* button has keyboard focus, or
that *this* text field's cursor is at position 7, across frames? DVUI's answer — and this is
Zig-specific, worth knowing if you've only seen Dear ImGui's string-ID or egui's `Id::new`
approach — is `@src()`, the builtin that captures the call site's `std.builtin.SourceLocation`
(file, function, line, column) as a compile-time value. That source location, not the widget's
on-screen content, is the widget's stable identity across frames, which is why every DVUI
widget call's first argument is `@src()`: it is quietly doing the same job Dear ImGui's
`PushID`/`##` suffixes or egui's explicit `Id` do, but derived automatically from where you
wrote the call instead of a string you have to keep unique by hand.

### Where immediate mode still needs a retained escape hatch

DVUI's own documentation is honest about the model's limits, and the fix is instructive. Its
listed drawback: "Hard to do fire-and-forget" — e.g., a background job wants to pop up an error
dialog, but the code that would draw it doesn't run again next frame (it already returned).
DVUI's answer isn't to abandon immediate mode; it's to carve out **"a retained mode space for
dialogs and toasts"** — a small, explicitly retained sub-system inside an otherwise immediate
library, specifically for the handful of UI elements (modals, toasts, anything triggered by
code outside the frame loop) where "redraw everything every frame" genuinely doesn't fit.
Treat this as the general pattern, not a DVUI quirk: pure immediate mode and pure retained mode
are the two ends of a spectrum, and production libraries on either end usually borrow a little
from the other for the cases that don't fit cleanly.

## The third shape: Zylix's "central brain"

Zylix doesn't sit cleanly on the immediate/retained axis above — it splits the *retained tree*
itself across a language boundary. The actual widget tree that's on screen is a real native
one (a SwiftUI view hierarchy, a Jetpack Compose composition, a GTK4 widget tree, a WinUI 3
visual tree) — so from the OS's perspective it's retained-mode, same as Capy. But unlike Capy,
Zylix's Zig core doesn't call OS widget-construction functions directly. Instead — verified
from its own source — the Zig core owns a generic `Store(AppState)`, computes a `Diff(AppState)`
between frames/updates, and exposes both through an `extern struct ABIState` for C interop:

```zig
// core/src/state.zig (kotsutsumi/zylix, verified)
pub const ABIState = extern struct {
    version: u64,
    screen: u32,
    loading: bool,
    error_message: ?[*:0]const u8,
    view_data: ?*const anyopaque,
    view_data_size: usize,
};
```

Each native platform shell then reads that diff over the C ABI and applies it to its *own*
native retained tree. So the widget tree a user actually sees is 100% native and retained on
every platform, but the single source of truth for *what changed* lives once, in Zig, instead
of being duplicated per platform. It's a legitimate third architecture — "retained mode with
the diffing brain centralized and the tree distributed" — not immediate mode at all, despite
superficially resembling a virtual-DOM diffing library (React, or web frontend frameworks) more
than it resembles DVUI or Capy. See `references/zylix-central-brain-wrapper.md` for the full
picture, including why the claimed maturity of that native-shell code should be verified
independently per platform.

## Which one costs you less, concretely

| | Immediate mode (DVUI, Knots) | Retained/native (Capy) | Central brain (Zylix) |
|---|---|---|---|
| State-sync bugs | Structurally can't happen — UI reads live state every frame | Your responsibility every mutation site | Your responsibility inside the Zig `Store`, but the *shell* sync is generated from a diff, not hand-written |
| Native OS look/accessibility | No — you're drawing your own pixels (DVUI has opt-in AccessKit integration to claw some of this back) | Yes — real OS controls | Yes — real OS controls, per platform |
| Per-frame cost | Whole visible UI's worth of function calls every frame — cheap if your per-frame code is cheap, not free by default | Only touched properties repaint | Only the diffed delta crosses the ABI boundary; native side still repaints only what changed |
| "Fire and forget" (dialog from a background thread) | Awkward — needs a retained sub-system (see above) | Natural — just mutate the object | Natural on the native side once the diff arrives |
| Cross-platform code reuse | Full UI code is one Zig codebase | Full UI code is one Zig codebase (same API, different backend) | Only *state/logic* is shared Zig; UI layout code is rewritten per platform (SwiftUI/Compose/GTK4/WinUI/HTML) |

The practical rule from `SKILL.md`: reach for immediate mode (DVUI) when you're building the
UI and the logic together as one person/team and want to move fast without a second state copy
to maintain; reach for retained/native (Capy) when native OS look-and-feel and accessibility
matter more than development speed and you can tolerate its current Zig-version lag; reach for
a central-brain split (Zylix) only if you already need genuinely-native UI on several platforms
*and* are prepared to hand-write real platform UI code (Swift/Kotlin/GTK/WinUI) around a shared
Zig core — it does not save you from writing platform UI code, it only saves you from
duplicating application *state* logic across platforms.
