/**
 * A fake dashboard — just enough of the server contract (docs/cloud-contract.md in the dashboard
 * repo, plus `src/lib/claude/sync.ts` / `devices.ts` there) for the agent to be exercised end to
 * end over real HTTP, with no network and no credentials.
 *
 * >>> RULE: it mirrors the server's REFUSALS as carefully as its answers — the offset check
 * (409), the whole-lines rule, the 4 MiB chunk limit (24 MiB for one line sent alone), the 32 MB
 * body cap, the id patterns, 401 without a valid
 * bearer, 404 for an unknown device. A fake that accepts anything would let a client bug through.
 *
 * Everything it received is kept on the returned object (`requests`, `sessions`, `devices`, …) so
 * a test asserts on what actually crossed the wire.
 */
import http from "node:http";
import { createHash, randomBytes } from "node:crypto";

export const TEST_TOKEN = "phd_dev_FAKEtoken0123456789abcdefABCDEF";
/** The person every valid token belongs to (`GET /api/auth/me` → user.id); a synced session's owner. */
export const TEST_USER_ID = "u_1";
const MAX_CHUNK = 4 * 1024 * 1024;
const MAX_LINE = 24 * 1024 * 1024;     // one line, sent alone
const MAX_UPLOAD_BODY = 32_000_000;
const DEVICE_ID = /^[A-Za-z0-9._-]{6,80}$/;
const SESSION_ID = /^[A-Za-z0-9._-]{8,120}$/;

/** What the server says to a token that may only read, and what it counts in a project that nobody has touched. */
const READ_ONLY = 'forbidden — this needs the "write" permission';
const NOTHING = { cards: 0, notes: 0, steps: 0, memory: 0, log: 0, roadmap: 0, files: 0, ownPages: 0, texts: 0, other: 0 };

/** Two names with one short form are one name to the server (`slugify` in its src/app/api/projects/route.ts). */
const shortForm = (name) => name.normalize("NFC").toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "") || name.toLowerCase();

/** The texts of a project that have a longest length (`MOST` in the dashboard's src/lib/projectTexts.ts), and its answer to a longer one (`tooLong` in src/lib/api.ts). */
const MOST = {
  name: ["The name", 200], rootPath: ["The folder", 4_096], benchPath: ["The folder of the bench", 4_096], repoUrl: ["The repository", 2_000], frappeApp: ["The name of the app", 120],
  groupId: ["The id of the group", 200], groupRole: ["The role", 200], groupAppRef: ["The name of the app in the group", 120],
};
function tooLong(body) {
  for (const [field, [what, most]] of Object.entries(MOST)) {
    const length = [...String(body?.[field] ?? "").trim()].length;
    if (length > most) return `${what} is too long: ${length.toLocaleString("en")} characters, and ${most.toLocaleString("en")} is the most. Nothing was saved.`;
  }
  return null;
}

/**
 * @param {object} [opts]
 * @param {object[]} [opts.projects]   seed projects `{ id, ref, name, framework?, frappeApp?, repoUrl? }`
 * @param {string[]} [opts.sop]        SOP step texts (drive sopHash / text / digest / sopMarkdown)
 * @param {number}  [opts.approveAfterPolls]  the device code is approved after this many token polls (default 2)
 */
