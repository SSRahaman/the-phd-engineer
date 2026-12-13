# Iced — The Elm Architecture, `Task`, rendering, and testing

Contents: [The Elm Architecture](#the-elm-architecture) ·
[A complete minimal example](#a-complete-minimal-example) ·
[The `application` builder](#the-application-builder) ·
[`Task` — renamed from `Command`](#task--renamed-from-command) ·
[Subscriptions](#subscriptions) ·
[Rendering: wgpu and tiny-skia](#rendering-wgpu-and-tiny-skia) ·
[Custom widgets](#custom-widgets) ·
[Who ships on Iced](#who-ships-on-iced) ·
[0.14: testing, hot reload, reactive rendering](#014-testing-hot-reload-reactive-rendering) ·
[Web and mobile status](#web-and-mobile-status) ·
[Pitfalls](#pitfalls)

Verified against `iced` **0.14.0** (2025-12-07, MSRV **1.88.0**). Iced's public API has
changed meaningfully across 0.12 → 0.13 → 0.14 — treat any tutorial older than 0.13 as
describing a removed API shape (see Pitfalls).

## The Elm Architecture

Iced is a direct, statically-typed port of Elm's architecture to Rust: one owned `State`
type, one `Message` enum describing everything that can happen, one `update` function that
is the *only* place `State` is allowed to change, and one `view` function that describes
the UI as a fresh, cheap `Element` tree built from the current `State` — you never mutate a
widget directly. Iced's runtime diffs the `Element` tree `view` returns against its actual
retained widget tree and patches only what changed. This buys two things structurally: it's
impossible for the displayed UI to disagree with `State` (there is no path to mutate a
widget without going through `update`), and `update` is a plain, synchronous, easily unit-
tested function — no callbacks scattered across widget code to reason about.

## A complete minimal example

This is the real shape of Iced's own `examples/counter`, using the current (0.13+) free-
function entry point instead of the removed `Application`/`Sandbox` traits:

```rust
use iced::widget::{button, column, text, Column};
use iced::Center;

#[derive(Default)]
struct Counter {
    value: i64,
}

#[derive(Debug, Clone, Copy)]
enum Message {
    Increment,
    Decrement,
}

impl Counter {
    fn update(&mut self, message: Message) {
        match message {
            Message::Increment => self.value += 1,
            Message::Decrement => self.value -= 1,
        }
    }

    fn view(&self) -> Column<'_, Message> {
        column![
            button("Increment").on_press(Message::Increment),
            text(self.value).size(50),
            button("Decrement").on_press(Message::Decrement),
        ]
        .padding(20)
        .align_x(Center)
    }
}

pub fn main() -> iced::Result {
    iced::run(Counter::update, Counter::view)
}
```

`iced::run` is the simplest entry point: pass `update`/`view` as plain function pointers
(here, `Counter::update`/`Counter::view` bound methods) and Iced wires up the window, event
loop, and renderer for you. There's no `Application`/`Sandbox` trait to implement — those
existed in pre-0.13 Iced and are gone; if you find a tutorial implementing one, it predates
the current API.

## The `application` builder

`iced::run` covers a single untitled window with no theme/subscription customization. For
anything more, `iced::application(...)` returns a builder you configure with chained
methods before calling `.run()`:

```rust
iced::application(/* … */)
    .subscription(Counter::subscription)
    .theme(Counter::theme)
    .font(include_bytes!("../fonts/my-font.ttf").as_slice())
    .window_size((480.0, 320.0))
    .run()
```

**Verify the exact parameter list at `docs.rs/iced` for the version you pin** — the first
argument's shape has shifted across releases (0.13 took a window-title argument directly;
some 0.14-era documentation snippets suggest a separate boot/initialization function may
now occupy that slot). Don't copy an `application(...)` call from a blog post without
checking it against your pinned version's actual signature.

## `Task` — renamed from `Command`

`update` can optionally return a `Task<Message>` — Iced's own words: "a set of concurrent
actions to be performed by the runtime." This is the same concept older Iced tutorials call
`Command` (renamed to `Task` in **0.13**); if you see `Command` in a tutorial, mentally
substitute `Task`. `Task` supports functional composition (`map`, `chain`, `batch`) so you
can build up complex async workflows out of `update`'s ordinary synchronous return value:

```rust
use iced::Task;

#[derive(Debug, Clone)]
enum Message {
    FetchUser,
    UserFetched(Result<String, String>),
}

fn update(state: &mut State, message: Message) -> Task<Message> {
    match message {
        Message::FetchUser => {
            Task::perform(fetch_user(state.id), Message::UserFetched)
        }
        Message::UserFetched(result) => {
            state.user = result.ok();
            Task::none()
        }
    }
}

async fn fetch_user(id: u64) -> Result<String, String> {
    // any async HTTP client (reqwest, etc.) call goes here
    Ok(format!("user-{id}"))
}
```

`Task::perform(future, Message::Variant)` runs `future` on Iced's async runtime and wraps
its output back into a `Message` your `update` function handles on completion — this is
how you do network calls, file I/O, or any other `async` work without blocking the UI
thread. `Task::none()` is the equivalent of "no side effect," used constantly for the
common case of a purely synchronous state update.

## Subscriptions

Where `Task` is for one-shot async work triggered by a message, `Subscription<Message>` is
for **ongoing** external event streams your view should react to over time — keyboard/
window events, a timer tick, a WebSocket stream. An optional `subscription(state: &State)
-> Subscription<Message>` function (wired in via `.subscription(...)` on the `application`
builder) lets the set of active subscriptions itself depend on state; combine several with
`Subscription::batch`.

## Rendering: wgpu and tiny-skia

Iced's default feature set enables both `wgpu` (GPU-accelerated) and `tiny-skia` (CPU
software) renderer backends. At startup it tries `wgpu` first and falls back to
`tiny-skia` automatically if GPU initialization fails (e.g. no compatible adapter — common
in some CI/headless/VM environments). Force a specific backend with the `ICED_BACKEND`
environment variable (`ICED_BACKEND=wgpu` or `ICED_BACKEND=tiny-skia`) when you need
deterministic behavior, such as in a CI pipeline doing visual snapshot testing.

## Custom widgets

Beyond composing the built-in widget set, Iced exposes a lower-level `Widget` trait (under
`iced::advanced`) for hand-rolled custom widgets with full control over layout, drawing,
and event handling. This is meaningfully more advanced than composing `button`/`column`/
`text`, and its exact method surface moves between versions — reach for it only once
composition of built-ins genuinely can't express what you need, and check the current
`iced::advanced::Widget` docs for your pinned version rather than an older example.

## Who ships on Iced

**System76's COSMIC** desktop environment (the default DE on Pop!_OS) is built on Iced,
with `libcosmic` layering COSMIC-specific widgets and theming on top — the clearest
evidence in this collection's "newer contenders vs. proven" spectrum that Iced has a real
production track record beyond demos, not just a promising architecture.

## 0.14: testing, hot reload, reactive rendering

The 0.14 release (2025-12-07) added, per its release notes: **reactive rendering**
(redrawing only what changed rather than the whole frame, a performance-focused internal
change), **time-travel debugging**, **headless testing** support (drive a view and assert
on it without a real window — see the `iced_test` crate, used in Iced's own example test
suites), **input method** support (for CJK/IME text entry), concurrent image decode/upload,
**hot reloading**, smart scrollbars, and new widgets. Treat the specific mechanics of each
(especially hot reloading and time-travel debugging, which are newer and less
battle-tested) as worth reading the 0.14 changelog for directly if you plan to depend on
them — this reference intentionally doesn't invent API details beyond what's confirmed
above.

## Web and mobile status

- **Web**: an experimental runtime targets the DOM on top of `iced_core`, described
  upstream as "a very experimental, simple abstraction layer" — not the first-class,
  production-grade web target that egui or Dioxus offer.
- **Mobile**: no official iOS/Android support. Community experiments exist building on
  `rust-mobile`'s `NativeActivity`/`GameActivity` primitives, but there is no maintained,
  documented mobile target as of this writing — don't plan a mobile roadmap around Iced
  without a working proof-of-concept in hand first.

## Pitfalls

- **Old tutorials use a removed API.** Anything referencing `Application`/`Sandbox` traits
  or a bare `Command` type predates 0.13 — the concepts map onto `iced::run`/
  `iced::application` and `Task` respectively, but the exact trait-based shape is gone.
- **Don't block inside `update`.** `update` runs synchronously on the UI thread; any real
  I/O or CPU-heavy work belongs in a `Task::perform`'d `async fn`, not inline in `update`.
- **The wgpu→tiny-skia fallback is silent.** If your CI runs headless/without a GPU, Iced
  will quietly render with `tiny-skia` instead of `wgpu` — fine for correctness testing,
  but pin `ICED_BACKEND` explicitly if you're doing visual regression testing and need
  consistent rasterization between local dev and CI.
- **MSRV is 1.88.0 for 0.14** — don't assume an older Rust toolchain from a pre-0.14
  tutorial's stated requirements; check your CI's pinned Rust version.
- **Don't build a mobile or heavy-web roadmap on Iced today** without validating the
  specific target first — see [Web and mobile status](#web-and-mobile-status).
