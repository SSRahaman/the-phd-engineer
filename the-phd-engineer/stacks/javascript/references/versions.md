---
checked: 2026-12-19
review-days: 45
packages:
  npm:vitest: 5.1.2
  npm:@vitest/browser-playwright: 5.1.2
  npm:@playwright/test: 1.66.1
  npm:jsdom: 31.3.0
  npm:happy-dom: 21.0.4
  npm:eslint: 10.17.0
  npm:@eslint/js: 10.0.1
  npm:globals: 17.15.0
  npm:@biomejs/biome: 2.6.11
  npm:prettier: 3.10.3
  npm:dompurify: 3.5.1
  npm:web-features: 3.51.0
  npm:core-js: 3.52.0
  npm:workbox-build: 7.4.1
runtimes:
  ecmascript: ES2026 - ECMA-262 17th edition, June 2026; ES2027 is the draft
  node: 26.15.1 is the newest LTS release; lines 22, 24 and 26 are LTS; 27 is in alpha
  browsers: Baseline core set - Chrome, Edge, Firefox and Safari, desktop and mobile
docs:
  - https://262.ecma-international.org/17.0/index.html
  - https://github.com/tc39/proposals/blob/main/finished-proposals.md
  - https://web.dev/baseline
  - https://nodejs.org/en/about/previous-releases
  - https://eslint.org/docs/head/use/migrate-to-10.0.0
---
# JavaScript — the language edition, browser support dates, Node.js lines and tool versions

This page lists the ECMAScript edition in force, when each recent language and Web API feature reached every major browser, the Node.js release lines, the tool versions read on the check date, and how to check all four again.

> **Checked 2026-12-19.** JavaScript has two version numbers that mean different things: the
> ECMAScript edition says what the language is, and Baseline says what browsers run. Before you
> rely on either, check the feature's own MDN page and the registry. Past 45 days, or when the
> project targets older browsers or another Node.js line, treat this file as a lead, not a fact.

## The language: ECMAScript editions

Read on the check date from the published standard (262.ecma-international.org) and from TC39's
list of finished proposals on GitHub. The draft at tc39.es and the page on ecma-international.org
could not be opened from the machine that wrote this skill; the published edition and the GitHub
list were read instead.

| Edition | Status | What it added (from the standard's own introduction, or TC39's list) |
|---|---|---|
| ES2024 (15th) | Published | Resizable and transferable `ArrayBuffer`, the regular-expression `v` flag, `Promise.withResolvers`, `Object.groupBy` and `Map.groupBy`, `Atomics.waitAsync`, well-formed string methods |
| ES2025 (16th) | Published | The `Iterator` global and its helper methods, the new `Set` methods, JSON modules with import attributes, `RegExp.escape`, inline regular-expression modifiers, `Promise.try`, `Float16Array` and `Math.f16round` |
| ES2026 (17th) | Published June 2026 | TC39's list puts these in 2026: `Array.fromAsync`, `Error.isError`, `Math.sumPrecise`, `Uint8Array` to and from base64 and hex, iterator sequencing (`Iterator.concat`), `JSON.parse` source text access, and upsert (`Map.prototype.getOrInsert`). The standard's introduction paragraph for 2026 was not in the text that could be read, so this list comes from TC39's table, not the standard. |
| ES2027 | Draft | Finished (stage 4) and expected in 2027: Temporal, explicit resource management (`using`, `await using`), joint iteration (`Iterator.zip`), iterator chunking, `Iterator` join and includes, `Atomics.pause`, dynamic code brand checks. Import Text reached stage 4 in November 2026; its row in TC39's table has no year filled in. |

**An edition is not browser support.** A proposal reaches stage 4 once engines have shipped it
(TC39's process, long-standing and not re-read), and that need not be every engine, so a feature
can be in browsers before its edition is published (Temporal, `using`) or in an edition before
every browser has it (`Error.isError`). Write code against the Baseline column below,
never against the edition.

## Browser support: Baseline

Each row says where the status was read. "MDN banner" is the Baseline banner at the top of the
feature's MDN page, read on the check date (several pages were served from a copy stored a few
days earlier; the date of the copy is given where it was older than the check date). "web.dev
list" is web.dev's Baseline page for that year: a feature in a year's list became available in
every major browser during that year. Copies of those pages dated 2026-12-16 (2024),
2026-12-18 (2023) and 2026-12-19 (2025, 2026) were read.

### Language features

