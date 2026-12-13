# Zylix — the "central brain" native wrapper

Repo: [`kotsutsumi/zylix`](https://github.com/kotsutsumi/zylix) · License: Apache-2.0 · Verified
2026-07-19: **61★**, 2 forks, 7 open issues, **only 2 contributors total** — the owner
(`kotsutsumi`) and `dependabot[bot]`. Repo created **2025-12-18** (~7 months old at this
verification). Requires **Zig 0.15.0+**. 24 tagged releases up to `v0.24.2` (2025-12-27), but
the last push was **2026-03-15** (~4 months before this verification) — a burst of early
activity that has since visibly slowed.

Read every maturity claim in this document, including Zylix's own, against that paragraph:
this is functionally a solo project, days old in ecosystem terms, describing parts of itself
as "Production Ready."

## The architecture, precisely

Zylix's pitch (and the reason it's interesting enough to cover despite the caveats above): one
Zig core owns application state and UI diffing, and native platform shells — real SwiftUI, real
Jetpack Compose, real GTK4, real WinUI 3, real HTML/JS — render the actual widget tree, wired to
the Zig core through a stable C ABI. The README's own architecture diagram:

```
┌─────────────────────────────────────────────────────────┐
│                    Your Application                      │
├─────────────────────────────────────────────────────────┤
│  SwiftUI  │ Compose │  GTK4  │ WinUI 3 │  HTML/JS       │
├───────────┴─────────┴────────┴─────────┴────────────────┤
│                      C ABI Layer                         │
├─────────────────────────────────────────────────────────┤
│                    Zylix Core (Zig)                      │
│  Virtual DOM │ State │ Events │ Diff │ Scheduler        │
└─────────────────────────────────────────────────────────┘
```

This is real, working code, not just a diagram — verified directly from `core/src/state.zig`:

```zig
//! State Management Module
//!
//! Manages all application state in Zylix Core.
//! State is owned entirely by Zig and exposed read-only to platform shells.

const std = @import("std");
const events = @import("events.zig");
const store_mod = @import("store.zig");
const diff_mod = @import("diff.zig");
const arena_mod = @import("arena.zig");

pub const Store = store_mod.Store;
pub const Diff = diff_mod.Diff;
pub const Arena = arena_mod.Arena;

/// ABI-compatible state structure for C interop
pub const ABIState = extern struct {
    version: u64,
    screen: u32,
    loading: bool,
    error_message: ?[*:0]const u8,
    view_data: ?*const anyopaque,
    view_data_size: usize,
};
```

`Store(AppState)` holds the canonical state; `Diff(AppState)` computes what changed since the
last frame/update; `ABIState` is the `extern struct` boundary a Swift/Kotlin/GTK/WinUI shell
reads across the C ABI. `core/src/component.zig` separately defines the shared widget
vocabulary each native shell renders against — a large `ComponentType` enum (verified excerpt;
the full enum continues well past what's shown here with Navigation/Feedback/Data-Display
categories):

```zig
pub const ComponentType = enum(u8) {
    // Basic Components (0-9)
    container = 0, text = 1, button = 2, input = 3, image = 4,
    link = 5, list = 6, list_item = 7, heading = 8, paragraph = 9,
    // Form Components (10-20)
    select = 10, checkbox = 11, radio = 12, textarea = 13, toggle_switch = 14,
    slider = 15, date_picker = 16, time_picker = 17, file_input = 18,
    color_picker = 19, form = 20,
    // Layout Components (21-28)
    stack = 21, grid = 22, scroll_view = 23, spacer = 24, divider = 25,
    card = 26, aspect_ratio = 27, safe_area = 28,
    // ... nav_bar, tab_bar, drawer, alert, toast, modal, and more follow
};
```

Important nuance for anyone evaluating this: **the Zig core does not lay out UI.** Unlike DVUI
or Capy, you don't write `zylix.button(...)` calls in Zig to build a screen. Zig owns state,
diffing, and event routing; the actual widget *layout code* is written per-platform, in that
platform's own native language (SwiftUI Views in Swift, `@Composable` functions in Kotlin, GTK4
widget trees in C, XAML/C# for WinUI). Zylix does not save you from writing five native UIs — it
saves you from duplicating your *application logic* five times.

