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
- **The passphrase of a backup's credentials file goes the same way** (`PASSPHRASE` in `flags.mjs`), but it is
  not a secret of the store: `setup.sh` asks for it by the same line, uses it and forgets it. Keep it out of
  `TYPED_SECRETS`, which `lib/secrets.sh` has to know.
- **A backup replaces a dashboard only after a typed word.** On a Mac that has one, `flags.mjs` gives
  `--replace-data` when the person typed `replace`, and an error for that field otherwise.
- **`setup.sh` is the authority.** `flags.mjs` repeats its checks only so the page can point at the
  field. A value that passes here and not there stops the run with setup.sh's own message.
- **Field names.** Every `<input name>` on the page is read by `flags.mjs` and the other way round
  (`test/macmini.test.ts`).
- **The database is chosen once.** New installs select PostgreSQL. The page also offers SQLite (`db` in `flags.mjs`,
  one line each on the page). After an install the page shows the installed one and disables the
  other, and `flags.mjs` refuses a change with the same words as `setup.sh`: move the data first
  (`../README.md`, "Move the data"). `--db` is always passed, so a re-run never falls back to
  the default.
- **Lifetime.** One run at a time. The server stops 15 s after an install that finished with 0, on
  `POST /api/close` (refused while a run goes), on SIGINT/SIGTERM/SIGHUP, or after
  `PHD_WIZARD_IDLE_SECONDS` (1800) with no request and nothing running.

## Tests

`test/run.sh` section 13 starts the wizard through the `.command` file on macOS, reads the address
from the file `open` was given, and drives it with `curl`: refusals (no key, wrong key, foreign
Host, `localhost`, foreign Origin, cross-site), the page and its headers, the state, plans with and
without errors, a dry run, a full install with three typed secrets while process arguments are
watched for them, the store's contents, and the close. macOS does not expose another process's
environment to this watcher; the source and test contracts still check that secrets travel on stdin.
Section 15 loads a made-up backup through the wizard: the preview reads it and changes nothing, the install
loads it, and the passphrase is in no argument and in no file.
`test/macmini.test.ts` checks
`flags.mjs` directly and the contracts between the files.

Both harness modes use `test/kit.sb`, a fresh folder under `/private/tmp` and loopback networking.
`--user` records requested owners in extended attributes. The administrator mode uses a test-only
helper to drop privileges to the fixture users without leaving the sandbox. The only executable
exempted from the sandbox is the read-only `/bin/ps` for the argument checks.

Chrome on macOS 27.0.1 displayed seven of the pages at 390, 820 and 1440 pixels. The first one, "New or a
backup", came later and was looked at in Chrome at 390, 1000 and 1440 pixels, in light and dark. Checks covered
keyboard navigation, focus, visibility of the active step, the review command, dry run and close.
The browser checks used sample volumes and service responses. Safari, Finder and VoiceOver remain
to be checked.

## File storage

Step 4 chooses database and backup disks. Step 5 puts all file destinations together. This Mac and
external SSD both use `fs`. The latter requires a selected, eligible volume. Google Cloud Storage
uses `gcs` with an existing bucket and a path to a local ADC configuration. Utho Noida uses `s3`
with the provider endpoint. The generic S3 fields accept another region or endpoint. Cloud choices
omit the files disk. The summary shows the provider and bucket or selected disk.