| Feature | Status | Read from |
|---|---|---|
| `structuredClone()` | Widely available, in every browser since March 2022 | MDN banner |
| Import maps | Widely available, since March 2023. Some browser versions allow only one map. | MDN banner |
| Array by copy (`toSorted`, `toReversed`, `with`), well-formed strings | In the 2023 list | web.dev list |
| `Array.fromAsync()` | Widely available, since January 2024 | MDN banner; also in the 2024 list |
| `Set` methods (`union`, `intersection`, `difference`…) | Baseline 2024, newly available since June 2024 (copy of 2026-12-15) | MDN banner (`union`) |
| `Promise.withResolvers()`, `Map.groupBy()` | In the 2024 list | web.dev list |
| `Promise.try()` | Baseline 2025, since January 2025 | MDN banner |
| Iterator helpers (`map`, `filter`, `take`, `toArray`…) | Baseline 2025, since March 2025 (copy of 2026-12-05) | MDN banner (`Iterator.prototype.map`) |
| JSON modules (`import … with { type: "json" }`) | Baseline 2025, since April 2025; some parts vary (copy of 2026-12-12) | MDN banner |
| `RegExp.escape()` | Baseline 2025, since May 2025 | MDN banner |
| `Uint8Array.fromBase64()` and the hex methods | Baseline 2025, since September 2025 | MDN banner |
| `Float16Array`, JSON source text access, `Intl.DurationFormat` | In the 2025 list | web.dev list |
| `Map.prototype.getOrInsert()` | Baseline 2026, since February 2026 (copy of 2026-11-27) | MDN banner; also in the 2026 list |
| `Iterator.concat()` | Baseline 2026, since March 2026 | MDN banner; also in the 2026 list |
| `Math.sumPrecise()` | Baseline 2026, since April 2026 (copy of 2026-12-13) | MDN banner; also in the 2026 list |
| `Temporal` | Baseline 2026, newly available since December 2026 | MDN banner. **Not** in the web.dev 2026 list read on the check date. |
| `using` declarations | Baseline 2026, newly available since December 2026 | MDN banner. **Not** in the web.dev 2026 list read on the check date. |
| `Error.isError()` | Limited availability, not Baseline (copy of 2026-12-18) | MDN banner |
| `Iterator.zip()` | Limited availability, not Baseline (copy of 2026-12-09) | MDN banner |

**Where the two sources disagree.** For `Temporal` and `using`, MDN's banners say both reached
every major browser in December 2026, and web.dev's 2026 page does not list either. The likeliest
reading is that web.dev's page had not caught up, but that was not confirmed. Until both agree,
treat them as needing a fallback in any project that supports browsers older than the newest
release (see [`language-modern-ecmascript.md`](language-modern-ecmascript.md)).

### Web APIs

| Feature | Status | Read from |
|---|---|---|
| Modules in dedicated workers, compression streams, origin private file system, form-associated custom elements, constructed stylesheets, `URL.canParse()` | In the 2023 list | web.dev list |
| `AbortSignal.timeout()` | Widely available, since April 2024 | MDN banner |
| `AbortSignal.any()`, async clipboard, `Element.getHTML()`, `checkVisibility()`, `Intl.Segmenter` | In the 2024 list | web.dev list |
| `URLPattern`, `dialog.requestClose()`, unsanitised HTML parsing methods (`setHTMLUnsafe`, `parseHTMLUnsafe`), `scrollend` | In the 2025 list | web.dev list |
| Navigation API | Baseline 2026, since January 2026 | MDN banner; also in the 2026 list |
| Trusted Types | Baseline 2026, since February 2026 | MDN banner; also in the 2026 list |
| Modules in service workers, shared workers (and modules in them), readable byte streams, Reporting API, CSP violation reports, `ToggleEvent.source` | In the 2026 list | web.dev list |
| `Element.setHTML()` (HTML Sanitizer API) | Limited availability, not Baseline (copy of 2026-12-18) | MDN banner |
| `scheduler.yield()` | Limited availability, not Baseline | MDN banner |

By Baseline's definition a feature becomes "widely available" 30 months after it reached every
major browser. Everything in the 2023 list is widely available on the check date; the 2024 list
reaches that point during 2026 and 2027, the 2025 list during 2027 and 2028. That is arithmetic
from the definition, not a banner read for each feature.

## Node.js release lines

The Node.js releases page could not be opened directly from the machine that wrote this skill.
The lines below come from the Node.js project on GitHub (`nodejs/Release` schedule file and the
changelog index of `nodejs/node`), read on the check date. A copy of the releases page on
nodejs.org, stored on the check date, was also read and agrees.

| Line | State on the check date | Newest release | End of life |
|---|---|---|---|
| 27 | Alpha since 28 October 2026; Current from 22 April 2027 | 27.0.0-alpha.0.4.0 | 30 April 2030 |
| 26 "Lithium" | Active LTS since 28 October 2026 | 26.15.1, 17 December 2026 | 30 April 2029 |
| 24 "Krypton" | Maintenance LTS since 20 October 2026 | 24.24.0, 9 December 2026 | 30 April 2028 |
| 22 "Jod" | Maintenance LTS since 21 October 2025 | 22.24.0, 9 December 2026 | 30 April 2027 |
| 25, 23, 20 and older | End of life (20 ended 30 April 2026) | | |

