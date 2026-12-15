# Brief: skills library — store seam, backend, routes, MCP tools (groups S1, S2, S3)

Worktree: `/home/claude/wt/skills-backend` (branch `skills-backend`). Package: `the-phd-engineer-project-dashboard/`.
Local dev port if you need a server: 4401 (stop it by its PID when done).

## The goal, in the owner's words
"user can store big skills in google cloud buckets and claude can call as per required, one click update updated skills"

## Read first, in this order
1. `docs/build/briefs/COMMON.md` (rules; binding).
2. `docs/designs/skills-library.md` — the design. Build groups are in its §10.
3. `src/lib/skills/contract.ts` + `src/lib/skills/README.md` + `test/skillsContract.test.ts` +
   `test/fixtures/skill-contract.json` — the frozen contract (group S0, already on main). Use its
   types, limits, keys, error class and pure rules; do not re-implement them. If you truly need a
   change there, make only an additive one (a new optional field, a new helper), keep its tests
   green, and name it in your report.
4. Precedents: `src/lib/store/{types.ts,fsObjects.ts,gcsObjects.ts,index.ts,bucketLayout.ts,objectKey.ts,collections.ts,docs.ts,README.md}`,
   `test/objects.test.ts` (the conformance harness: every assertion runs against both adapters),
   `src/lib/api.ts` (`guard`, `caller`, `person`, `actorOf`, `readJson`, `readText`, `json`, `fail`),
   `src/lib/auth/policy.ts` + `server/bodyGuard.cjs` (the body limits and upload paths; the two are
   kept in step by `test/secLimits2.test.ts`), `src/app/api/drive/upload/route.ts` (a raw upload
   route), `src/lib/contentType.ts` (how stored bytes are served safely), `src/app/api/mcp/tools.ts`
   + `src/lib/mcp/rpc.ts` + `test/mcp.test.ts`, `src/lib/agentBriefing.ts`, `src/lib/live.ts`,
   `src/lib/files.ts` (`runHousekeeping`), `src/lib/config.ts`, `src/lib/docs/contract.ts`
   (style of a contract) and `test/fixtures/claude-content.json` (credential patterns, fake values in pieces).
   The front matter reader to port to TypeScript is the agent's `../the-phd-engineer/lib/skillFormat.mjs`.

