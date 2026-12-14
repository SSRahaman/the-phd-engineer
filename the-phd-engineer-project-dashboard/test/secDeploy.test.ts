import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";

/*
  deploy/deploy.sh against a stand-in `gcloud` and a stand-in Firebase Rules API.

  >>> WHY: the deploy runs against someone's real Google Cloud project, often an existing Firebase
  project. What it refuses to touch (a database whose published rules let web and mobile apps in,
  a bucket that is someone else's or not private), how narrowly it grants access, and which
  sign-in settings it leaves on can only be seen by running it. Here every gcloud call is answered
  by a stub and written to a log; the Rules API is a local server; the real gcloud is never on PATH.
*/

const root = path.resolve(import.meta.dirname, "..");
const SCRIPT = path.join(root, "deploy/deploy.sh");
const work = mkdtempSync(path.join(tmpdir(), "phd-secdeploy-"));
const bin = path.join(work, "bin");
const NUMBER = "123456789012";
const TOKEN = "ya29.stub-token-THAT-must-never-leak_0123456789";

// ── the stand-in gcloud: answers from a per-run state file, logs every call ──────────────────
const STUB = `#!${process.execPath}
const fs = require("fs");
const args = process.argv.slice(2);
fs.appendFileSync(process.env.STUB_LOG, JSON.stringify(args) + "\\n");
const state = JSON.parse(fs.readFileSync(process.env.STUB_STATE, "utf8"));
const save = () => fs.writeFileSync(process.env.STUB_STATE, JSON.stringify(state));
const rest = []; for (let i = 0; i < args.length; i++) { if (args[i] === "--project") i++; else if (args[i] !== "--quiet") rest.push(args[i]); }
const cmd = rest.join(" ");
const flag = (n) => { const a = rest.find((x) => x.startsWith("--" + n + "=")); return a ? a.slice(n.length + 3) : undefined; };
const out = (s) => { process.stdout.write(s); process.exit(0); };
const fail = (s) => { process.stderr.write("ERROR: " + s + "\\n"); process.exit(1); };
const has = (p) => cmd.startsWith(p);
if (has("config get-value")) out("");
if (has("projects describe")) out(state.projectNumber + "\\n");
if (has("auth print-access-token")) out(state.token + "\\n");
if (has("firestore databases describe")) { const t = state.databases[flag("database")]; t ? out(t + "\\n") : fail("NOT_FOUND: the database does not exist"); }
if (has("firestore databases create")) { state.databases[flag("database")] = "FIRESTORE_NATIVE"; save(); out(""); }
if (has("storage buckets describe")) { if (!state.bucket) fail("gs://x not found: 404"); out(rest.includes("--raw") ? JSON.stringify(state.bucket) : "name: x\\n"); }
if (has("storage buckets create")) { state.bucket = { name: rest[3], projectNumber: state.projectNumber, iamConfiguration: { uniformBucketLevelAccess: { enabled: true }, publicAccessPrevention: "enforced" } }; save(); out(""); }
if (has("projects remove-iam-policy-binding")) { if (state.projectWideGrant) { state.projectWideGrant = false; save(); out(""); } fail("Policy binding with the specified principal, role, and condition not found!"); }
if (has("secrets describe")) { state.secrets.includes(rest[2]) ? out("name: " + rest[2] + "\\n") : fail("NOT_FOUND: secret"); }
if (has("secrets versions access")) out("stub-secret-value");
if (has("secrets create")) { fs.readFileSync(0); state.secrets.push(rest[2]); save(); out(""); }
if (has("run services describe")) { state.service ? out(JSON.stringify(state.service)) : fail("Cannot find service"); }
const fine = ["services enable", "firestore indexes", "firestore fields", "storage buckets add-iam-policy-binding", "iam service-accounts describe",
  "iam service-accounts create", "projects add-iam-policy-binding", "secrets add-iam-policy-binding", "run deploy", "run services update"];
if (fine.some(has)) out("");
fail("the stub gcloud does not know: " + cmd);
`;

// ── the stand-in Firebase Rules API, keyed by project so runs can go in parallel ─────────────
type Answer = { status: number; body: unknown };
type Rules = { releases?: Record<string, Answer>; rulesets?: Record<string, Answer> };
type Seen = { url: string; auth?: string; userProject?: string };
const rulesFor = new Map<string, Rules>();
const seenFor = new Map<string, Seen[]>();
let server: Server;
let api = "";