The releases page says production applications should use only Active LTS or Maintenance LTS
releases, and that from Node.js 27 there is one major a year, each becoming LTS after its Current
phase. A new project starts on 26; a library that must run on every supported line tests on 22,
24 and 26.

## Tools

None of these is needed to write JavaScript. They are what a project uses to lint, format and
test it. Nothing was installed for this skill: each version was read with `npm view <package>
version dist-tags --json` on the check date.

| Package | Version (checked 2026-12-19) | Notes |
|---|---|---|
| `vitest` | 5.1.2 | Its environment and browser-mode pages were read (docs at 5.1.2). `V4` tag: 4.1.12. |
| `@vitest/browser-playwright` | 5.1.2 | The provider Vitest's docs recommend for browser mode. |
| `@playwright/test` | 1.66.1 | Only the version was read. |
| `jsdom` / `happy-dom` | 31.3.0 / 21.0.4 | The two simulated-DOM environments Vitest names. Only versions read. |
| `eslint` | 10.17.0 | Flat config only since 10.0.0. `maintenance` tag: 9.39.5. The v10 migration guide was read. |
| `@eslint/js` / `globals` | 10.0.1 / 17.15.0 | The recommended rule set and the browser and Node global lists for a flat config. |
| `@biomejs/biome` | 2.6.11 | A linter and formatter in one tool. Only the version was read. |
| `prettier` | 3.10.3 | `next` tag is a 4.0 alpha. Only the version was read. |
| `dompurify` | 3.5.1 | The sanitiser MDN names in its Trusted Types example. Only the version was read. |
| `web-features` | 3.51.0 | The data set behind Baseline. |
| `core-js` | 3.52.0 | A polyfill library MDN names for iterator helpers. Only the version was read. |
| `workbox-build` | 7.4.1 | A service-worker build tool. Only the version was read; nothing in this skill depends on it. |

ESLint 10 needs Node.js 20.19, 22.13, or 24 and newer, and no longer reads `.eslintrc` files
(its migration guide). The eslint.org site carried a banner on the check date saying v9 reached
end of life on 6 August 2026.

## Refresh protocol

1. **Edition.** Open TC39's `finished-proposals.md` on GitHub and note any new stage-4 row and
   its expected year. When a new edition is published (each June), open it at
   262.ecma-international.org and read its introduction.
2. **Browsers.** For every feature in the tables above, open its MDN page and read the banner.
   Record the status and the "since" date exactly as shown, and the date of the copy if the page
   says it was stored. Then open web.dev's Baseline page for the current year. Record both where
   they disagree.
3. **Node.js.** Read the `nodejs/Release` schedule file and the changelog index on GitHub, or the
   releases page on nodejs.org where it can be reached.
4. **Tools.** Run `npm view <package> version dist-tags --json` for each package above. This reads
   the registry and installs nothing.
5. Update the tables, the `packages:` lines and both dates. If a rule in `SKILL.md` leans on a
   status that changed, change the rule in the same commit. Then run `npm run check-skills`.

## Sources of truth

- https://262.ecma-international.org/17.0/index.html
- https://github.com/tc39/proposals/blob/main/finished-proposals.md
- https://web.dev/baseline
- https://web.dev/baseline/2023
- https://web.dev/baseline/2024
- https://web.dev/baseline/2025
- https://web.dev/baseline/2026
- https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Temporal
- https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Statements/using
- https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Iterator/map
- https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Iterator/concat
- https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Iterator/zip
- https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Map/getOrInsert
- https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Promise/try
- https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Error/isError
- https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Uint8Array/fromBase64
- https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Math/sumPrecise
- https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Array/fromAsync
- https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Set/union
- https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/RegExp/escape
- https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Statements/import/with
- https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/script/type/importmap
- https://developer.mozilla.org/en-US/docs/Web/API/Window/structuredClone
- https://developer.mozilla.org/en-US/docs/Web/API/AbortSignal/timeout_static
- https://developer.mozilla.org/en-US/docs/Web/API/Navigation_API
- https://developer.mozilla.org/en-US/docs/Web/API/Trusted_Types_API
- https://developer.mozilla.org/en-US/docs/Web/API/Element/setHTML
- https://developer.mozilla.org/en-US/docs/Web/API/Scheduler/yield
- https://github.com/nodejs/Release/blob/main/schedule.json
- https://github.com/nodejs/node/blob/main/CHANGELOG.md
- https://nodejs.org/en/about/previous-releases
- https://eslint.org/docs/head/use/migrate-to-10.0.0
- https://vitest.dev/guide/environment
- https://vitest.dev/guide/browser/