export async function startFakeDashboard(opts = {}) {
  const fake = {
    url: "",
    tokens: new Set([TEST_TOKEN]),
    requests: [],            // { method, path, query, auth, body }
    devices: new Map(),      // id → device
    projects: (opts.projects ?? [{ id: "p_shop", ref: "proj1", name: "Shop", framework: "nextjs", frappeApp: null, repoUrl: null }]).map((p) => ({ framework: null, frappeApp: null, repoUrl: null, ...p })),
    sop: opts.sop ?? ["Read the card before you start.", "Write the test first.", "Never push to main."],
    feedback: [],
    sessions: new Map(),     // sessionId → { byteCount, raw, turnCount, status, projectId, cwd, gitBranch, model, deviceId, posts }
    claudeFiles: new Map(),  // deviceId → files[]
    index: new Map(), git: new Map(), facets: new Map(), prompts: [], links: [],
    appApis: [],             // { projectId, body }: each list of what a Frappe app offers, in the order it came
    deviceFlow: new Map(),   // device_code → { user_code, polls, status }
    approveAfterPolls: opts.approveAfterPolls ?? 2,
    interval: opts.interval ?? 5,
    /**
     * The accounts an owner chose: project id → `{ project: { repository, account }, apps: { <app>: { … } } }`.
     * null (the default) is a dashboard before that release: 404, and no `gitAccount` in the brief.
     */
    accounts: null,
    /** behaviour knobs a test can turn */
    delayMs: 0,              // added to every answer
    slowPaths: new Map(),    // path → ms: ONE route answers late while the others are quick
    tellsApp: true,          // the answers to the Git state, to a facet and about the accounts name the project app; `false`: a dashboard from before #card1659
    down: false,             // answer nothing at all (socket left hanging) — "the server is unreachable"
    failNext: [],            // [{ match: RegExp, status, body, times, skip? }]; `text` instead of `body` is sent as it is
    cutNext: [],             // [{ match: RegExp, times }]: the request IS carried out, and its answer breaks off half way
    onWrite: null,           // (entry, "before" | "after") => "cut": the connection ends there, before a write is carried out or after it and before its answer
    groups: [],              // { id, ref, name, description }; who is in one stands on the project, as on the server
    holds: new Map(),        // project id → what `GET /api/projects/<id>/contents` counts there (the dashboard's src/lib/projectContents.ts), such as `{ cards: 3 }`; `null` instead of the map is a dashboard from before that route
    bin: [],                 // the projects that were deleted, in that order
    before: new Set(),       // what this dashboard does not know yet: "ids", the question for some conversations only
    binDays: 30,             // how long the Bin keeps them. 0: for ever. `null`: the question for it is refused
    readOnly: false,         // the token may only read
    knowsFolders: false,     // what the server always does: a computer that names itself hears of the pages only when it has linked the project. Off for the tests that write `.phd.json` by hand
    carries: Infinity,       // a line too bad for a large request: one with more bytes never arrives, and the connection is gone
    busyOnce: new Set(),     // session ids whose next upload is answered `409 { busy: true }`
    slowDownOnce: false,     // the next token poll is answered `slow_down`
    mcpTools: [
      { name: "phd_health", description: "Is the dashboard up?", inputSchema: { type: "object", properties: {} } },
      { name: "phd_list_projects", description: "List projects.", inputSchema: { type: "object", properties: {} } },
      { name: "phd_add_card", description: "Add a card.", inputSchema: { type: "object", properties: { title: { type: "string" } }, required: ["title"] } },
    ],
    /**
     * The skills library: name → { description, seq, label, files: { path: Buffer|string }, deleted? }.
     * Knobs: `skillTamper` (path → bytes served INSTEAD of the stored ones), `manifestPatch`
     * (a function that may change the manifest answer before it is sent), `installs` (the last
     * sync report per device), `syncAnswer` (what POST /api/skills/sync answers; null — the
     * default — works it out from `skills` the way the dashboard does: behind → `updates`, marked
     * `autoInstall` and not reported → `autoInstall`, not in the library → `removed`).
     */
    skills: new Map(), skillTamper: new Map(), manifestPatch: null, installs: new Map(),
    syncAnswer: null,
    /**
     * Sending a skill up (POST /api/skills/uploads → PUT …/blobs/{sha256}[?part=N] → POST …/commit).
     * `pending`: name → { seq, label, note, files } — what a token's push leaves waiting for a person.
     * `uploads`: id → session. `bucketPuts`: what reached the stand-in for the bucket (a route with
     * NO sign-in, like a signed address): { path, auth, cookie, headers, size }.
     * Knobs: `partBytes`; `directUpload` (files larger than a part get a signed `url`);
     * `signedUrl(id, sha256)` (what that `url` is — a test hands out a bad one); `bucketFails`
     * (how many bucket PUTs answer 403); `dropOnce` (sha256s whose bytes the first commit "lost");
     * `extraMissing` (entries added to `missing` that are not files of the push); `pushPublishes`
     * (a commit publishes at once, as a signed-in person's does); `pushFlags`.
     */
    pending: new Map(), uploads: new Map(), bucketPuts: [],
    /**
     * Versions that are neither the published nor the newest waiting one: name → [{ seq, label, files,
     * state, wasPublished }]. `publish(name)` and `reject(name)` are the owner's click on the newest
     * waiting version, with what the real library does to the others (src/lib/skills/service.ts).
     * `publish(name, seq)`: an older waiting one, and the newer ones go on waiting. `goBack(name, seq)`: one that was
     * published before.
     */
    history: new Map(),
    /** A version arrives and waits; one that waited before it stays in the list. */
    arrive(name, v) {
      if (fake.pending.has(name)) fake.history.set(name, [...(fake.history.get(name) ?? []), { ...fake.pending.get(name), state: "pending" }]);
      fake.pending.set(name, v);
    },
    publish(name, seq = fake.pending.get(name).seq) {
      const newest = fake.pending.get(name), now = fake.skills.get(name), list = fake.history.get(name) ?? [];
      const v = newest.seq === seq ? newest : list.find((x) => x.seq === seq);
      const old = list.filter((x) => x !== v).map((x) => (x.state === "pending" && x.seq < seq ? { ...x, state: "superseded" } : x));
      if (now) old.push({ ...now, state: "superseded", wasPublished: true });
      fake.history.set(name, old);
      fake.skills.set(name, { ...now, ...v });
      if (v === newest) fake.pending.delete(name);
    },
    reject(name) {
      const newest = fake.pending.get(name), list = fake.history.get(name) ?? [];
      // once the newest is decided, the one before it is the newest that waits
      const older = newest ? null : list.filter((x) => x.state === "pending").sort((a, b) => b.seq - a.seq)[0];
      fake.history.set(name, older ? list.map((x) => (x === older ? { ...x, state: "rejected" } : x)) : [...list, { ...newest, state: "rejected" }]);
      fake.pending.delete(name);
    },
    goBack(name, seq) {
      const list = fake.history.get(name) ?? [], v = list.find((x) => x.seq === seq), now = fake.skills.get(name);
      fake.history.set(name, [...list.filter((x) => x !== v), { ...now, state: "superseded", wasPublished: true }]);
      fake.skills.set(name, { ...now, seq: v.seq, label: v.label, files: v.files });
    },
    partBytes: 8_000_000, directUpload: false, signedUrl: null, bucketFails: 0, dropOnce: new Set(), extraMissing: [],
    pushPublishes: false, pushFlags: [],
    /**
     * Documentation sync: path → { id, path, hash, updatedAt, sourceTime, data }.
     * Knobs: `hangUp(entry, when)` drops the connection when it returns true — `when` is "before"
     * (nothing was done) or "after" (it WAS done, and only the answer is lost).
     * `docsBusiest` is the most uploads and downloads that were under way at one moment.
     */
    context: {},             // what a computer's copy of a project holds besides its name (`GET …/docs/sync?manifest`)
    docs: new Map(), docReports: [], hangUp: () => false, docsNow: 0, docsBusiest: 0,
    hanging: 0,              // with `down`: the requests that wait for an answer now, and get none
    close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(() => r()); }),
    /** After `close()`: there again, at the same address and with all it had. */
    comeBack: () => new Promise((r) => server.listen(fake.port, "127.0.0.1", r)),
    /** requests to one path, optionally one method */
    calls: (path, method) => fake.requests.filter((q) => q.path === path && (!method || q.method === method)),
    reset: () => { fake.requests.length = 0; },
  };

  const sopHash = () => createHash("sha256").update(fake.sop.join("\u0001")).digest("hex").slice(0, 16);
  const NOBODY = { repository: null, account: null };
  /** As the dashboard does it: the choice for the app, else for the project. Of an app without one the brief says nothing. */
  const chosen = (id, app) => { const a = fake.accounts?.[id]; return (app ? a?.apps?.[app] : a?.project) ?? NOBODY; };
  const briefing = (project, event, app = null) => {
    const steps = fake.sop.map((s, i) => `${i + 1}. ${s}`).join("\n");
    const fb = fake.feedback.splice(0);
    return {
      project: { id: project.id, ref: project.ref, name: project.name, framework: project.framework, frappeApp: project.frappeApp, ...(fake.accounts && { gitAccount: chosen(project.id, app).account, gitRepository: chosen(project.id, app).repository }) },
      sopHash: sopHash(),
      text: `[PhD Engineer] ${project.name} (#${project.ref}) — standing brief (${event})${/frappe/.test(project.framework ?? "") ? "\n\nMemory on this bench. Each app keeps its own." : ""}\n\nSOP — follow every step:\n${steps}\n\nOpen cards:\n- #c12 Fix checkout rounding (Working on it)`,
      digest: `[PhD Engineer] ${project.name} (#${project.ref}) — standing SOP, follow every step:\n${steps}${fb.length ? `\nNew from the person:\n${fb.map((f) => `- ${f}`).join("\n")}` : ""}`,
      feedback: fb,
      sopMarkdown: `<!-- Managed by the PhD Engineer dashboard (phd). Edit the SOP there, not here — this file is rewritten. -->\n# Standing operating procedure — ${project.name} (#${project.ref})\n\n${steps}\n`,
    };
  };

  const send = (res, status, data, headers = {}) => {
    const body = data === undefined ? "" : JSON.stringify(data);
    setTimeout(() => { res.writeHead(status, { "content-type": "application/json", ...headers }); res.end(body); }, fake.delayMs);
  };
  const fail = (res, status, error, extra = {}) => send(res, status, { error, ...extra });

  async function handle(req, res) {
    if (fake.down) { fake.hanging++; res.on("close", () => { fake.hanging--; }); return; }   // never answers; the client's timeout is what ends it
    const url = new URL(req.url, "http://x");
    const path = url.pathname;
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const rawBytes = Buffer.concat(chunks);
    if (rawBytes.length > fake.carries) return req.socket.destroy();
    const rawBody = rawBytes.toString("utf8");
    const type = req.headers["content-type"] ?? "";
    let body = null;
    if (rawBody) {
      if (type.includes("application/x-www-form-urlencoded")) body = Object.fromEntries(new URLSearchParams(rawBody));
      else if (type.includes("application/octet-stream")) body = null;      // a file's bytes: kept in `size`, never parsed
      else { try { body = JSON.parse(rawBody); } catch { return fail(res, 400, "The request is not valid JSON. Nothing was saved."); } }
    }
    const auth = req.headers.authorization ?? null;
    const entry = { method: req.method, path, query: Object.fromEntries(url.searchParams), auth, device: req.headers["x-phd-device"] ?? null, body, type, size: rawBytes.length, accept: req.headers.accept ?? null, status: null };
    fake.requests.push(entry);
    res.on("finish", () => { entry.status = res.statusCode; });
    const late = fake.slowPaths.get(path);
    if (late) await new Promise((r) => setTimeout(r, late));
    const cut = fake.cutNext.find((f) => f.match.test(`${req.method} ${path}`) && f.times > 0);
    if (cut) {
      cut.times--;
      res.end = (body = "") => { const bytes = Buffer.from(body); res.flushHeaders(); res.write(bytes.subarray(0, bytes.length >> 1), () => setTimeout(() => req.socket.destroy(), 20)); };
    }

    if (fake.onWrite && req.method !== "GET") {
      if (fake.onWrite(entry, "before") === "cut") return req.socket.destroy();
      const { writeHead, end } = res;
      let head = [];
      res.writeHead = (...given) => { head = given; return res; };
      res.end = (text) => { if (fake.onWrite?.(entry, "after") === "cut") return req.socket.destroy(); writeHead.apply(res, head); return end.call(res, text); };
    }

    const planned = fake.failNext.find((f) => f.match.test(`${req.method} ${path}`) && f.times > 0);
    if (planned && planned.skip > 0) planned.skip--;      // `skip: n` lets the first n matching requests through
    else if (planned) {
      planned.times--;
      if (planned.text !== undefined) { res.writeHead(planned.status); return res.end(planned.text); }
      return send(res, planned.status, planned.body ?? { error: "planned failure" });
    }

    /* ── public: OAuth device flow ── */
    if (req.method === "POST" && path === "/api/oauth/device/code") {
      const device_code = randomBytes(24).toString("base64url");
      const user_code = "WXYZ-2345";
      fake.deviceFlow.set(device_code, { user_code, polls: 0, status: "pending", scope: body?.scope ?? "read write", clientName: body?.client_name ?? null });
      return send(res, 200, { device_code, user_code, verification_uri: `${fake.url}/activate`, verification_uri_complete: `${fake.url}/activate?code=${user_code}`, expires_in: 900, interval: fake.interval });
    }
    if (req.method === "POST" && path === "/api/oauth/token") {
      if (body?.grant_type !== "urn:ietf:params:oauth:grant-type:device_code") return send(res, 400, { error: "unsupported_grant_type" });
      const flow = fake.deviceFlow.get(body.device_code);
      if (!flow) return send(res, 400, { error: "invalid_grant", error_description: "unknown device code" });
      flow.polls++;
      if (fake.slowDownOnce) { fake.slowDownOnce = false; return send(res, 400, { error: "slow_down" }); }
      if (flow.status === "denied") return send(res, 400, { error: "access_denied", error_description: "the request was declined" });
      if (flow.status === "expired") return send(res, 400, { error: "expired_token", error_description: "the code expired — run `phd login` again" });
      if (flow.polls <= fake.approveAfterPolls) return send(res, 400, { error: "authorization_pending" });
      const token = "phd_dev_" + randomBytes(24).toString("base64url");
      fake.tokens.add(token);
      fake.deviceFlow.delete(body.device_code);
      return send(res, 200, { access_token: token, token_type: "Bearer", expires_in: 31536000, scope: flow.scope });
    }
    if (req.method === "POST" && path === "/api/oauth/revoke") {
      if (/^phd_(dev|at|rt)_/.test(body?.token ?? "")) fake.tokens.delete(body.token);      // an access key is ended by a person in Access only
      return send(res, 200, {});
    }
    if (req.method === "GET" && path === "/api/health") return send(res, 200, { ok: true });

    /* ── everything else needs a valid bearer ── */
    /* ── the stand-in for the bucket: a signed address needs no sign-in, and must never be sent one ── */
    const bucket = /^\/__bucket\/([A-Za-z0-9_-]{8,80})\/([0-9a-f]{64})$/.exec(path);
    if (bucket && req.method === "PUT") {
      fake.bucketPuts.push({ path, auth, cookie: req.headers.cookie ?? null, headers: { ...req.headers }, size: rawBytes.length });
      if (fake.bucketFails > 0) { fake.bucketFails--; res.writeHead(403); return res.end("SignatureDoesNotMatch"); }
      const up = fake.uploads.get(bucket[1]);
      if (!up || url.searchParams.get("sig") !== up.sig) { res.writeHead(403); return res.end("AccessDenied"); }
      up.whole.set(bucket[2], rawBytes);
      res.writeHead(200); return res.end();
    }

    const token = /^Bearer\s+(.+)$/i.exec(auth ?? "")?.[1] ?? null;
    if (!token || !fake.tokens.has(token)) return send(res, 401, { error: "unauthorized — run `phd login`, or create a token in the dashboard (Access) and send it as 'Authorization: Bearer <token>'", code: "unauthorized" }, path === "/api/mcp" ? { "www-authenticate": `Bearer resource_metadata="${fake.url}/.well-known/oauth-protected-resource"` } : {});

    if (req.method === "GET" && path === "/api/auth/me") {
      const device = [...fake.devices.values()].find((d) => d.token === token);
      return send(res, 200, { kind: "token", name: device?.name ?? "Test token", scopes: ["read", "write"], tokenId: "tok_1", deviceId: device?.id ?? null, user: { id: TEST_USER_ID, name: "Test Person", email: "person@example.invalid", role: "owner" } });
    }

    if (path === "/api/devices" && req.method === "POST") {
      if (typeof body?.id !== "string" || !DEVICE_ID.test(body.id)) return fail(res, 400, "a device id is required (6–80 characters: letters, digits, . _ -)");
      const prev = fake.devices.get(body.id);
      if (prev?.foreign) return fail(res, 403, "that device is registered to someone else");
      const d = { id: body.id, name: body.name || prev?.name || body.hostname || "Device", hostname: body.hostname ?? null, platform: body.platform ?? null, agentVersion: body.agentVersion ?? null, backgroundSync: body.backgroundSync ?? null, paths: prev?.paths ?? {}, token, lastSeenAt: new Date().toISOString() };
      fake.devices.set(d.id, d);
      const { token: _t, ...shown } = d;
      return send(res, 200, shown);
    }

    if (fake.readOnly && req.method !== "GET" && path !== "/api/agent/resolve") return fail(res, 403, READ_ONLY, { code: "forbidden" });
    if (["POST", "PATCH"].includes(req.method) && /^\/api\/(projects(\/[^/]+)?|groups)$/.test(path) && tooLong(body)) return fail(res, 413, tooLong(body));
    if (path === "/api/projects" && req.method === "GET") return send(res, 200, fake.projects);
    if (path === "/api/projects" && req.method === "POST") {
      const name = String(body?.name ?? "").trim();
      if (!name) return fail(res, 400, "name is required");
      if (fake.projects.some((p) => shortForm(p.name) === shortForm(name))) return fail(res, 409, `a project named "${name}" already exists — names must be unique`);
      const p = { id: "p_" + randomBytes(4).toString("hex"), ref: `proj${fake.projects.length + 1}`, name, framework: body.framework ?? null, frappeApp: body.frappeApp ?? null, repoUrl: body.repoUrl ?? null, rootPath: body.rootPath ?? null, benchPath: body.benchPath ?? null };
      fake.projects.push(p);
      return send(res, 201, { ...p, sopSeeded: 7 });
    }
    /* ── one project, and the groups (dashboard: src/app/api/projects/[id]/route.ts, src/app/api/groups/route.ts) ── */
    const oneProject = /^\/api\/projects\/([^/]+)$/.exec(path);
    if (oneProject && req.method === "PATCH") {
      const p = fake.projects.find((x) => x.id === oneProject[1]);
      if (!p) return fail(res, 404, "project not found");
      const patch = {};
      for (const k of ["name", "rootPath", "description", "repoUrl", "framework", "frappeApp", "benchPath", "groupId", "groupRole", "groupAppRef"]) if (body?.[k] !== undefined) patch[k] = body[k] === "" ? null : String(body[k]);
      // the bench stays in benchPath, and the folder of the project follows the app that is chosen
      if (patch.frappeApp && p.framework === "frappe") { patch.benchPath = p.benchPath ?? p.rootPath; patch.rootPath = `${patch.benchPath}/apps/${patch.frappeApp}`; }
      const other = Object.keys(patch).filter((k) => typeof body.was?.[k] === "string" && (p[k] ?? "") !== body.was[k] && (p[k] ?? "") !== (patch[k] ?? ""));
      if (other.length) return fail(res, 409, "Someone changed this project after you began. Choose which text to keep.", { code: "changed", now: Object.fromEntries(other.map((k) => [k, p[k] ?? ""])) });
      Object.assign(p, patch);
      return send(res, 200, p);
    }
    // The server answers the same for a project that is not there. Its folder on each computer stays until the Bin is emptied.
    if (oneProject && req.method === "DELETE") {
      const at = fake.projects.findIndex((x) => x.id === oneProject[1]);
      if (at >= 0) fake.bin.push(...fake.projects.splice(at, 1));
      return send(res, 200, { ok: true });
    }
    if (path === "/api/files/settings" && req.method === "GET") return fake.binDays === null ? fail(res, 403, "not allowed") : send(res, 200, { settings: { attachmentRetentionDays: 30, binRetentionDays: fake.binDays }, lastRun: null });
    const contentsOf = /^\/api\/projects\/([^/]+)\/contents$/.exec(path);
    if (contentsOf && req.method === "GET" && fake.holds) {
      const id = contentsOf[1];
      if (!fake.projects.some((x) => x.id === id)) return fail(res, 404, "project not found");
      const folders = [...fake.devices.values()].filter((d) => d.paths[id]).map((d) => ({ deviceId: d.id, computer: d.name, path: d.paths[id] }));
      return send(res, 200, { ...NOTHING, pages: fake.docs.size, conversations: [...fake.sessions.values()].filter((x) => x.projectId === id).length, folders, ...fake.holds.get(id) });
    }
    if (path === "/api/groups" && req.method === "GET") return send(res, 200, fake.groups.map((g) => ({ ...g, members: fake.projects.filter((p) => p.groupId === g.id).map((p) => ({ id: p.id, name: p.name, ref: p.ref, role: p.groupRole ?? null, framework: p.framework, app: p.groupAppRef ?? null })) })));
    if (path === "/api/groups" && req.method === "POST") {
      const name = String(body?.name ?? "").trim();
      if (!name) return fail(res, 400, "name is required");
      const g = { id: "g_" + randomBytes(4).toString("hex"), ref: `grp${fake.groups.length + 1}`, name, description: null };
      fake.groups.push(g);
      return send(res, 201, g);
    }

    if (path === "/api/agent/resolve" && req.method === "POST") {
      const cwd = String(body?.cwd ?? "").replace(/\/+$/, "");
      const device = fake.devices.get(body?.deviceId);
      let best = null;
      for (const [pid, p] of Object.entries(device?.paths ?? {})) {
        if ((cwd === p || cwd.startsWith(p + "/")) && (!best || p.length > best.len)) best = { pid, len: p.length };
      }
      const slug = (u) => /[:/]([^/:]+\/[^/]+?)(?:\.git)?\/?$/.exec(String(u ?? ""))?.[1]?.toLowerCase() ?? null;
      let project = best ? fake.projects.find((p) => p.id === best.pid) : null, via = project ? "link" : null;
      if (!project && slug(body?.remoteUrl)) { project = fake.projects.find((p) => slug(p.repoUrl) === slug(body.remoteUrl)) ?? null; via = project ? "remote" : null; }
      if (!project) return send(res, 200, { project: null, via: null });
      return send(res, 200, { project: { id: project.id, ref: project.ref, name: project.name, framework: project.framework, frappeApp: project.frappeApp }, via });
    }
    if (path === "/api/agent/link" && req.method === "POST") {
      if (!fake.projects.some((p) => p.id === body?.projectId)) return fail(res, 404, "no such project");
      const device = fake.devices.get(body?.deviceId);
      if (!device) return fail(res, 404, "unknown device — run `phd login` on this machine");
      if (body.path === null) delete device.paths[body.projectId];
      else if (typeof body.path === "string" && body.path.startsWith("/")) device.paths[body.projectId] = body.path.replace(/\/+$/, "");
      else return fail(res, 400, "path must be an absolute folder path");
      fake.links.push({ deviceId: device.id, projectId: body.projectId, path: body.path });
      const { token: _t, ...shown } = device;
      return send(res, 200, { ok: true, device: shown });
    }
    const docsOf = /^\/api\/projects\/([^/]+)\/docs\/sync$/.exec(path);
    if (docsOf) {
      const project = fake.projects.find((p) => p.id === docsOf[1]);
      if (!project) return fail(res, 404, "Project not found");
      if (fake.hangUp(entry, "before")) return req.socket.destroy();
      if (rawBytes.length > 8_000_000) return fail(res, 413, "This is too large. At most 8 MB can be sent at once. Nothing was saved.");
      const answer = (status, data) => (fake.hangUp(entry, "after") ? req.socket.destroy() : send(res, status, data));
      if (req.method === "POST") { fake.docReports.push(body); return answer(200, { ok: true }); }
      const shown = ({ data, ...file }) => file;
      if (fake.knowsFolders && req.method === "GET" && url.searchParams.has("deviceId") && !fake.devices.get(url.searchParams.get("deviceId"))?.paths[project.id]) return fail(res, 403, "Link the project on this device.");
      if (req.method === "GET" && url.searchParams.has("manifest")) {
        const files = [...fake.docs.values()].map(shown);
        const context = { project: { id: project.id, name: project.name, ref: project.ref }, pages: files.length, ...fake.context };
        const contextVersion = createHash("sha256").update(JSON.stringify(context)).digest("hex");
        const version = createHash("sha256").update(JSON.stringify(files.map((f) => [f.path, f.hash, f.updatedAt]))).digest("hex");
        const registeredRoot = fake.devices.get(url.searchParams.get("deviceId"))?.paths[project.id];
        return answer(200, { files, latest: null, version, registeredRoot, contextVersion, context: url.searchParams.get("context") === contextVersion ? undefined : context });
      }
      fake.docsNow++;
      fake.docsBusiest = Math.max(fake.docsBusiest, fake.docsNow);
      await new Promise((r) => setTimeout(r, 2));      // long enough for a second request to be seen beside it
      fake.docsNow--;
      if (req.method === "GET") {
        const file = [...fake.docs.values()].find((f) => f.id === url.searchParams.get("file"));
        if (!file) return fail(res, 404, "Page not found");
        if (fake.hangUp(entry, "after")) return req.socket.destroy();
        res.writeHead(200, { "content-type": "text/plain" });
        return res.end(file.data);
      }
      const old = fake.docs.get(body.path);
      if (old ? old.updatedAt !== body.base || old.id !== body.id : body.base !== null || body.remove) return fail(res, 409, "The cloud copy changed or is newer. Review both copies before syncing.");
      if (body.remove) { fake.docs.delete(body.path); return answer(200, { removed: true }); }
      const data = Buffer.from(body.data, "base64");
      if (createHash("sha256").update(data).digest("hex") !== body.hash) return fail(res, 400, "File did not arrive intact");
      if (/\.md$/.test(body.path) && data.length > 100_000) return fail(res, 413, "Use UTF-8 Markdown up to 100,000 characters per page.");
      const saved = { id: old?.id ?? "file-" + randomBytes(8).toString("hex"), path: body.path, hash: body.hash, updatedAt: new Date().toISOString(), sourceTime: body.mtime, data };
      fake.docs.set(body.path, saved);
      return answer(old ? 200 : 201, shown(saved));
    }
    if (path === "/api/agent/briefing" && req.method === "GET") {
      const project = fake.projects.find((p) => p.id === url.searchParams.get("project"));
      if (!project) return fail(res, 404, "no such project");
      const event = ["start", "resume", "compact", "prompt"].find((e) => e === url.searchParams.get("event")) ?? "start";
      return send(res, 200, briefing(project, event, url.searchParams.get("app")));
    }
    if (path === "/api/agent/accounts" && req.method === "GET" && fake.accounts) {
      const id = url.searchParams.get("project"), project = fake.projects.find((p) => p.id === id);
      if (!project) return fail(res, 404, "no such project");
      return send(res, 200, { ...(fake.tellsApp && { frappeApp: project.frappeApp }), project: NOBODY, apps: {}, ...fake.accounts[id] });
    }
    if (path === "/api/agent/prompt" && req.method === "POST") {
      const project = fake.projects.find((p) => p.id === body?.projectId);
      if (!project) return fail(res, 404, "no such project");
      const prompt = String(body.prompt ?? "").trim();
      if (prompt) fake.prompts.push({ projectId: project.id, sessionId: body.sessionId ?? null, prompt, deviceId: body.deviceId ?? null, ...(body.app ? { app: body.app } : {}) });
      return send(res, 200, { ok: true, digest: briefing(project, "prompt").digest });
    }

    const proj = /^\/api\/projects\/([^/]+)\/(index|app-api|git\/snapshot|facets\/(?:frappe|rust))$/.exec(path);
    if (proj && req.method === "PUT") {
      const [, id, what] = proj;
      const project = fake.projects.find((p) => p.id === id);
      if (!project) return fail(res, 404, "project not found");
      const own = fake.tellsApp ? { frappeApp: project.frappeApp } : {};
      if (what === "index") {
        if (!body?.index || typeof body.index !== "object") return fail(res, 400, "index (an object) is required");
        fake.index.set(id, { ...body, at: new Date().toISOString() });
        return send(res, 200, { ok: true, indexedAt: new Date().toISOString() });
      }
      if (what === "git/snapshot") {
        if (!DEVICE_ID.test(String(body?.deviceId ?? ""))) return fail(res, 400, "deviceId is required");
        if (!Array.isArray(body.repos)) return fail(res, 400, "repos (an array) is required");
        // one app of the bench that this computer linked: the report of the whole bench stays (dashboard: src/lib/benchReports.ts)
        const [only] = body.repos, folder = fake.devices.get(body.deviceId)?.paths[id];
        if (project.framework === "frappe" && body.repos.length === 1 && !only.app && only.root?.startsWith(`${folder}/apps/`)) return send(res, 200, { ok: true, at: body.at, repos: 0, kept: true, ...own });
        fake.git.set(id, [...(fake.git.get(id) ?? []), body]);
        return send(res, 200, { ok: true, at: body.at ?? new Date().toISOString(), repos: body.repos.length, ...own });
      }
      if (!body?.data || typeof body.data !== "object") return fail(res, 400, "data (an object) is required");
      if (what === "app-api") { fake.appApis.push({ projectId: id, body }); return send(res, 200, { ok: true }); }
      fake.facets.set(`${id}:${what.slice(7)}`, body);
      return send(res, 200, { ok: true, ...own });
    }
    if (proj?.[2] === "index" && req.method === "GET") {
      const { deviceId = null, deviceName = null, at, root } = fake.index.get(proj[1]) ?? {};
      return send(res, 200, at ? { indexed: true, deviceId, deviceName, at, root } : { indexed: false });
    }

    if (path === "/api/claude/sync" && req.method === "POST") {
      if (rawBytes.length > MAX_UPLOAD_BODY) return fail(res, 413, "This is too large. At most 32 MB can be sent at once. Nothing was saved.");
      const b = body ?? {};
      if (typeof b.sessionId !== "string" || !SESSION_ID.test(b.sessionId)) return fail(res, 400, "sessionId is required");
      if (typeof b.deviceId !== "string" || !DEVICE_ID.test(b.deviceId)) return fail(res, 400, "deviceId is required — run `phd login` on this machine");
      const chunk = typeof b.chunk === "string" ? b.chunk : "";
      const offset = Number(b.offset);
      if (!Number.isInteger(offset) || offset < 0) return fail(res, 400, "offset must be a whole number of bytes");
      const bytes = Buffer.byteLength(chunk, "utf8");
      const oneLine = chunk.indexOf("\n") === chunk.length - 1;
      if (bytes > (oneLine ? MAX_LINE : MAX_CHUNK)) {
        return fail(res, 400, oneLine ? `line too large (${bytes} bytes; a single line may be up to ${MAX_LINE})` : `chunk too large (${bytes} bytes; limit ${MAX_CHUNK} — a longer single line must be sent alone)`);
      }
      if (chunk !== "" && !chunk.endsWith("\n")) return fail(res, 400, "a chunk must end on a line boundary (whole JSONL lines)");
      if (!fake.devices.has(b.deviceId)) return fail(res, 404, "unknown device — run `phd login` on this machine");
      const s = fake.sessions.get(b.sessionId);
      const have = s?.byteCount ?? 0;
      if (fake.busyOnce.delete(b.sessionId)) return send(res, 409, { error: "offset mismatch", expectedOffset: offset, busy: true });
      if (offset !== have) return send(res, 409, { error: "offset mismatch", expectedOffset: have });
      const event = b.event === "end" ? "end" : null;
      const projectId = fake.projects.some((p) => p.id === b.projectId) ? b.projectId : s?.projectId ?? null;
      if (!bytes) {
        if (s && event) s.status = "ended";
        if (s) s.projectId = projectId;
        return send(res, 200, { ok: true, byteCount: have, turnCount: s?.turnCount ?? 0, projectId, added: 0 });
      }
      const lines = chunk.split("\n").filter(Boolean);
      const turns = lines.filter((l) => { try { const j = JSON.parse(l); return j.type === "user" || j.type === "assistant"; } catch { return false; } }).length;
      const next = {
        byteCount: have + bytes, raw: (s?.raw ?? "") + chunk, turnCount: (s?.turnCount ?? 0) + turns, status: event ? "ended" : "active",
        projectId, cwd: b.cwd ?? s?.cwd ?? null, gitBranch: b.gitBranch ?? s?.gitBranch ?? null, model: b.model ?? s?.model ?? null,
        deviceId: b.deviceId, posts: (s?.posts ?? 0) + 1, chunkSizes: [...(s?.chunkSizes ?? []), bytes],
        lineCount: (s?.lineCount ?? 0) + lines.length, lastActivityAt: new Date().toISOString(), title: s?.title ?? null,
        userId: s ? s.userId ?? null : TEST_USER_ID,   // the server: the owner of the device that first sent it
      };
      if (s) Object.assign(next, { name: s.name, starred: s.starred, markedAt: s.markedAt });      // a table of its own on the server
      fake.sessions.set(b.sessionId, next);
      return send(res, 200, { ok: true, byteCount: next.byteCount, turnCount: next.turnCount, projectId, added: turns });
    }
    if (path === "/api/claude/files" && req.method === "PUT") {
      if (typeof body?.deviceId !== "string" || !fake.devices.has(body.deviceId)) return fail(res, 404, "unknown device — run `phd login` on this machine");
      const files = (Array.isArray(body.files) ? body.files : []).slice(0, 400).filter((f) => (f?.kind === "memory" || f?.kind === "skill") && typeof f.rel === "string" && f.rel);
      fake.claudeFiles.set(body.deviceId, files);
      return send(res, 200, { ok: true, saved: files.length });
    }
    if (path === "/api/claude/sessions" && req.method === "GET") {
      const project = url.searchParams.get("project");
      const limit = Number(url.searchParams.get("limit")) || 100;
      // a dashboard from before `phd sessions` knows neither `ids` nor the id in `q` (`fake.before` names what it lacks)
      const ids = fake.before.has("ids") ? null : url.searchParams.get("ids")?.split(","), needle = (url.searchParams.get("q") ?? "").trim().toLowerCase();
      const sessions = [...fake.sessions.entries()]
        .filter(([, v]) => !project || v.projectId === project)
        .filter(([id, v]) => (!ids || ids.includes(id)) && (!needle || [v.title, v.name, v.cwd, v.gitBranch].some((t) => t?.toLowerCase().includes(needle))))
        .map(([id, v]) => ({ id, projectId: v.projectId ?? null, userId: v.userId ?? null, deviceId: v.deviceId ?? null, deviceName: fake.devices.get(v.deviceId)?.name ?? v.deviceName ?? null, cwd: v.cwd ?? null, gitBranch: v.gitBranch ?? null, title: v.title ?? null, name: v.name ?? null, starred: v.starred ?? false, ...(v.markedAt && { markedAt: v.markedAt }), lastActivityAt: v.lastActivityAt ?? "2026-01-01T00:00:00.000Z", byteCount: v.byteCount, lineCount: v.lineCount ?? 0, turnCount: v.turnCount ?? 0, status: v.status ?? "active", devices: [v.deviceId].filter(Boolean) }))
        .sort((a, b) => b.lastActivityAt.localeCompare(a.lastActivityAt)).slice(0, limit);
      return send(res, 200, { sessions });
    }
    const rawOf = /^\/api\/claude\/sessions\/([^/]+)\/raw$/.exec(path);
    if (rawOf && req.method === "GET") {
      const v = fake.sessions.get(rawOf[1]);
      if (!v || typeof v.raw !== "string") return fail(res, 404, "no such session");
      return setTimeout(() => { res.writeHead(200, { "content-type": "application/x-ndjson; charset=utf-8", "content-disposition": `attachment; filename="${rawOf[1]}.jsonl"`, "x-content-type-options": "nosniff" }); res.end(v.raw); }, fake.delayMs);
    }
    const sess = /^\/api\/claude\/sessions\/([^/]+)$/.exec(path);
    if (sess && req.method === "DELETE") return fail(res, 403, "only a person at the dashboard can delete a synced session");
    if (sess && req.method === "PATCH") {
      const v = fake.sessions.get(sess[1]);
      if (!v) return fail(res, 404, "no such session");
      for (const k of Object.keys(body)) if (k !== "name" && k !== "starred") return fail(res, 400, `There is no field "${k}" here.`);
      Object.assign(v, "name" in body && { name: body.name?.trim() || null }, "starred" in body && { starred: body.starred }, { markedAt: new Date().toISOString() });
      return send(res, 200, { ok: true });
    }
    if (sess && req.method === "GET") {
      const v = fake.sessions.get(sess[1]);
      if (!v) return fail(res, 404, "no such session");
      return send(res, 200, { session: { id: sess[1], projectId: v.projectId ?? null, userId: v.userId ?? null, deviceId: v.deviceId ?? null, deviceName: fake.devices.get(v.deviceId)?.name ?? v.deviceName ?? null, cwd: v.cwd ?? null, title: v.title ?? null, name: v.name ?? null, starred: v.starred ?? false, ...(v.markedAt && { markedAt: v.markedAt }), byteCount: v.byteCount, status: v.status ?? "active" }, project: fake.projects.find((p) => p.id === v.projectId) ?? null, turns: [] });
    }

    /* ── MCP: JSON-RPC 2.0, single message or batch, JSON answers, 202 for notifications ── */
    /* ── the skills library (dashboard: src/app/api/skills, docs/designs/skills-library.md) ── */
    const skillFiles = (sk) => Object.entries(sk.files).map(([p, v]) => { const buf = Buffer.isBuffer(v) ? v : Buffer.from(v); return { path: p, size: buf.length, sha256: createHash("sha256").update(buf).digest("hex"), buf }; });
    // the canonical manifest, written independently of the agent's lib: files ordered by their UTF-8 bytes
    const skillDigest = (name, files) => createHash("sha256").update(`{"schema":"phd-skill-manifest/1","name":${JSON.stringify(name)},"files":[${[...files].sort((a, b) => Buffer.compare(Buffer.from(a.path), Buffer.from(b.path))).map((f) => `{"path":${JSON.stringify(f.path)},"size":${f.size},"sha256":"${f.sha256}"}`).join(",")}]}`).digest("hex");
    /** every version, newest first, as GET /api/skills/{name} lists them to a token that may write */
    const versionsOf = (name) => {
      const row = (v, state) => ({ seq: v.seq, label: v.label ?? `v${v.seq}`, digest: skillDigest(name, skillFiles(v)), state, by: "ai", createdAt: "2026-12-20T10:00:00.000Z", ...(state === "published" || v.wasPublished ? { publishedAt: "2026-12-20T11:00:00.000Z" } : {}) });
      const now = fake.skills.get(name), waits = fake.pending.get(name);
      return [...(fake.history.get(name) ?? []).map((v) => row(v, v.state)), ...(now ? [row(now, "published")] : []), ...(waits ? [row(waits, "pending")] : [])].sort((a, b) => b.seq - a.seq);
    };
    const summaryOf = (name) => {
      const all = versionsOf(name), ref = (v) => (v ? { seq: v.seq, label: v.label, digest: v.digest, at: v.createdAt, by: "someone" } : null);
      const published = all.find((v) => v.state === "published"), pending = all.find((v) => v.state === "pending" && (!published || v.seq > published.seq));
      return { name, title: name, published: ref(published), pending: ref(pending), versions: all.length };
    };
    const one = /^\/api\/skills\/([a-z0-9][a-z0-9-]{0,63})$/.exec(path);
    if (one && !["uploads", "sync", "import"].includes(one[1]) && req.method === "GET") {
      const versions = versionsOf(one[1]);
      if (!versions.length || fake.skills.get(one[1])?.deleted) return fail(res, 404, "No skill with that name is in the library.", { code: "not_found" });
      return send(res, 200, { skill: summaryOf(one[1]), versions, files: [], skillMd: "", installs: [], canPublish: false });
    }
    if (path === "/api/skills" && req.method === "GET") {
      const skills = [...fake.skills.entries()].filter(([, sk]) => !sk.deleted).map(([name, sk]) => {
        const files = skillFiles(sk), bytes = files.reduce((n, f) => n + f.size, 0);
        return { name, title: name, description: sk.description ?? "", tags: [], published: { seq: sk.seq, label: sk.label ?? `v${sk.seq}`, digest: skillDigest(name, files) }, pending: null, files: files.length, bytes, versions: sk.seq, autoInstall: !!sk.autoInstall, devices: { installed: 0, behind: 0 } };
      });
      return send(res, 200, { skills, totals: { skills: skills.length, bytes: 0, pending: 0, deleted: 0 }, canPublish: false, directUpload: false });
    }
    if (path === "/api/skills/sync" && req.method === "POST") {
      if (typeof body?.deviceId !== "string" || !fake.devices.has(body.deviceId)) return fail(res, 404, "unknown device — run `phd login` on this machine");
      if (!Array.isArray(body.installed)) return fail(res, 400, "installed is a list of { name, digest, seq, scope, lite }.");
      fake.installs.set(body.deviceId, body.installed);
      if (fake.syncAnswer) return send(res, 200, fake.syncAnswer);
      const live = [...fake.skills].filter(([, sk]) => !sk.deleted);
      const item = ([name, sk]) => ({ autoSync: true, name, seq: sk.seq ?? 1, label: sk.label ?? `v${sk.seq ?? 1}`, digest: skillDigest(name, skillFiles(sk)), bytes: 0 });
      const digests = new Map(live.map((e) => [e[0], item(e).digest]));
      const have = new Set(body.installed.filter(i => i?.scope === "user").map((i) => i?.name));
      return send(res, 200, {
        updates: live.filter(([name, sk]) => sk.autoInstall && body.installed.some((i) => i?.scope === "user" && i.name === name && i.digest !== digests.get(name))).map(item),
        autoInstall: live.filter(([name, sk]) => sk.autoInstall && !have.has(name)).map(item),
        removed: [...have].filter((n) => !digests.has(n)),
      });
    }
    /* sending a skill up — written from the dashboard's src/lib/skills/uploads.ts, not from the agent's lib */
    const sha256Of = (buf) => createHash("sha256").update(buf).digest("hex");
    const everyVersion = () => [...fake.skills.values(), ...fake.pending.values(), ...[...fake.history.values()].flat()];
    const held = () => {
      const have = new Set();
      for (const sk of everyVersion()) for (const f of skillFiles(sk)) have.add(f.sha256);
      return have;
    };
    if (path === "/api/skills/uploads" && req.method === "POST") {
      const bad = (m) => fail(res, 400, m, { code: "bad_request" });
      if (typeof body?.name !== "string" || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(body.name)) return bad("A skill name is lower-case letters, digits and hyphens.");
      if (body.note !== undefined && typeof body.note !== "string") return bad("note is a short line of text.");
      if (!Array.isArray(body.files) || !body.files.length) return bad("files is a list of { path, size, sha256 }.");
      for (const f of body.files) if (typeof f?.path !== "string" || !Number.isSafeInteger(f.size) || f.size < 0 || !/^[0-9a-f]{64}$/.test(f.sha256 ?? "")) return bad("files is a list of { path, size, sha256 }.");
      if (!body.files.some((f) => f.path === "SKILL.md")) return bad("A skill needs a SKILL.md at its top.");
      if (fake.skills.get(body.name)?.deleted) return fail(res, 409, "A skill with this name was deleted. Restore it first, or choose another name.", { code: "conflict" });
      // compared with the NEWEST version, waiting or published, as the real library does
      if (versionsOf(body.name)[0]?.digest === skillDigest(body.name, body.files)) return send(res, 200, { unchanged: true, skill: summaryOf(body.name) });
      const id = randomBytes(18).toString("base64url"), sig = randomBytes(8).toString("hex"), have = held();
      fake.uploads.set(id, { name: body.name, note: body.note ?? "", files: body.files, parts: new Map(), whole: new Map(), sig, open: true, commits: 0 });
      const missing = [], seen = new Set();
      for (const f of body.files) {
        if (!f.size || have.has(f.sha256) || seen.has(f.sha256)) continue;
        seen.add(f.sha256);
        const direct = fake.directUpload && f.size > fake.partBytes;
        missing.push({ sha256: f.sha256, size: f.size, ...(direct ? { url: fake.signedUrl ? fake.signedUrl(id, f.sha256) : `${fake.url}/__bucket/${id}/${f.sha256}?sig=${sig}`, headers: { "content-type": "application/octet-stream", "x-goog-content-length-range": `${f.size},${f.size}` } } : {}) });
      }
      return send(res, 201, { unchanged: false, uploadId: id, digest: skillDigest(body.name, body.files), expiresAt: new Date(Date.now() + 3_600_000).toISOString(), partBytes: fake.partBytes, missing: [...missing, ...fake.extraMissing] });
    }
    const upRoute = /^\/api\/skills\/uploads\/([A-Za-z0-9_-]{8,80})(?:\/(commit)|\/blobs\/([0-9a-f]{64}))?$/.exec(path);
    if (upRoute) {
      const up = fake.uploads.get(upRoute[1]);
      if (!up || !up.open) return fail(res, 404, "No upload with that id is open.", { code: "not_found" });
      if (req.method === "DELETE" && !upRoute[2] && !upRoute[3]) { up.open = false; up.givenUp = true; return send(res, 200, { ok: true }); }
      if (req.method === "PUT" && upRoute[3]) {
        const f = up.files.find((x) => x.sha256 === upRoute[3]);
        if (!f) return fail(res, 400, "That file is not part of this upload.", { code: "bad_request" });
        const parts = Math.max(1, Math.ceil(f.size / fake.partBytes));
        const given = url.searchParams.get("part");
        const part = given === null ? 1 : Number(given);
        if (!Number.isInteger(part) || part < 1 || part > parts || (given === null && parts > 1)) return fail(res, 400, `This file goes in ${parts} parts: send ?part=1 to ?part=${parts}.`, { code: "bad_request" });
        const want = part < parts ? fake.partBytes : f.size - (parts - 1) * fake.partBytes;
        if (rawBytes.length !== want) return fail(res, 400, `Part ${part} is ${want} bytes, not ${rawBytes.length}.`, { code: "bad_request" });
        if (parts === 1 && sha256Of(rawBytes) !== f.sha256) return fail(res, 400, "A file arrived damaged (its checksum did not match). Send it again.", { code: "sha_mismatch", path: f.path });
        if (!up.parts.has(f.sha256)) up.parts.set(f.sha256, new Map());
        up.parts.get(f.sha256).set(part, rawBytes);
        return send(res, 200, { sha256: f.sha256, part, parts, already: false });
      }
      if (req.method === "POST" && upRoute[2] === "commit") {
        up.commits++;
        for (const lost of fake.dropOnce) { up.parts.delete(lost); up.whole.delete(lost); }
        fake.dropOnce.clear();
        const have = held(), bytesOf = new Map(), missing = [];
        for (const f of up.files) {
          if (!f.size) { bytesOf.set(f.path, Buffer.alloc(0)); continue; }
          const parts = Math.max(1, Math.ceil(f.size / fake.partBytes)), got = up.parts.get(f.sha256);
          const buf = up.whole.get(f.sha256) ?? (got && got.size === parts ? Buffer.concat([...got.entries()].sort((a, b) => a[0] - b[0]).map((e) => e[1])) : null);
          if (buf) {
            if (buf.length !== f.size || sha256Of(buf) !== f.sha256) { up.open = false; return fail(res, 400, "A file arrived damaged (its checksum did not match). Send it again.", { code: "sha_mismatch", path: f.path }); }
            bytesOf.set(f.path, buf);
          } else if (have.has(f.sha256)) {
            // already in the library: the bytes come from the skill that holds them
            for (const sk of everyVersion()) for (const x of skillFiles(sk)) if (x.sha256 === f.sha256) bytesOf.set(f.path, x.buf);
          } else if (!missing.some((m) => m.sha256 === f.sha256)) missing.push({ sha256: f.sha256, size: f.size });
        }
        if (missing.length) return fail(res, 409, `${missing.length} file(s) have not arrived yet. Send them, then commit again.`, { code: "incomplete", missing });
        up.open = false;
        const now = fake.skills.get(up.name), seq = (versionsOf(up.name)[0]?.seq ?? 0) + 1;
        const version = { seq, label: `v${seq}`, note: up.note, description: now?.description ?? "", files: Object.fromEntries(bytesOf) };
        fake.arrive(up.name, version);
        if (fake.pushPublishes) fake.publish(up.name);
        return send(res, 200, { skill: summaryOf(up.name), version: versionsOf(up.name)[0], published: fake.pushPublishes, flags: fake.pushFlags, unchanged: false });
      }
    }

    const skillRoute = /^\/api\/skills\/([a-z0-9][a-z0-9-]{0,63})\/(manifest|file)$/.exec(path);
    if (skillRoute && req.method === "GET") {
      // `seq` without `published=1`: any version, for a token that may write (viewerFor in src/lib/skills/http.ts)
      const seq = url.searchParams.get("published") === "1" ? null : Number(url.searchParams.get("seq")) || null, name = skillRoute[1];
      const sk = seq ? [fake.skills.get(name), fake.pending.get(name), ...(fake.history.get(name) ?? [])].find((v) => v?.seq === seq) : fake.skills.get(name);
      if (!sk || sk.deleted) return fail(res, 404, "No skill with that name is in the library.", { code: "not_found" });
      const files = skillFiles(sk), digest = skillDigest(skillRoute[1], files);
      if (skillRoute[2] === "manifest") {
        if (req.headers["if-none-match"] === `"${digest}"`) { res.writeHead(304, { etag: `"${digest}"` }); return res.end(); }
        let answer = { name: skillRoute[1], seq: sk.seq, label: sk.label ?? `v${sk.seq}`, digest, manifest: { schema: "phd-skill-manifest/1", name: skillRoute[1], files: files.map(({ buf: _b, ...f }) => f) } };
        if (fake.manifestPatch) answer = fake.manifestPatch(answer) ?? answer;
        return send(res, 200, answer, { etag: `"${digest}"` });
      }
      const f = files.find((x) => x.path === url.searchParams.get("path"));
      if (!f) return fail(res, 404, "That file is not in this skill.", { code: "not_found" });
      const bytes = fake.skillTamper.get(f.path) ?? f.buf;
      res.writeHead(200, { "content-type": "application/octet-stream", "content-length": String(bytes.length), etag: `"${f.sha256}"` });
      return res.end(bytes);
    }

    if (path === "/api/mcp" && req.method === "POST") {
      const one = (m) => {
        if (!m || m.jsonrpc !== "2.0" || typeof m.method !== "string") return { jsonrpc: "2.0", id: m?.id ?? null, error: { code: -32600, message: "invalid request" } };
        if (m.id === undefined) return null;   // a notification
        if (m.method === "initialize") return { jsonrpc: "2.0", id: m.id, result: { protocolVersion: m.params?.protocolVersion ?? "2025-06-18", capabilities: { tools: { listChanged: false } }, serverInfo: { name: "the-phd-engineer", version: "9.9.9" }, instructions: "Cards are the only unit of work." } };
        if (m.method === "ping") return { jsonrpc: "2.0", id: m.id, result: {} };
        if (m.method === "tools/list") return { jsonrpc: "2.0", id: m.id, result: { tools: fake.mcpTools } };
        if (m.method === "tools/call") {
          if (!fake.mcpTools.some((t) => t.name === m.params?.name)) return { jsonrpc: "2.0", id: m.id, error: { code: -32602, message: `unknown tool ${m.params?.name}` } };
          return { jsonrpc: "2.0", id: m.id, result: { content: [{ type: "text", text: JSON.stringify({ tool: m.params.name, args: m.params.arguments ?? {} }) }] } };
        }
        return { jsonrpc: "2.0", id: m.id, error: { code: -32601, message: `method not found: ${m.method}` } };
      };
      if (Array.isArray(body)) {
        const out = body.map(one).filter(Boolean);
        return out.length ? send(res, 200, out) : send(res, 202, undefined);
      }
      const out = one(body);
      return out ? send(res, 200, out) : send(res, 202, undefined);
    }

    return fail(res, 404, `no such route: ${req.method} ${path}`);
  }

  const server = http.createServer((req, res) => { handle(req, res).catch((e) => { try { fail(res, 500, String(e?.message ?? e)); } catch { /* socket gone */ } }); });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  fake.url = `http://127.0.0.1:${server.address().port}`;
  fake.port = server.address().port;
  return fake;
}
