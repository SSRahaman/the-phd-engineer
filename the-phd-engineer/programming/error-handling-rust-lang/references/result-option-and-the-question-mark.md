# `Result`, `Option`, and the `?` operator

The mechanics in this file are the foundation everything else in this
collection sits on. Source: [The Rust Programming Language, ch. 9](https://doc.rust-lang.org/book/ch09-00-error-handling.html),
verified against the current stable Book (2026-07-19).

## The two enums

```rust
enum Result<T, E> {
    Ok(T),
    Err(E),
}

enum Option<T> {
    Some(T),
    None,
}
```

`Result<T, E>` is for "this operation can fail, and here's why." `Option<T>`
is for "this value can be absent, with no reason attached." Don't reach for
`Result<T, ()>` when you mean `Option<T>`, and don't reach for
`Option<T>` when a caller will need to know *why* something was missing.

Both are `#[must_use]` — the compiler warns if you drop a `Result`/`Option`
on the floor without inspecting it. That warning is load-bearing; don't
silence it with `let _ = ...` unless you've genuinely decided the outcome
doesn't matter.

## `match`, then the shortcuts

The exhaustive form, straight from the Book:

```rust
use std::fs::File;

fn main() {
    let greeting_file_result = File::open("hello.txt");

    let greeting_file = match greeting_file_result {
        Ok(file) => file,
        Err(error) => panic!("Problem opening the file: {error:?}"),
    };
}
```

Branching on the *kind* of `io::Error` via `.kind()`:

```rust
use std::fs::File;
use std::io::ErrorKind;

fn main() {
    let greeting_file_result = File::open("hello.txt");

    let greeting_file = match greeting_file_result {
        Ok(file) => file,
        Err(error) => match error.kind() {
            ErrorKind::NotFound => match File::create("hello.txt") {
                Ok(fc) => fc,
                Err(e) => panic!("Problem creating the file: {e:?}"),
            },
            _ => panic!("Problem opening the file: {error:?}"),
        },
    };
}
```

Once you don't need to branch on the error, `unwrap`/`expect` are the
match's shortcut form — see `references/panics-unwrap-expect-and-validated-types.md`
for when that's appropriate.

## Common combinators (all in `std`, all stable)

These replace a lot of hand-written `match` blocks. None of them require a
dependency:

| Method | On | Does |
|---|---|---|
| `.map(f)` | `Result<T,E>`, `Option<T>` | Transform the `Ok`/`Some` value, pass `Err`/`None` through untouched |
| `.map_err(f)` | `Result<T,E>` | Transform the `Err` value — the workhorse for converting one error type into another without `?` |
| `.and_then(f)` | `Result<T,E>`, `Option<T>` | Chain a fallible step; flattens instead of nesting `Result<Result<T,E>,E>` |
| `.ok()` | `Result<T,E>` | Discard the error, get `Option<T>` — use when you only care that it worked |
| `.ok_or(e)` / `.ok_or_else(f)` | `Option<T>` | Promote `None` to a concrete `Err(e)` — the standard way to turn a missing-value check into a typed error |
| `.unwrap_or(default)` / `.unwrap_or_else(f)` / `.unwrap_or_default()` | both | Supply a fallback instead of panicking |
| `.inspect(f)` / `.inspect_err(f)` | both (stable since 1.76) | Side-effect (e.g. logging) without consuming the value — useful for tracing an error as it passes through without swallowing it |

## The `?` operator

```rust
use std::fs::File;
use std::io::{self, Read};

fn read_username_from_file() -> Result<String, io::Error> {
    let mut username_file = File::open("hello.txt")?;
    let mut username = String::new();
    username_file.read_to_string(&mut username)?;
    Ok(username)
}
```

`expr?` is shorthand for: if `expr` is `Ok(v)`, evaluate to `v`; if it's
`Err(e)`, **return early** with `Err(From::from(e))` — converting `e` into the
enclosing function's error type via `From`. That automatic conversion is the
single most important fact about `?`: it is not just "unwrap or return," it
is "unwrap or return *after converting through `From`*." This is exactly the
mechanism `thiserror`'s `#[from]` attribute automates (see
`references/thiserror-for-libraries.md`).

`?` also works on `Option<T>` inside a function returning `Option`:

```rust
fn last_char_of_first_line(text: &str) -> Option<char> {
    text.lines().next()?.chars().last()
}
```

`?` requires the enclosing function to return a type implementing
`FromResidual` — in practice, `Result<_, E>` or `Option<_>`. You cannot use it
in a `fn main()` returning `()`:

```rust
fn main() {
    let greeting_file = File::open("hello.txt")?; // compile error
}
```

The fix used constantly in real binaries — change `main`'s return type:

```rust
use std::error::Error;
use std::fs::File;

fn main() -> Result<(), Box<dyn Error>> {
    let greeting_file = File::open("hello.txt")?;
    Ok(())
}
```

The runtime treats `Ok(())` as exit code 0 and any `Err` as a nonzero exit,
printing the `Debug` representation of the error. `Box<dyn Error>` is the
"I don't care what kind, just make it compile" escape hatch — it works for
*any* type implementing `std::error::Error`, but nobody downstream can match
on it. Real applications almost always use `anyhow::Result<()>` here instead
(see `references/anyhow-for-applications.md`) because its `Debug` impl prints
a much better report than the default one.

## `From`-based unification across multiple source error types

The pattern that matters most in practice: a function that can fail two
different ways, unified into one return type purely through `From` impls (no
macro, so you can see exactly what `#[from]`/`?` are doing under the hood):

```rust
use std::fmt;
use std::fs;
use std::io;
use std::num::ParseIntError;

#[derive(Debug)]
enum AppError {
    Io(io::Error),
    Parse(ParseIntError),
}

impl fmt::Display for AppError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            AppError::Io(e) => write!(f, "io error: {e}"),
            AppError::Parse(e) => write!(f, "parse error: {e}"),
        }
    }
}

impl std::error::Error for AppError {}

impl From<io::Error> for AppError {
    fn from(e: io::Error) -> Self {
        AppError::Io(e)
    }
}

impl From<ParseIntError> for AppError {
    fn from(e: ParseIntError) -> Self {
        AppError::Parse(e)
    }
}

fn read_count(path: &str) -> Result<u32, AppError> {
    let text = fs::read_to_string(path)?; // io::Error -> AppError via From
    let count: u32 = text.trim().parse()?; // ParseIntError -> AppError via From
    Ok(count)
}
```

```toml
# Cargo.toml — no dependencies, std only
[package]
name = "question-mark-demo"
version = "0.1.0"
edition = "2024"
```

Two `?` calls, two completely unrelated source error types
(`std::io::Error`, `std::num::ParseIntError`), one return type — because each
has a `From` impl targeting `AppError`. This is the whole trick. `thiserror`'s
`#[from]` on an enum variant generates exactly the `impl From<SourceErr> for
AppError` block shown above; it doesn't change what `?` does at all.

## Gotcha

`?` only compiles if the target error type has (or can derive, via `From`) a
conversion from the source error. If you see `` the trait `From<X>` is not
implemented for `Y` `` at a `?` call site, you're missing either a `#[from]`
field, a manual `impl From<X> for Y`, or an explicit `.map_err(Y::from)` /
`.map_err(|e| Y::Variant(e))` before the `?`.