const PATH = [bin, ...(process.env.PATH ?? "").split(path.delimiter).filter((d) => d && !existsSync(path.join(d, "gcloud")))].join(path.delimiter);

before(async () => {
  mkdirSync(bin);
  writeFileSync(path.join(bin, "gcloud"), STUB); chmodSync(path.join(bin, "gcloud"), 0o755);
  // curl is the real one, behind a wrapper that writes down its arguments (the token must not be among them).
  const curl = execFileSync("bash", ["-c", "command -v curl"], { encoding: "utf8" }).trim();
  // Anything but this machine answers like a network that is not there: no test reaches the internet.
  writeFileSync(path.join(bin, "curl"), [
    "#!/usr/bin/env bash",
    `printf '%s\\n' "$*" >> "$STUB_CURL_LOG"`,
    `for a in "$@"; do if [[ "$a" =~ ^http://127\\.0\\.0\\.1:[0-9]+/ ]]; then exec ${curl} "$@"; fi; done`,
    "printf 000; exit 7", "",
  ].join("\n"));
  chmodSync(path.join(bin, "curl"), 0o755);
  server = createServer((req, res) => {
    const m = /^\/v1\/projects\/([^/]+)\/(releases|rulesets)\/(.+)$/.exec(req.url ?? "");
    const project = m?.[1] ?? "";
    const seen = seenFor.get(project) ?? [];
    seen.push({ url: req.url ?? "", auth: req.headers.authorization, userProject: req.headers["x-goog-user-project"] as string | undefined });
    seenFor.set(project, seen);
    const rules = rulesFor.get(project) ?? {};
    const answer = !m ? undefined : m[2] === "releases" ? rules.releases?.[m[3]] : rules.rulesets?.[`projects/${project}/rulesets/${m[3]}`];
    const a = answer ?? { status: 404, body: { error: { code: 404, status: "NOT_FOUND", message: "not found" } } };
    res.writeHead(a.status, { "content-type": "application/json" });
    res.end(JSON.stringify(a.body));
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const addr = server.address();
  api = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
});

after(() => { server?.close(); rmSync(work, { recursive: true, force: true }); });

type State = {
  projectNumber: string; token: string; databases: Record<string, string>; bucket: unknown;
  projectWideGrant: boolean; secrets: string[]; service: unknown;
};
type Run = { project: string; code: number; out: string; err: string; calls: string[][]; curl: string; seen: Seen[] };

let runs = 0;
async function deploy(args: string[], opts: { state?: Partial<State>; rules?: (project: string) => Rules; env?: Record<string, string> } = {}): Promise<Run> {
  const project = `acme-${++runs}`;
  const dir = path.join(work, project);
  mkdirSync(dir);
  const state: State = {
    projectNumber: NUMBER, token: TOKEN, databases: {}, bucket: null, projectWideGrant: false, service: null,
    secrets: ["phd-engineer-secret", "phd-engineer-setup-code", "phd-engineer-cron-secret"], ...opts.state,
  };
  writeFileSync(path.join(dir, "state.json"), JSON.stringify(state));
  writeFileSync(path.join(dir, "gcloud.log"), "");
  writeFileSync(path.join(dir, "curl.log"), "");
  if (opts.rules) rulesFor.set(project, opts.rules(project));
  const env: NodeJS.ProcessEnv = {
    NODE_ENV: "test", PATH, HOME: dir, TMPDIR: dir, LANG: "C.UTF-8", NO_PROXY: "127.0.0.1", no_proxy: "127.0.0.1",
    STUB_STATE: path.join(dir, "state.json"), STUB_LOG: path.join(dir, "gcloud.log"), STUB_CURL_LOG: path.join(dir, "curl.log"),
    PHD_TEST_RULES_API: api, ...opts.env,
  };
  const { code, out, err } = await new Promise<{ code: number; out: string; err: string }>((done) => {
    execFile("bash", [SCRIPT, ...args, "--project", project, "--region", "us-central1"], { env, timeout: 60_000 }, (e, stdout, stderr) => {
      done({ code: e ? (typeof e.code === "number" ? e.code : -1) : 0, out: String(stdout), err: String(stderr) });
    });
  });
  const calls = readFileSync(path.join(dir, "gcloud.log"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as string[]);
  return { project, code, out, err, calls, curl: readFileSync(path.join(dir, "curl.log"), "utf8"), seen: seenFor.get(project) ?? [] };
}

// The gcloud calls whose command words (flags left out) contain `words`, plus every flag in `flags`.
const called = (r: Run, words: string, ...flags: string[]) =>
  r.calls.filter((c) => ` ${c.filter((a) => !a.startsWith("-")).join(" ")} `.includes(` ${words} `) && flags.every((f) => c.includes(f)));
// Rules published for a database: the release names a ruleset, the ruleset holds the source.
const published = (source: string, release = "cloud.firestore") => (project: string): Rules => ({
  releases: { [release]: { status: 200, body: { name: `projects/${project}/releases/${release}`, rulesetName: `projects/${project}/rulesets/rs-1` } } },
  rulesets: { [`projects/${project}/rulesets/rs-1`]: { status: 200, body: { name: `projects/${project}/rulesets/rs-1`, source: { files: [{ name: "firestore.rules", content: source }] } } } },
});
const releaseAnswer = (status: number, body: unknown) => (): Rules => ({ releases: { "cloud.firestore": { status, body } } });
const wrap = (body: string) => `rules_version = '2';\nservice cloud.firestore {\n  match /databases/{database}/documents {\n    match /{document=**} {\n      ${body}\n    }\n  }\n}\n`;
const EXISTING = { databases: { "(default)": "FIRESTORE_NATIVE" } };
const nothingWritten = (r: Run) => {
  for (const w of ["firestore indexes", "firestore fields", "storage buckets", "projects add-iam-policy-binding", "secrets create", "run deploy", "run services update"]) {
    assert.equal(called(r, w).length, 0, `"${w}" ran before the deploy stopped`);
  }
};
const noLeak = (r: Run) => {
  assert.ok(!r.curl.includes(TOKEN), "the access token was on curl's command line");
  assert.ok(!r.calls.some((c) => c.join(" ").includes(TOKEN)), "the access token was passed to gcloud");
  assert.ok(!r.out.includes(TOKEN) && !r.err.includes(TOKEN), "the access token was printed");
};

// ── 1. an existing database's published Firebase security rules ─────────────────────────────

test("an existing database whose published rules can let clients in stops the deploy before anything is written", async () => {
  const open = [
    wrap("allow read, write: if request.time < timestamp.date(2027, 1, 1);"), // Firebase test mode
    wrap("allow read, write: if request.auth != null;"),
    wrap("allow read;"),
    wrap("allow read: if false;\n      allow write: if true;"),
    wrap("allow read, write: if false || request.auth.uid == 'x';"),
    "service cloud.firestore {\n  match /databases/{database}/documents {\n    match /users/{uid} { allow read: if request.auth.uid == uid; }\n  }\n}\n",
  ];
  const results = await Promise.all(open.map(async (source) => ({ source, r: await deploy(["provision"], { state: EXISTING, rules: published(source) }) })));
  for (const { r, source } of results) {
    assert.equal(r.code, 1, `${source}\n${r.out}\n${r.err}`);
    assert.match(r.err, /already has Firebase security rules that can let web and mobile apps read or write it directly \(line \d+: /);
    assert.match(r.err, /This run has written nothing to database "\(default\)"/);
    assert.match(r.err, /run again with --database phd-engineer\. Only the \(default\) database is covered by Firestore's free daily quota, so a named one is billed from its first read\./);
    assert.match(r.err, /run again with --accept-existing-rules/);
    nothingWritten(r);
    // Looked up for real: the release, then its ruleset, with the operator's token in a header only.
    assert.deepEqual(r.seen.map((s) => s.url), [`/v1/projects/${r.project}/releases/cloud.firestore`, `/v1/projects/${r.project}/rulesets/rs-1`]);
    for (const s of r.seen) { assert.equal(s.auth, `Bearer ${TOKEN}`); assert.equal(s.userProject, r.project); }
    noLeak(r);
  }
  assert.match(results[0].r.err, /line 5: allow read, write: if request\.time < timestamp\.date\(2027, 1, 1\);/);
});

test("published rules that allow nothing, no published rules, or the Rules API off in this project let the deploy go on", async () => {
  const cases: { why: string; rules: (project: string) => Rules; says: RegExp }[] = [
    { why: "locked mode", rules: published(wrap("allow read, write: if false;")), says: /the published rules allow nothing/ },
    { why: "comments and strings are not rules", rules: published(`// allow read, write: if true;\n/* allow write: if true; */\nservice cloud.firestore {\n  function f() { return 'allow read: if true;'; }\n  match /databases/{database}/documents {\n    match /{document=**} { allow get, list: if (false); allow write: if false }\n  }\n}\n`), says: /the published rules allow nothing/ },
    { why: "no rules at all", rules: published("service cloud.firestore {}\n"), says: /the published rules allow nothing/ },
    { why: "nothing published (404)", rules: () => ({}), says: /no security rules are published for it/ },
    {
      why: "Rules API turned off in this project",
      rules: releaseAnswer(403, { error: { code: 403, status: "PERMISSION_DENIED", message: "Firebase Rules API has not been used in project 123456789012 before or it is disabled.", details: [{ "@type": "type.googleapis.com/google.rpc.ErrorInfo", reason: "SERVICE_DISABLED", domain: "googleapis.com", metadata: { consumer: `projects/${NUMBER}`, service: "firebaserules.googleapis.com" } }] } }),
      says: /the Firebase Rules API is not turned on in this project/,
    },
  ];
  const results = await Promise.all(cases.map((c) => deploy(["provision"], { state: EXISTING, rules: c.rules })));
  results.forEach((r, i) => {
    assert.equal(r.code, 0, `${cases[i].why}\n${r.out}\n${r.err}`);
    assert.match(r.out, new RegExp(`web and mobile apps cannot reach database "\\(default\\)": ${cases[i].says.source}`), cases[i].why);
    assert.ok(called(r, "firestore indexes composite create").length > 0, "the indexes are created once the rules are known to be closed");
    noLeak(r);
  });
});

test("an answer that does not prove the rules closed stops the deploy", async () => {
  const disabledElsewhere = { error: { code: 403, status: "PERMISSION_DENIED", message: "API disabled", details: [{ reason: "SERVICE_DISABLED", metadata: { consumer: "projects/999", service: "firebaserules.googleapis.com" } }] } };
  const cases: { why: string; rules: () => Rules; says: RegExp }[] = [
    { why: "no permission", rules: releaseAnswer(403, { error: { code: 403, status: "PERMISSION_DENIED", message: "The caller does not have permission" } }), says: /answered 403: The caller does not have permission/ },
    { why: "the API is off in some OTHER project", rules: releaseAnswer(403, disabledElsewhere), says: /answered 403: API disabled/ },
    { why: "server error", rules: releaseAnswer(500, { error: { code: 500, message: "internal" } }), says: /answered 500: internal/ },
    { why: "a release naming no ruleset", rules: releaseAnswer(200, { name: "x", rulesetName: "../../evil" }), says: /the published rules name no ruleset/ },
  ];
  const results = await Promise.all(cases.map((c) => deploy(["provision"], { state: EXISTING, rules: c.rules })));
  results.forEach((r, i) => {
    assert.equal(r.code, 1, cases[i].why);
    assert.match(r.err, /Could not read the Firebase security rules of database "\(default\)"/, cases[i].why);
    assert.match(r.err, cases[i].says, cases[i].why);
    assert.match(r.err, /--accept-existing-rules/);
    nothingWritten(r);
  });
  // No token from gcloud: stop, never ask the API without one.
  const r = await deploy(["provision"], { state: { ...EXISTING, token: "" } });
  assert.equal(r.code, 1);
  assert.match(r.err, /gcloud gave no access token/);
  assert.equal(r.seen.length, 0);
  nothingWritten(r);
});

test("a named database is looked up under its own release, and the way out names another database", async () => {
  const named = { databases: { "team-db": "FIRESTORE_NATIVE" } };
  // Open rules on (default) are not this database's: they are not even asked for.
  const r = await deploy(["provision", "--database", "team-db"], { state: named, rules: published(wrap("allow read: if true;")) });
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(r.seen.map((s) => s.url), [`/v1/projects/${r.project}/releases/cloud.firestore/team-db`]);

  const r2 = await deploy(["provision", "--database", "team-db"], { state: named, rules: published(wrap("allow read: if true;"), "cloud.firestore/team-db") });
  assert.equal(r2.code, 1);
  assert.match(r2.err, /Database "team-db" already has Firebase security rules/);
  assert.match(r2.err, /run again with --database phd-engineer\.\n/);
  assert.doesNotMatch(r2.err, /free daily quota/, "the quota note is about leaving (default) only");
});

test("a database this run creates is not looked up, and the person is told never to open it to clients", async () => {
  const r = await deploy(["provision"]);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.seen.length, 0);
  assert.equal(called(r, "firestore databases create").length, 1);
  assert.match(r.out, /Never publish Firebase security rules that open this database to web or mobile apps/);
  // On a later run it is an existing database like any other.
  const again = await deploy(["provision"], { state: EXISTING });
  assert.equal(again.code, 0, again.err);
  assert.equal(again.seen.length, 1, "a re-run checks the database it no longer knows it created");
});

test("--accept-existing-rules skips the lookup and says so", async () => {
  const r = await deploy(["provision", "--accept-existing-rules"], { state: EXISTING, rules: published(wrap("allow read, write: if true;")) });
  assert.equal(r.code, 0, r.err);
  assert.equal(r.seen.length, 0);
  assert.match(r.err, /Security rules of database "\(default\)" not checked \(--accept-existing-rules\)/);
});

test("configure or release run on their own check the database before pointing the service at it", async () => {
  for (const step of ["configure", "release"]) {
    const r = await deploy([step], { state: EXISTING, rules: published(wrap("allow read, write: if request.auth != null;")) });
    assert.equal(r.code, 1, step);
    assert.match(r.err, /already has Firebase security rules/);
    assert.equal(called(r, "run services update").length + called(r, "run deploy").length, 0, `${step} touched the service`);
  }
});

// ── 2. an existing bucket ────────────────────────────────────────────────────────────────────

test("an existing bucket is used only if it is in this project, uniform and closed to the public", async () => {
  const bucket = (projectNumber: string, ubla: boolean, pap: string) => ({ name: "b", projectNumber, iamConfiguration: { uniformBucketLevelAccess: { enabled: ubla }, publicAccessPrevention: pap } });
  const cases = [
    { why: "someone else's", bucket: bucket("999999999999", true, "enforced"), says: /belongs to another Google Cloud project \(project number 999999999999; 'acme-\d+' is 123456789012\)\..*Pass --bucket <another-name>\./ },
    { why: "fine-grained access", bucket: bucket(NUMBER, false, "enforced"), says: /fine-grained access\)\. Turn on uniform access: gcloud storage buckets update gs:\/\/acme-\d+-phd-files --uniform-bucket-level-access/ },
    { why: "public access allowed", bucket: bucket(NUMBER, true, "inherited"), says: /does not prevent public access\. Turn that on: gcloud storage buckets update gs:\/\/acme-\d+-phd-files --public-access-prevention/ },
    { why: "no project number reported", bucket: { name: "b", iamConfiguration: { uniformBucketLevelAccess: { enabled: true }, publicAccessPrevention: "enforced" } }, says: /a project gcloud did not name/ },
  ];
  const results = await Promise.all(cases.map((c) => deploy(["provision"], { state: { bucket: c.bucket } })));
  results.forEach((r, i) => {
    assert.equal(r.code, 1, cases[i].why);
    assert.match(r.err, cases[i].says, `${cases[i].why}: ${r.err}`);
    assert.match(r.err, /Nothing was stored in it, and no access to it was granted\./);
    assert.equal(called(r, "storage buckets add-iam-policy-binding").length, 0, `${cases[i].why}: access was granted`);
    assert.equal(called(r, "storage buckets describe", "--raw").length, 1);
  });

  const mine = await deploy(["provision"], { state: { bucket: bucket(NUMBER, true, "enforced") } });
  assert.equal(mine.code, 0, mine.err);
  assert.match(mine.out, /bucket gs:\/\/acme-\d+-phd-files exists \(in this project; private: uniform access, public access prevented\)/);
  assert.equal(called(mine, "storage buckets add-iam-policy-binding").length, 1);

  // One the run creates is checked the same way (a name taken meanwhile cannot slip through).
  const made = await deploy(["provision"]);
  assert.equal(made.code, 0, made.err);
  assert.equal(called(made, "storage buckets create").length, 1);
  assert.equal(called(made, "storage buckets describe", "--raw").length, 1);
});

// ── 3. the service account's Firestore access ────────────────────────────────────────────────

test("Firestore access is granted on the one database, and an earlier project-wide grant is taken away", async () => {
  const r = await deploy(["provision"], { state: { projectWideGrant: true } });
  assert.equal(r.code, 0, r.err);
  const grants = r.calls.filter((c) => c.includes("add-iam-policy-binding") && c.includes("--role=roles/datastore.user"));
  assert.equal(grants.length, 1);
  assert.ok(!grants[0].includes("--condition=None"), "a project-wide grant");
  assert.ok(grants[0].includes(`--condition=expression=resource.name=="projects/${r.project}/databases/(default)",title=phd: database (default) only`), grants[0].join(" "));
  const removes = r.calls.filter((c) => c.includes("remove-iam-policy-binding"));
  assert.equal(removes.length, 1);
  assert.ok(removes[0].includes("--condition=None") && removes[0].includes("--role=roles/datastore.user"));
  assert.ok(r.calls.indexOf(grants[0]) < r.calls.indexOf(removes[0]), "the narrow grant comes first, so the service never loses access");
  assert.match(r.out, /removed the earlier project-wide Firestore grant/);
  assert.match(r.out, /can use Firestore database "\(default\)" and the files in gs:\/\/acme-\d+-phd-files, and \(next step\) read its own secrets — the script grants it nothing else/);
  assert.doesNotMatch(r.out, /can use Firestore and gs:\/\/\S+ — nothing else/);

  // Nothing to take away: no warning, same narrow grant. A (default) database in Datastore mode
  // (another app's) moves the app to its own database, and the grant names that one.
  const datastore = await deploy(["provision"], { state: { databases: { "(default)": "DATASTORE_MODE" } } });
  assert.equal(datastore.code, 0, datastore.err);
  assert.doesNotMatch(datastore.err, /Could not remove/);
  const g = datastore.calls.find((c) => c.includes("add-iam-policy-binding") && c.includes("--role=roles/datastore.user"))!;
  assert.ok(g.includes(`--condition=expression=resource.name=="projects/${datastore.project}/databases/phd-engineer",title=phd: database phd-engineer only`), g.join(" "));
});

// ── 4. sign-in settings that stay on the service ─────────────────────────────────────────────

const updateOf = (r: Run) => {
  const u = called(r, "run services update")[0];
  assert.ok(u, `no service update:\n${r.err}`);
  const value = (f: string) => { const i = u.indexOf(f); return i < 0 ? undefined : u[i + 1]; };
  return { env: value("--update-env-vars") ?? "", secrets: value("--update-secrets") ?? "", removeEnv: value("--remove-env-vars"), removeSecrets: value("--remove-secrets") };
};

test("--allowed-emails \"\" removes the allow-list; left out, the service keeps its own", async () => {
  const [cleared, set, omitted] = await Promise.all([
    deploy(["configure", "--allowed-emails", ""]),
    deploy(["configure", "--allowed-emails", "@acme.com"]),
    deploy(["configure"]),
  ]);
  for (const r of [cleared, set, omitted]) assert.equal(r.code, 0, r.err);
  assert.equal(updateOf(cleared).removeEnv, "PHD_ALLOWED_EMAILS");
  assert.doesNotMatch(updateOf(cleared).env, /PHD_ALLOWED_EMAILS/);
  assert.match(updateOf(set).env, /@@PHD_ALLOWED_EMAILS=@acme\.com(@@|$)/);
  assert.equal(updateOf(set).removeEnv, undefined);
  assert.equal(updateOf(omitted).removeEnv, undefined);
  assert.doesNotMatch(updateOf(omitted).env, /PHD_ALLOWED_EMAILS/);
});

test("--remove-sign-in turns a provider off on the service", async () => {
  const [google, both] = await Promise.all([
    deploy(["configure", "--remove-sign-in", "google"]),
    deploy(["configure", "--remove-sign-in", "github", "--allowed-emails", "", "--remove-sign-in", "google"]),
  ]);
  assert.equal(google.code, 0, google.err);
  assert.equal(updateOf(google).removeEnv, "GOOGLE_OAUTH_CLIENT_ID");
  assert.equal(updateOf(google).removeSecrets, "GOOGLE_OAUTH_CLIENT_SECRET");
  assert.equal(both.code, 0, both.err);
  assert.equal(updateOf(both).removeEnv, "PHD_ALLOWED_EMAILS,GOOGLE_OAUTH_CLIENT_ID,GITHUB_OAUTH_CLIENT_ID");
  assert.equal(updateOf(both).removeSecrets, "GOOGLE_OAUTH_CLIENT_SECRET,GITHUB_OAUTH_CLIENT_SECRET");

  const [contradiction, unknown] = await Promise.all([
    deploy(["configure", "--remove-sign-in", "google"], { env: { GOOGLE_OAUTH_CLIENT_ID: "1234-abc.apps.googleusercontent.com" } }),
    deploy(["configure", "--remove-sign-in", "gitlab"]),
  ]);
  assert.equal(contradiction.code, 2);
  assert.match(contradiction.err, /You asked to turn off Google sign-in, and GOOGLE_OAUTH_CLIENT_ID is also set/);
  assert.equal(unknown.code, 2);
  assert.match(unknown.err, /--remove-sign-in takes google or github, not 'gitlab'/);
  for (const r of [contradiction, unknown]) assert.equal(r.calls.length, 0, "stopped before any gcloud call");
});

test("the confirmation shows the allow-list and the providers that stay on, before anything changes", async () => {
  const service = { spec: { template: { spec: { containers: [{ env: [
    { name: "PHD_MODE", value: "hosted" },
    { name: "PHD_ALLOWED_EMAILS", value: "@acme.com" },
    { name: "GOOGLE_OAUTH_CLIENT_ID", value: "1234-abc.apps.googleusercontent.com" },
    { name: "GOOGLE_OAUTH_CLIENT_SECRET", valueFrom: { secretKeyRef: { key: "latest", name: "phd-engineer-google-oauth-secret" } } },
  ] }] } } } };
  // Not a terminal and no --yes: the plan is printed, then the script stops without changing anything.
  const [kept, removed, fresh] = await Promise.all([
    deploy([], { state: { service } }),
    deploy(["--allowed-emails", "", "--remove-sign-in", "google"], { state: { service } }),
    deploy(["--allowed-emails", "a@x.com,@acme.com"], { env: { GITHUB_OAUTH_CLIENT_ID: "Iv1.abc" } }),
  ]);
  for (const r of [kept, removed, fresh]) {
    assert.equal(r.code, 1);
    assert.match(r.err, /Not a terminal\. Pass --yes to confirm\./);
    assert.equal(called(r, "services enable").length, 0);
  }
  assert.match(kept.out, /Allow-list {3}@acme\.com — kept from the running service \(--allowed-emails "" removes it\)/);
  assert.match(kept.out, /Google {7}stays on, as set on the running service \(--remove-sign-in google turns it off\)/);
  assert.match(kept.out, /GitHub {7}off\n/);
  assert.match(removed.out, /Allow-list {3}removed \(was @acme\.com\) — only people you invite can join/);
  assert.match(removed.out, /Google {7}turned off by this run/);
  assert.match(fresh.out, /Allow-list {3}a@x\.com,@acme\.com — may join by signing in with Google or GitHub, without an invitation/);
  assert.match(fresh.out, /GitHub {7}off — there is no secret phd-engineer-github-oauth-secret in Secret Manager yet/);
  assert.match(fresh.out, /Google {7}off\n/);
});

test("the Rules API address cannot be moved off this machine (the request carries the operator's token)", async () => {
  const r = await deploy(["provision"], { state: EXISTING, env: { PHD_TEST_RULES_API: "http://127.0.0.1:1@evil.example" } });
  assert.match(r.curl, /https:\/\/firebaserules\.googleapis\.com\/v1\/projects\/acme-\d+\/releases\/cloud\.firestore/);
  assert.doesNotMatch(r.curl, /evil\.example/);
  // The stand-in curl has no network beyond this machine, so the real address does not answer: stop.
  assert.equal(r.code, 1);
  assert.match(r.err, /the Firebase Rules API did not answer/);
  nothingWritten(r);
});
