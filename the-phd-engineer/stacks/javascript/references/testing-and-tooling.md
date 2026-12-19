# JavaScript — testing, linting, formatting and the module setup of a plain JavaScript project

This page says which test runner fits which code, how to test code that needs a browser, and how a framework-free project sets up modules, linting and formatting without a build step it does not need.

> Read on 2026-12-19: Node.js's `node:test` and modules pages (the docs for 26.15.1), Vitest's
> environment and browser-mode pages (docs at 5.1.2), and ESLint's v10 migration guide. Only the
> versions of Playwright, Biome, Prettier, jsdom and happy-dom were read, so their options are not
> described here; read each tool's own documentation before configuring it.

## Use what the project already has

Open `package.json` first: its `scripts`, `devDependencies`, `type` and `engines`. If the project
has a runner, a linter and a formatter, use them with their existing configuration. Everything
below is for a gap, or for a new project, and adding a tool is the owner's decision.

## The module setup

- **`"type": "module"` in `package.json`** makes `.js` files ES modules in Node.js. Without a
  `type` field, Node treats a `.js` file as CommonJS unless it contains syntax that only works
  in an ES module, and then loads it as one (Node's modules page). Say what you mean: set the
  field. `.mjs` and `.cjs` override it per file.
- **`require()` of an ES module works** in Node.js and is no longer experimental since 25.4.0;
  it was unflagged in 22.12.0 and 20.19.0. It fails with `ERR_REQUIRE_ASYNC_MODULE` when the
  module graph uses top-level `await`; use `import()` there (Node's modules page).
- **Built-ins take the `node:` prefix** (`import { readFile } from "node:fs/promises"`), which
  cannot be shadowed by a package of the same name (long-standing, not re-read).
- **In the browser, modules load by URL.** A bare name such as `import { x } from "lib"` needs an
  import map (widely available since March 2023, MDN) or a bundler. A small site can ship its
  modules as they are, with an import map and `rel="modulepreload"` for the first ones (see the
  `html` skill); a build step earns its place when it does something the site needs (bundling
  many modules, minifying, compiling a dependency).
- **Types without TypeScript files:** JSDoc comments with `// @ts-check` give editor and
  type-checker feedback on plain `.js`. The setup belongs to the `typescript` skill
  (`typescript` was at 7.1.2 on the registry on the check date; its docs were not read here).

## Choosing a test runner

| Code under test | Runner | Why |
|---|---|---|
| Pure logic, Node.js scripts, a library with no DOM | `node:test` | Built into Node.js, stable, no dependency |
| Logic that touches a little DOM, in a project that already uses Vitest | Vitest with `jsdom` or `happy-dom` | Fast; a simulation, not a browser |
| Custom elements, layout, focus, events, storage, workers | Vitest browser mode or Playwright | A real browser engine |
| Whole pages and user journeys, across Chromium, Firefox and WebKit | Playwright | Drives the real page as a person would |

### node:test

From the Node.js 26 documentation:

- `node:test` is **Stability 2 - Stable**. Run it with `node --test`. With no arguments it
  finds files such as `**/*.test.{js,mjs,cjs}`, `**/test-*.{js,mjs,cjs}` and everything under a
  `test/` folder, or takes glob patterns.
- `describe` is an alias of `suite` and `it` of `test`. Mocks come from `mock` or the test's own
  `t.mock` (`mock.fn()`, `t.mock.method()`, `mock.timers`), and a test's own mocks are restored
  when it ends.
- Watch mode (`node --test --watch`) became stable in 26.14.0. Snapshot testing stopped being
  experimental in 23.4.0 (`--test-update-snapshots` writes them).
- Coverage (`--experimental-test-coverage`) is still **Stability 1 - Experimental**.

```js
import { test } from "node:test";
import assert from "node:assert/strict";
import { slugify } from "../src/slugify.js";

test("slugify lowercases and joins words with hyphens", () => {
  assert.equal(slugify("Hello  World"), "hello-world");
});
```

### Vitest

From Vitest's docs (5.1.2):

- The default environment is `node`. `jsdom` and `happy-dom` emulate a browser; the docs say
  happy-dom is faster and "lacks some API". Set one for a file with a first-line comment,
  `// @vitest-environment jsdom`, or for every file with the `environment` option.
- **Browser mode** runs tests in a real browser and is configured under `test.browser`
  (`enabled`, a `provider`, and `instances` such as `{ browser: "chromium" }`). The docs
  recommend the Playwright provider (`@vitest/browser-playwright`), which runs Chromium, Firefox
  and WebKit, and advise against the `preview` provider for CI. `npx vitest init browser` sets
  it up. Vitest treats browser mode as a separate project, not an environment.

A simulated DOM has no layout, so sizes, positions, scrolling and anything visual are not tested
there. Test those in a browser.

### What to test first

1. The pure functions: parsing, formatting, validation, state transitions.
2. Each async path's failure: a 500, a network error, a timeout, an abort, a malformed body
   ([`async-fetch-and-streams.md`](async-fetch-and-streams.md)). Mock `fetch` to return each.
3. Each component's lifecycle: created, connected, attribute changed, disconnected with its
   listeners gone ([`web-components.md`](web-components.md)).
4. Each place untrusted text reaches the page: assert it shows as text and a `script` or an
   `onerror` in it never runs ([`security-xss-csp.md`](security-xss-csp.md)).
5. One end-to-end journey per main task, keyboard only, in a real browser.

## Linting

ESLint 10.0 (10.17.0 on the check date) changed what older setups rely on (its migration guide):

- **`.eslintrc` files are no longer read,** and `ESLINT_USE_FLAT_CONFIG=false` no longer brings
  them back. The configuration is `eslint.config.js` (or `.mjs`, `.cjs`, `.ts`).
- **The configuration is found by searching up from each linted file's folder,** not from the
  current directory. Pass `--config` if a setup relied on the old lookup.
- **`/* eslint-env */` comments are now errors.** Declare globals in the config instead.
- **`eslint:recommended` gained three rules:** `no-unassigned-vars`, `no-useless-assignment` and
  `preserve-caught-error`. Fix what they report or switch them off deliberately; the rules' own
  pages were not read for this skill.
- **It needs Node.js 20.19, 22.13, or 24 and newer.** Check the editor's Node.js too.
- The `@eslint/v9-to-v10` codemod automates part of the move; review what it changes.

A minimal flat configuration for a browser project (the shape is long-standing; the packages are
`@eslint/js` 10.0.1 and `globals` 17.15.0 on the check date):

```js
// eslint.config.js
import js from "@eslint/js";
import globals from "globals";

export default [
  js.configs.recommended,
  { files: ["**/*.js"], languageOptions: { globals: globals.browser } },
  { files: ["scripts/**/*.js", "*.config.js"], languageOptions: { globals: globals.node } },
];
```

Biome (2.6.11) is a single tool that lints and formats; use it where the project already does,
and do not run it beside ESLint and Prettier on the same files. Only its version was read.

## Formatting

Prettier (3.10.3; a 4.0 alpha is on the `next` tag) or Biome. Formatting is the tool's job, not a
review comment: run the project's formatter and commit the result. Never reformat files you did
not otherwise change, because it buries the real change in the diff.

## Verify a change

Run, in this order, what the project defines: the formatter's check, the linter, the type check
if it has JSDoc types, then the tests (`npm test`). For anything that runs in a browser, open the
page and try the change by keyboard, or run the browser tests. Say in the log which of these ran,
and say plainly when a browser was not available.

## Sources

- https://nodejs.org/api/test.html
- https://nodejs.org/api/modules.html
- https://vitest.dev/guide/environment
- https://vitest.dev/guide/browser/
- https://eslint.org/docs/head/use/migrate-to-10.0.0
- https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/script/type/importmap