## Platform status (self-reported by the project — verify independently)

| Platform | Native framework | Status (per Zylix's own README) | Notes |
|---|---|---|---|
| Web/WASM | HTML/JavaScript | "Production Ready" | Full Zig-core integration + JS SDK |
| iOS | SwiftUI | "Production Ready" | `ZylixSwift` package, C FFI |
| macOS | SwiftUI | "Production Ready" | Shares the `ZylixSwift` package with iOS |
| watchOS | SwiftUI | In Development | Companion app + driver support |
| Android | Jetpack Compose | In Development | UI demo only; JNI wiring pending |
| Linux | GTK4 | In Development | Build infrastructure ready, app incomplete |
| Windows | WinUI 3 | In Development | Build infrastructure ready, app incomplete |

Treat the three "Production Ready" labels with real skepticism, not just polite caution: they
are self-assigned by a single contributor on a seven-month-old repository with 61 stars and no
evidence in the repo of independent production adopters. "Production Ready" here most likely
means "the happy path works end-to-end in the maintainer's own testing," which is a materially
different claim from "hardened by real production traffic." Verify the actual behavior yourself
on the platform you care about before trusting the label.

## A scope signal worth knowing about

`core/src/` (verified directory listing, 2026-07-19) contains not just UI-relevant files
(`vdom.zig`, `component.zig`, `state.zig`, `diff.zig`, `layout.zig`, `css.zig`, `router.zig`,
`hot_reload.zig`, `scheduler.zig`) but also top-level subdirectories for: `ai/`, `animation/`,
`benchmark/`, `cli/`, `database/`, `device/`, `edge/`, `excel/`, `game/`, `gesture/`,
`graphics3d/`, `integration/`, `mbaas/`, `nodeflow/`, `pdf/`, `perf/`, `server/`, `test/`,
`tooling/`.

That is an enormous surface area — AI integration, a database layer, mobile-backend-as-a-
service, Excel/PDF generation, a game module, 3D graphics, particle systems — claimed by one
person in roughly seven months, layered on top of the UI framework this skill is actually
evaluating Zylix for. Read that as a signal to scope your own trust narrowly: even if the UI
core (`vdom.zig`/`component.zig`/`state.zig`/`diff.zig`) turns out to be solid, breadth this
wide from a single maintainer is a reason to independently verify any specific module before
depending on it, not a reason for extra confidence.

## Working with it

```bash
# Build the core library
cd core && zig build

# Run the core's own test suite
cd core && zig build test-lib --summary all

# Cross-compile targets used by the platform shells
cd core && zig build -Dtarget=wasm32-freestanding        # Web
cd core && zig build -Dtarget=aarch64-macos               # iOS/macOS (Apple Silicon)
cd core && zig build -Dtarget=aarch64-linux-android        # Android
```

The JavaScript SDK (`npm install zylix`) is the most turnkey path if you only care about the
Web/WASM target, which is also the platform with the most complete integration:

```javascript
import { init, state, todo } from 'zylix';

await init('node_modules/zylix/wasm/zylix.wasm');

state.increment();
console.log(state.getCounter()); // 1

todo.init();
todo.add('Learn Zylix');
console.log(todo.getCount()); // 1
```

Note the README's own admission that the project is tracking Zig 0.15.x specifically and calls
out breaking `std` API differences from older Zig versions (`ArrayList` initialization via
`.{}`, allocator passed explicitly to `deinit()`/`append()`) as something contributors need to
know — another concrete sign of how much churn a Zig UI project absorbs just from the language
itself, independent of its own feature work.

## When to reach for it — and when not to

Worth prototyping with if the "one Zig core, fully-native UI on 5+ platforms" pitch solves a
real problem you have, and you can accept a bus factor of one plus unverified maturity claims
on the platforms marked "Production Ready" above. Not a reasonable default for anything
client-facing or revenue-bearing yet — there is no evidence base beyond the maintainer's own
word, and the project's ambition (spanning ai/db/mbaas/pdf modules well outside UI) is a
caution sign about how deeply any single area has actually been hardened. Compare directly
against DVUI (broad community, current Zig) and Capy (older, more starred, but also
single-Zig-version-pinned) in `SKILL.md`'s decision table before committing to it.
