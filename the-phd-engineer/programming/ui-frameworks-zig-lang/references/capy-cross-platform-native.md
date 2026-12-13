# Capy — cross-platform native-OS-control abstraction

Repo: [`capy-ui/capy`](https://github.com/capy-ui/capy) · License: MPL-2.0 · Verified
2026-07-19: **2,665★** (the highest star count of the four main contenders), 98 forks, ~27
contributors, 25 open issues. **Targets Zig `0.14.1`** — two stable releases behind current
(0.16.0). Last tagged release is **`v0.3.0`, published 2023-02-12** — over three years with no
formal release, though commits continued past that; last push was **2025-12-25** (~7 months
before this verification). The project's own README states, unambiguously, in its opening
lines: *"As of now, Capy is NOT ready for use in production as I'm still making breaking
changes."*

Read that alongside the star count deliberately: Capy has more stars than DVUI, Zylix, and
Knots combined, but stars accumulate over a repo's entire history (Capy is the oldest of the
four, created 2021-03-24) — they say nothing about whether it's safe to build on *today*. Judge
it on the Zig-version pin and the commit/release cadence above, not the star count.

## What it is

Capy is a **declarative wrapper around real OS-native controls** — unlike DVUI, it does not
draw its own pixels; a `capy.button(...)` becomes an actual `Button` HWND on Windows, a real
GTK4 `GtkButton` on Linux, an actual DOM element on the web target. That's the whole value
proposition: OS-native look, OS-native accessibility tooling compatibility, and (per the
README) example binaries under 2 MB — "smaller than 'hello world' in Go."

## The Zig-version pin, explained

The README addresses this directly: *"Capy targets Zig version `0.14.1`, the plan is to return
to [Nominated Zig versions](https://machengine.org/docs/nominated-zig/) once a new one is
published."* "Nominated Zig version" is a convention from the Mach game engine project — a
specific Zig commit/release the Mach ecosystem jointly agrees to track, precisely because
tracking every Zig `master` breakage independently is too expensive for a small maintainer
group. Capy borrowing that concept tells you two things: it has historically synced its Zig
support to whatever Mach-adjacent tooling was doing, and as of this verification that sync has
not caught up past 0.14.1 to Zig's current 0.16.0. If you need Capy today, budget real time for
porting `build.zig`/`build.zig.zon` and any breaking `std` API changes yourself, or pin your
whole toolchain to 0.14.1 to avoid the port entirely.

## Install

```sh
# fastest path: clone the starter template, which has build.zig/build.zig.zon already wired
git clone https://github.com/capy-ui/capy-template
```

Otherwise, follow [capy-ui.org/docs/getting-started/installation](https://capy-ui.org/docs/getting-started/installation)
to wire `capy` as a manual `build.zig.zon` dependency. Community support: the `#capy-ui` Matrix
channel, or `#gui-dev` on the Zig Discord.

## Minimal example (verified, from the repo's own README)

```zig
const capy = @import("capy");
const std = @import("std");
pub usingnamespace capy.cross_platform;

pub fn main() !void {
    try capy.init();
    defer capy.deinit();

    var window = try capy.Window.init();
    try window.set(
        capy.column(.{ .spacing = 10 }, .{ // 10px spacing between each column's element
            capy.row(.{ .spacing = 5 }, .{ // 5px spacing between each row's element
                capy.button(.{ .label = "Save", .onclick = @ptrCast(&buttonClicked) }),
                capy.button(.{ .label = "Run", .onclick = @ptrCast(&buttonClicked) }),
            }),
            // 'expanded' means the widget takes all the space it can in its parent
            capy.expanded(
                capy.textArea(.{ .text = "Hello World!" }),
            ),
        }),
    );

    window.setPreferredSize(800, 600);
    window.show();
    capy.runEventLoop();
}

fn buttonClicked(button: *capy.Button) !void {
    std.log.info("You clicked the button with text {s}", .{button.getLabel()});
}
```

Note the shape: widget parameters are anonymous structs (`.{ .label = "Save" }`), layout
containers (`column`, `row`) take a tuple of children directly, and `capy.expanded(...)` wraps
a widget to claim all remaining space in its parent — a `Flex`/`flexGrow`-like primitive. This
is retained mode: `window.set(...)` builds the tree once, and it stays alive (and native) for
the life of the window; see `references/immediate-vs-retained-mode.md` for how that differs
structurally from DVUI's per-frame model.

## Supported platforms (as of this verification)

A platform only counts as "supported" per Capy's own bar if it can be cross-compiled to *from
every other supported OS* — a stricter standard than "builds on its own host."

| Platform | Status |
|---|---|
| Windows x86_64 / i386 | Working |
| Linux x86_64 / i386 / aarch64 | Working |
| FreeBSD x86_64 | Working |
| WebAssembly | Working |
| Android | Experimental |
| macOS (M1, x86_64) | Planned, not yet working |
| iOS | Planned, not yet working |

Linux uses **GTK4** specifically, not a lighter/older GTK, and the README explains why in terms
worth repeating accurately rather than summarizing away: *"As there's no 'official' GUI library
for Linux, GTK 4 has been chosen as it is the one that works and can be configured on the most
distros. It's also the reason Libadwaita won't be adopted, as it's meant for GNOME and GNOME
only by disallowing styling and integration with other DEs."* — i.e. Capy deliberately avoided
Libadwaita (GNOME's opinionated GTK4 theme layer) specifically to preserve cross-desktop-
environment styling flexibility.

## Component support matrix (per backend — verified from the README)

This is the table to check before assuming "Capy supports X" — support is per backend, and
macOS is visibly the least-developed target (recall it's still "planned," so this table mostly
documents win32/GTK/Android/wasm today):

| Component | win32 | macOS | GTK | Android | wasm |
|---|---|---|---|---|---|
| Button | Yes | Yes | Yes | Yes | Yes |
| Canvas | No | No | Yes | Yes | Yes |
| CheckBox | Yes | No | Yes | No | No |
| Dropdown | Yes | No | Yes | No | No |
| Image | No | No | Yes | No | Yes |
| Label | Yes | Yes | Yes | Yes | Yes |
| Menu | No | No | No | No | No |
| Navigation | No | No | No | No | No |
| NavigationSidebar | No | No | Yes | No | No |
| Scrollable | Yes | No | Yes | No | No |
| Slider | Yes | No | Yes | No | Yes |
| Tabs | Yes | No | Yes | No | No |
| TextArea | Yes | No | Yes | No | No |
| TextField | Yes | No | Yes | Yes | Yes |
| Window | Yes | Yes | Yes | Yes | Yes |

Menu and Navigation aren't implemented on *any* backend yet as of this verification — plan
around their absence rather than assuming a near-term fix.

## When to still reach for it

Only when you specifically need **real OS-native widgets** (not custom-drawn ones like DVUI
produces) and either (a) can pin your entire project to Zig 0.14.1, or (b) are willing to spend
real time porting Capy's `build.zig`/`build.zig.zon` and any breaking `std` calls forward to
0.16.0 yourself before you start on your actual app. Don't pick it expecting current-Zig
compatibility or macOS support out of the box — both are explicitly not there yet. For
comparison against DVUI, Zylix, and Knots, see the decision table in `SKILL.md`.
