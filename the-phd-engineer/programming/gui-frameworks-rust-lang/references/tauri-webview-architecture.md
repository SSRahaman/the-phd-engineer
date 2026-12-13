# Tauri — webview architecture, IPC, capabilities, mobile, and plugins

Contents: [Core architecture](#core-architecture) ·
[Project layout](#project-layout) ·
[Commands and IPC](#commands-and-ipc) ·
[Events](#events) ·
[The capabilities/permissions/scopes security model](#the-capabilitiespermissionsscopes-security-model) ·
[Official plugin ecosystem](#official-plugin-ecosystem) ·
[Mobile (iOS/Android)](#mobile-iosandroid) ·
[Bundling, signing, and the updater](#bundling-signing-and-the-updater) ·
[Platform gotchas](#platform-gotchas) ·
[Pitfalls](#pitfalls)

Verified against `tauri` **2.11.5**, `@tauri-apps/cli` **2.11.4**, `wry` **0.55.1**, `tao`
**0.35.3** (all 2026-07-01) and the official docs at v2.tauri.app. Tauri 1.x is
end-of-life-in-practice for new projects; everything below is v2.

## Core architecture

Tauri has no rendering code of its own — it's a Rust "Core" process that opens a native
OS webview and bridges it to Rust. The workspace is layered:

| Crate | Role |
|---|---|
| `tauri` | The crate you depend on directly — unifies runtime, macros, config, and the public API (`Builder`, `command`, `State`, `AppHandle`, …). |
| `tauri-runtime` | Abstraction layer between Tauri's API and the underlying webview/windowing library — in principle swappable, in practice WRY/TAO is the only shipped implementation. |
| `tauri-runtime-wry` | The concrete WRY-backed implementation of `tauri-runtime`; handles OS-level details like printing and monitor detection. |
| `tauri-macros` | Proc macros: `#[tauri::command]`, `generate_handler!`, `generate_context!`. |
| `tauri-utils` | Shared utilities: config parsing (`tauri.conf.json`), CSP injection, asset resolution. |
| `tauri-build` | Applies build-time codegen (invoked from your `build.rs`). |
| **WRY** | Cross-platform webview wrapper — picks WebView2 (Windows), WKWebView (macOS/iOS), WebKitGTK (Linux), or the Android/iOS system webview, and gives Tauri one API to drive them all. |
| **TAO** | Window creation and management — a Tauri-maintained fork/superset of `winit` with menu bars, system trays, and other desktop chrome `winit` doesn't provide. |

The frontend (any HTML/CSS/JS — React, Svelte, plain JS, whatever) runs entirely inside
the webview WRY opened. It never touches Rust directly; it calls
`invoke()` from `@tauri-apps/api/core`, which serializes arguments to JSON, sends them
across the webview's message-passing IPC channel, and Tauri's Core process routes the call
to a registered `#[tauri::command]` function.

## Project layout

A Tauri project is two halves that build together: a normal frontend project (whatever
your framework's tooling produces static assets), and `src-tauri/`, a Cargo package:

```
my-app/
├── src/                    # frontend source (React/Svelte/vanilla/etc.)
├── src-tauri/
│   ├── Cargo.toml
│   ├── tauri.conf.json     # app config: window size, bundle identifier, CSP, plugins
│   ├── capabilities/       # permission grants — see below
│   │   └── default.json
│   ├── build.rs            # calls tauri_build::build()
│   └── src/
│       ├── lib.rs          # the run() entry point + your commands
│       └── main.rs         # thin wrapper: fn main() { app_lib::run(); }
└── package.json            # runs your frontend dev server / build
```

```toml
# src-tauri/Cargo.toml
[dependencies]
tauri = { version = "2", features = [] }
serde = { version = "1", features = ["derive"] }
serde_json = "1"

[build-dependencies]
tauri-build = { version = "2", features = [] }
```

## Commands and IPC

A command is a plain Rust function annotated `#[tauri::command]` and registered with
`generate_handler!`:

```rust
// src-tauri/src/lib.rs
#[tauri::command]
fn greet(name: &str) -> String {
    format!("Hello, {name}! You've been greeted from Rust.")
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![greet])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
```

```javascript
// frontend
import { invoke } from '@tauri-apps/api/core';

const message = await invoke('greet', { name: 'World' });
```

The `#[cfg_attr(mobile, tauri::mobile_entry_point)]` attribute matters on mobile targets —
without it, iOS/Android can't find the entry point. Commands can be `async fn` (they run
on Tokio under the hood) and can return `Result<T, E>` — an `Err` becomes a rejected
Promise on the JS side, so error handling stays idiomatic on both ends:

```rust
#[tauri::command]
async fn fetch_user(state: tauri::State<'_, AppState>, id: i64) -> Result<User, String> {
    state
        .db
        .fetch_user(id)
        .await
        .map_err(|e| e.to_string())   // typed errors should impl serde::Serialize instead
}
```

`tauri::State<'_, T>` is how you reach app-managed shared state (a DB pool, a config
struct, …) from inside a command — register it once with `.manage(app_state)` on the
`Builder`. One real limitation: commands defined in `lib.rs` **cannot be marked `pub`**
due to how Tauri's glue-code generation works — leave them private and let the macro do
the exporting.

## Events

Commands are request/response; **events** are for the opposite direction (Rust pushing to
the frontend) or broadcast-style communication:

```rust
// Rust: emit to every listening window
app.emit("download-progress", serde_json::json!({ "progress": 42 }))?;
```

```javascript
// Frontend: listen
import { listen } from '@tauri-apps/api/event';

const unlisten = await listen('download-progress', (event) => {
  console.log(event.payload.progress);
});
```

## The capabilities/permissions/scopes security model

This is Tauri 2's headline security change from v1: **v1 exposed every IPC command to
every window by default** (an "allowlist" opted commands *out*); **v2 is default-deny** —
nothing is reachable from the frontend until you explicitly grant it. Three layers:

- **Permissions** — named, versioned capability descriptors, usually one per API
  surface (`core:path:default`, `fs:allow-read-file`, a plugin's own permissions). Core
  and official plugins ship default permission sets; you can also hand-author custom
  permissions for your own commands.
- **Capabilities** — JSON files under `src-tauri/capabilities/` that bind a set of
  permissions to a set of windows/webviews. A real example (adapted from the official
  docs):

  ```json
  {
    "$schema": "../gen/schemas/desktop-schema.json",
    "identifier": "main-capability",
    "description": "Capability for the main window",
    "windows": ["main"],
    "permissions": [
      "core:path:default",
      "core:event:default",
      "core:window:default",
      "core:app:default",
      "core:resources:default",
      "core:menu:default",
      "core:tray:default",
      "core:window:allow-set-title"
    ]
  }
  ```

- **Scopes** — fine-grained constraints *within* a permission, e.g. which filesystem
  paths an `fs` permission actually allows, or which HTTP origins an `http` permission
  may reach. A capability can grant `fs:allow-read-file` but still scope it to only
  `$APPDATA/**`.

The permission resolver runs on every IPC call: it checks whether the calling window's
capabilities grant the requested command, and if scoped, checks the scope too. A denied
call doesn't panic or throw a compile error — it fails at the IPC boundary at runtime,
which is the single most common "why doesn't my command work" support question; see
Pitfalls.

## Official plugin ecosystem

All first-party plugins live in one repo, `tauri-apps/plugins-workspace`, and their major
version tracks Tauri's (a `2.x` plugin pairs with Tauri `2.x`). A representative subset —
verify the current full list at the repo, since plugins are added and occasionally
deprecated:

| Plugin | Purpose | Mobile |
|---|---|---|
| `tauri-plugin-fs` | Filesystem read/write, scoped by capability | ✓ |
| `tauri-plugin-dialog` | Native open/save file pickers, message dialogs | ✓ |
| `tauri-plugin-shell` | Spawn/execute external processes and open URLs | desktop-focused |
| `tauri-plugin-http` | `fetch`-like HTTP client from Rust or the frontend | ✓ |
| `tauri-plugin-notification` | OS notifications (also usable via the Notification Web API) | ✓ |
| `tauri-plugin-updater` | Signed auto-update checks and installation | desktop-focused |
| `tauri-plugin-store` | Simple persisted key-value JSON store | ✓ |
| `tauri-plugin-sql` | SQLite/MySQL/Postgres query interface | ✓ (SQLite) |
| `tauri-plugin-stronghold` | Encrypted secret storage (IOTA Stronghold-backed) | desktop-focused |
| `tauri-plugin-os`, `-process`, `-clipboard-manager`, `-global-shortcut`, `-window-state`, `-log`, `-single-instance`, `-deep-link`, `-autostart` | OS/system integration utilities | mostly desktop |
| `tauri-plugin-nfc`, `-biometric`, `-geolocation`, `-barcode-scanner`, `-haptics`, `-share` | Mobile-only device APIs | Android/iOS only |

Every plugin ships its own permission identifiers (`fs:allow-read-file`,
`dialog:allow-open`, …) that you add to a capability file the same way as core permissions.

## Mobile (iOS/Android)

Mobile has a **stable API surface since 2.0**, but the Tauri team has been explicit that
2.0 was a foundation release, not "mobile as a first-class citizen, fully at parity with
desktop" — some desktop plugins don't have mobile equivalents yet (check each plugin's
docs for platform support before depending on it for mobile).

```bash
# one-time platform setup (requires Xcode / Android Studio + NDK respectively)
cargo tauri ios init
cargo tauri android init

# dev loop, hot-reloading into a simulator/emulator or connected device
cargo tauri ios dev
cargo tauri android dev

# release builds
cargo tauri ios build
cargo tauri android build
```

The same `src-tauri/src/lib.rs` `run()` function is the entry point on every platform —
the `#[cfg_attr(mobile, tauri::mobile_entry_point)]` attribute shown earlier is what wires
it into iOS's/Android's respective native app-lifecycle boilerplate that `tauri ios/android
init` generates for you.

## Bundling, signing, and the updater

`cargo tauri build` invokes `tauri-bundler` to produce platform-native installers from
`tauri.conf.json`'s `bundle` section: `.app`/`.dmg` (macOS), `.msi`/NSIS `.exe` (Windows),
`.deb`/`.rpm`/`.AppImage` (Linux). Code signing is configured per platform in that same
section (`bundle.macOS.signingIdentity` for notarization, a certificate thumbprint for
Windows Authenticode). On Windows, `bundle.windows.webviewInstallMode` controls whether you
rely on the OS-shared "Evergreen" WebView2 runtime (small installer, auto-updates via
Windows Update/Edge) or bundle a fixed WebView2 version (larger installer, no dependency on
what's already on the machine).

`tauri-plugin-updater` implements signed auto-updates: generate a keypair with
`tauri signer generate`, sign each release artifact, and publish a JSON update manifest
(version, platform-specific download URLs, signatures). The app periodically checks the
manifest URL, verifies the Ed25519 signature before installing — never ship an updater
that skips signature verification, since it turns your update channel into a remote-code-
execution vector.

## Platform gotchas

- **Linux's webview is not bundled.** WebKitGTK is a *system* package on Linux — whatever
  version the user's distro ships is what renders your app. There is no way to pin a
  WebKitGTK version the way you can on Windows/macOS; test against your oldest supported
  distro/LTS, and expect real (not hypothetical) rendering differences across distros.
- **macOS's WKWebView is tied to the OS version**, similar in spirit to Linux but narrower
  in practice — Safari/WebKit features available to your app track what Apple shipped in
  that macOS release, not a version you control.
- **Windows requires the WebView2 runtime to be present.** It ships preinstalled on
  current Windows 10/11, but older or locked-down images may not have it — `bundle.
  windows.webviewInstallMode` lets you bundle it if you can't assume it's there.

## Pitfalls

- **A capability you forgot to grant fails silently from the developer's perspective.**
  The frontend gets a rejected promise, not a compile error — check the webview's devtools
  console for the specific permission-denied message, and review `capabilities/*.json` in
  code review the same way you'd review a Rust command's signature.
- **Commands in `lib.rs` cannot be `pub`.** This trips people who reflexively mark
  functions public; Tauri's codegen has a documented limitation here — leave them
  private, `generate_handler!` does the exporting for you.
- **Don't do CPU-heavy synchronous work inside a non-`async` command without thought.**
  Commands run on Tokio's blocking thread pool; a long synchronous command can starve
  other in-flight commands. Prefer `async fn` commands, or explicitly move CPU-bound work
  to `tokio::task::spawn_blocking` / a `rayon` pool.
- **The default Content-Security-Policy is a security feature, not boilerplate to
  delete.** Tightening (not disabling) `tauri.conf.json`'s `app.security.csp` matters
  because the webview *is* an HTML renderer — XSS in your frontend is a real, exploitable
  bug class here, unlike in a framework with no HTML/JS in the loop at all.
- **`devtools` are off by default in release builds.** Enable the `devtools` Cargo
  feature temporarily if you need to inspect a release build's webview — don't ship it
  enabled permanently, it's a debugging aid, not a production feature.
