# deploy/macmini/wizard — the setup wizard

**What it is:** `setup.sh`'s questions in a browser. `Setup PhD Engineer.command` → `setup.sh
wizard` → `node wizard/server.mjs --setup setup.sh --open`. The guide for the person is
[`../README.md`](../README.md) "The easy way"; this file is for whoever changes the code.

| File | What |
|---|---|
| `server.mjs` | The server: 127.0.0.1, a port the system picks, a one-time key. Serves the page, `GET /api/state` (`setup.sh facts`), `POST /api/plan`, `POST /api/run`, `GET /api/output` (long poll), `POST /api/close`. Node built-ins only |
| `flags.mjs` | Pure: the page's fields → `setup.sh` flags, plus the typed secrets by store name, plus errors by field. `commandLine()` quotes the command shown on the summary |
| `page.html`, `page.css`, `page.js` | The one page. The server puts the CSS and JS inline under one nonce; its CSP allows nothing else. The tokens and class names are `docs/ui-spec.md`'s |

## The rules that must not change

- **Who may call it** (`allowed()` in `server.mjs`): the one-time key (query `t` for the page, header
  `x-phd-wizard-key` for the API), `Host` exactly `127.0.0.1:<port>`, `Origin` absent or exactly
  `http://127.0.0.1:<port>`, no `X-Forwarded-Host`, and `Sec-Fetch-Site` absent or `same-origin` on
  `/api/`. The same idea as `localRequestOk` in `src/lib/auth/policy.ts`, stricter because this
  server changes the Mac.
- **The key never goes through argv.** `openInBrowser()` writes it into a 600 file in a 700 folder
  under your `$TMPDIR`, and `open` gets the file. Nothing the server prints holds it.
- **Secrets never go through argv, an environment, a file or a log.** `flags.mjs` puts them in
  `secrets`, never `args`. `setup.sh --secrets-on-stdin` prints `secret wanted: NAME (from the
  setup wizard)` when it needs one; the server writes that value, one line, to setup.sh's stdin and
  drops it. The line is a protocol: `SECRET_REQUEST` in `server.mjs` and `secret_from_tty` in
  `setup.sh` change together (`test/macmini.test.ts` holds them to each other).
- **`setup.sh` is the authority.** `flags.mjs` repeats its checks only so the page can point at the
  field. A value that passes here and not there stops the run with setup.sh's own message.
- **Field names.** Every `<input name>` on the page is read by `flags.mjs` and the other way round
  (`test/macmini.test.ts`).
- **The database is chosen once.** The page offers SQLite and PostgreSQL (`db` in `flags.mjs`,
  one line each on the page). After an install the page shows the installed one and disables the
  other, and `flags.mjs` refuses a change with the same words as `setup.sh`: move the data first
  (`../README.md`, "Move the data"). `--db` is always passed, so a re-run never falls back to
  the default.
- **Lifetime.** One run at a time. The server stops 15 s after an install that finished with 0, on
  `POST /api/close` (refused while a run goes), on SIGINT/SIGTERM/SIGHUP, or after
  `PHD_WIZARD_IDLE_SECONDS` (1800) with no request and nothing running.

## Tests

`test/run.sh` section 13 starts the wizard through the `.command` file on Linux, reads the address
from the file `open` was given, and drives it with `curl`: refusals (no key, wrong key, foreign
Host, `localhost`, foreign Origin, cross-site), the page and its headers, the state, plans with and
without errors, a dry run, a full install with three typed secrets while every process's `argv` and
environment are watched for them, the store's contents, and the close. `test/macmini.test.ts` checks
`flags.mjs` directly and the contracts between the files.

**Never rendered in a browser** (none on the build machine) and never run on a Mac.