## What to build
**S1 — the object store grows** (design §2): the eight new `ObjectStore` methods (`stat`, `getRange`,
`openRead`, `putStream`, `copy`, `compose`, `signedPutUrl`, `signedGetUrl`) in `types.ts`, both
adapters, and the forwarding handle in `store/index.ts` (it lists every method by hand). Conformance
tests for all of them in `test/objects.test.ts` (the Cloud Storage half skips without an emulator;
write it anyway). Three bucket prefixes in `bucketLayout.ts`. Collections in `collections.ts`
(`skills`, `skillVersions/<name>`, `skillUploads` with TTL, `skillInstalls`). `config.skills`
(`maxBytes`, `quotaBytes` from the two env names in the contract).
Cloud Storage facts (checked against Google's docs on 15 Dec 2026; re-check if something disagrees):
V4 signed URL via `file.getSignedUrl({version: "v4", action: "write", expires, contentType, extensionHeaders: {"x-goog-content-length-range": "<size>,<size>"}})`;
the client must send exactly those headers. Signing with no key file needs the service account to
be allowed to sign as itself; when signing throws, resolve null and remember that for ten minutes.
`bucket.combine` takes at most 32 sources per call. Never set `contentEncoding`. Cloud Storage keeps
only CRC32C/MD5, so SHA-256 is verified in the app while streaming.

**S2 — backend** (design §3–§6, §9): `zip.ts`, `content.ts`, `service.ts`, `uploads.ts`, `read.ts`,
`gc.ts` in `src/lib/skills/`, the routes under `src/app/api/skills/**`, the `skills` live area, the
housekeeping call, and the two upload paths (`/api/skills/import` and the blob-part PUT) added to
BOTH `policy.ts` and `bodyGuard.cjs`.
Rules the design implies and you must enforce and test:
- Auth: read routes `guard(req, "read")`; upload sessions, import and text `caller(req, "write")`;
  publish, publish-all, reject, PATCH, DELETE, restore `person(req, "write")` — a token gets 403.
  `by` is `actorOf(req)`. A version from a token is NEVER published by arriving (`publishesAtOnce`).
- A read-scope caller sees only published versions: list, detail, manifest, file, text, search,
  package, MCP. `?seq=` of an unpublished version needs write scope. A soft-deleted skill is
  invisible everywhere except restore.
- An upload session belongs to the principal that created it; anyone else gets 404 `no_upload`.
- A signed PUT URL only ever targets `skills/staging/<that uploadId>/<sha256>`; a signed GET URL only
  a blob listed by a manifest the caller may read.
- Commit streams every staged blob, checks size and SHA-256, and only then promotes it. Mismatch →
  400 `sha_mismatch` with the path; nothing of that blob stays. Commit is safe to call twice.
- `zip.ts` trusts nothing: central directory only; stored and deflate only; refuses encryption,
  ZIP64, symlinks (unix mode in external attributes), absolute and `..` paths, duplicate names,
  CRC mismatch, more than the entry and byte limits (inflate with `maxOutputLength`). Keep the parser
  free of `node:` imports (the inflate function is passed in) so the browser can reuse it later; the
  node wrapper lives beside it. Include a small zip WRITER (stored or deflate) for `package.zip` and
  for the tests.
- Bytes are served like every other stored-byte route (`nosniff`, sandbox CSP, attachment); text as
  `text/plain; charset=utf-8`. `Range` is honoured.
- `secret` flag: credential patterns over text files ≤ 2 MB; list paths, never the matched text;
  nothing secret-looking is logged.
- Audit: publish, reject, delete, restore are recorded the way the code already records sensitive
  actions (find the existing audit/event helper; use it).
- `POST /api/skills/sync` records what a device has installed and answers updates; it must work for a
  read-scope device token (see how `READ_POSTS` treats `/api/mcp`), and must not let one device
  write another device's rows.
- `gc.ts`: expired sessions, skills deleted > 30 days, versions past 50, then mark-and-sweep blobs
  and manifests with the 24-hour grace. A blob named by ANY kept version row, or staged by an open
  session, is never deleted — test that.

**S3 — MCP and the brief** (design §5.2): tools `phd_list_skills`, `phd_get_skill`,
`phd_read_skill_file`, `phd_search_skill` (read) and `phd_publish_skill` (write; its description
says the change waits for a person). One line in `MCP_INSTRUCTIONS`. The bounded "Skills in the
cloud library" block at the end of the start brief. Update `test/mcp.test.ts` (tool counts).

## Tests to write (names are a guide)
`test/skillsZip.test.ts`, `skillsContent.test.ts`, `skillsService.test.ts`, `skillsUploads.test.ts`,
`skillsRoutes.test.ts` (call route handlers in-process, as existing route tests do), `skillsRead.test.ts`,
`skillsGc.test.ts`, additions to `objects.test.ts` and `mcp.test.ts`. Include an end-to-end test: a
person imports a zip → published; a token pushes a new version through an upload session with one
file sent in several parts → pending, invisible to a read caller and to MCP; token publish → 403;
person "publish-all" → visible; sync says "update"; restore the old version; delete and restore.

## Shared files (smallest additive edit; list them in your report)
`src/lib/store/{types,index,bucketLayout,collections}.ts`, `src/lib/config.ts`, `src/lib/live.ts`,
`src/lib/files.ts`, `src/lib/auth/policy.ts`, `server/bodyGuard.cjs`, `src/app/api/mcp/tools.ts`,
`src/lib/agentBriefing.ts`, `test/objects.test.ts`, `test/mcp.test.ts`, `test/secLimits2.test.ts`,
READMEs in `src/lib/`, `src/lib/store/`, `src/app/api/`, `src/app/api/mcp/`.

## Not yours (other engineers own these right now)
Anything under `../the-phd-engineer/` (the agent), `src/components/**`, `src/app/**/page.tsx`,
`src/app/skills/**`, `globals.css`, `nav.ts`, `deploy/**`, `ROADMAP.md`, `ARCHITECTURE.md`, and a
new `/api/search` route another engineer is adding. The screens (S5) and deploy/docs (S6) come later;
make the JSON the screens will need complete (see `SkillsList`, `SkillDetail` in the contract).

Commit per group (S1, S2 may be several commits, S3). Update `src/lib/skills/README.md` (the files
table) and the READMEs of the folders you touch.
