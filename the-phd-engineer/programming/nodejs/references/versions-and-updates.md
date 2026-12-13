# Node.js versions — live state + this skill's monthly update protocol

> **Last refreshed: 2026-07-14.** If today is more than ~5 weeks past that
> date, treat the snapshot as stale and run the update protocol below before
> giving version advice.

## Snapshot (2026-07-14)

- **26.5.0 — Current** (released 2026-05; becomes LTS 2026-10-28; EOL
  2029-04-30). Highlights: **Temporal API enabled by default**; V8 14.6
  (`Map.prototype.getOrInsert/getOrInsertComputed`, `Iterator.concat`);
  Undici 8 `fetch`; removals — `http.Server.prototype.writeHeader()`, legacy
  `_stream_*` modules, `--experimental-transform-types`; `module.register()`
  runtime-deprecated; `NODE_MODULE_VERSION` = 147 (rebuild native addons).
- **24.18.x — Active LTS** (EOL 2028-04-30). The default production
  recommendation. Since 24.5: OpenSSL 3.2+, default **security level 2**
  (legacy small keys → `ERR_SSL_EE_KEY_TOO_SMALL`).
- **22.23.x — Maintenance LTS** (EOL 2027-04-30).
- **EOL:** 25 (2026-06), 23, 21, **20 (2026-04-30)**, 18 and everything older.
  Flag any of these in reviews; they receive no security fixes.
- **Cycle change:** Node 26 is the last odd/even-scheme release; from
  **Node 27** releases are **annual** and *every* major reaches LTS after its
  Current phase.

Advice defaults: new production services → **latest Active LTS (24)**;
greenfield experimentation / needing Temporal etc. → 26; anything ≤20 →
upgrade plan is the first recommendation, before any feature work.

## Monthly update protocol (run by the scheduled task, or manually on demand)

Goal: keep this skill truthful about versions, security posture, and new/
removed APIs. Steps:

1. **Fetch the release state:**
   - `https://endoflife.date/api/nodejs.json` — machine-readable lines:
     latest patch per line, LTS dates, EOL dates.
   - `https://nodejs.org/en/about/previous-releases` — cross-check
     Current/Active-LTS/Maintenance labels.
2. **Fetch what changed:**
   - `https://nodejs.org/en/blog` — release posts since the last refresh, and
     ESPECIALLY any post in the **Vulnerability/security releases** category.
   - For a new *major*: its release post (`/en/blog/release/vXX.0.0`) —
     collect new defaults, deprecations/removals, `NODE_MODULE_VERSION`,
     OpenSSL/V8/Undici bumps.
3. **Update the skill files:**
   - `SKILL.md` → "Current release snapshot" table + its *verified* date.
   - This file → Snapshot section + "Last refreshed" date at the top.
   - If a release changed guidance elsewhere (e.g. a security default like
     the OpenSSL level change, a module removal, permission-model flag
     rename), patch the affected reference file too — keep advice matching
     the CURRENT lines, moving obsolete facts into explicit "historical"
     phrasing.
4. **Scan for doc drift:** spot-check 2–3 official URLs cited in the
   references (they occasionally move, like the removed policy manifest docs);
   fix dead links.
5. Keep edits **surgical** — the structure and mental models stay; only
   facts, versions, dates and flags move.

## Sources of truth
- Releases index: https://nodejs.org/en/about/previous-releases
- EOL API: https://endoflife.date/api/nodejs.json
- Blog / security releases: https://nodejs.org/en/blog
- Changelogs: https://github.com/nodejs/node/tree/main/doc/changelogs
- API docs (latest): https://nodejs.org/api/
