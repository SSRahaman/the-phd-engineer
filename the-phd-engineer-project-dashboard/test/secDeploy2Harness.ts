import { after, before } from "node:test";
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";

/*
  deploy/deploy.sh against a stand-in `gcloud`, a stand-in Firebase Rules API and a stand-in
  Identity Toolkit admin API (--identity firebase). Shared by test/secDeploy*.test.ts (not a test
  file itself).

  >>> WHY: the deploy runs against someone's real Google Cloud project, often an existing Firebase
  project. What it refuses to touch (a database whose published rules let web and mobile apps in,
  a bucket that is someone else's or not private), how narrowly it grants access, and which
  sign-in settings it leaves on can only be seen by running it. Here every gcloud call is answered
  by a stub and written to a log; the Rules API is a local server; the real gcloud is never on PATH.
*/

export const root = path.resolve(import.meta.dirname, "..");
const SCRIPT = path.join(root, "deploy/deploy.sh");
const work = mkdtempSync(path.join(tmpdir(), "phd-secdeploy-"));
const bin = path.join(work, "bin");
export const NUMBER = "123456789012";
export const TOKEN = "ya29.stub-token-THAT-must-never-leak_0123456789";

// ── the stand-in gcloud: answers from a per-run state file, logs every call ──────────────────
// Its errors are worded the way gcloud words a Google API error: "(gcloud.<command>) <STATUS>: <message>".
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
if (has("config get-value")) out(rest[2] === "run/region" ? (state.gcloudRegion ?? "") + "\\n" : "");
if (has("projects describe")) out(state.projectNumber + "\\n");
if (has("auth print-access-token")) out(state.token + "\\n");
if (has("firestore databases describe")) {
  // firestoreApiLag: how many describes after the API is turned on still answer that it is off.
  const lagging = !state.firestoreApiOff && state.firestoreApiLag > 0;
  if (lagging) { state.firestoreApiLag--; save(); }
  if (state.firestoreApiOff || lagging) fail("(gcloud.firestore.databases.describe) PERMISSION_DENIED: Cloud Firestore API has not been used in project " + state.projectNumber + " before or it is disabled. Enable it by visiting https://console.developers.google.com/apis/api/firestore.googleapis.com/overview?project=" + state.projectNumber + " then retry.\\n- '@type': type.googleapis.com/google.rpc.ErrorInfo\\n  domain: googleapis.com\\n  metadata:\\n    consumer: projects/" + state.projectNumber + "\\n    service: firestore.googleapis.com\\n  reason: SERVICE_DISABLED");
  if (state.describeError) fail("(gcloud.firestore.databases.describe) " + state.describeError);
  const t = state.databases[flag("database")];
  t ? out(t + "\\n") : fail("(gcloud.firestore.databases.describe) NOT_FOUND: The database " + flag("database") + " does not exist for project " + state.projectNumber);
}
if (has("firestore databases create")) {
  state.databases[flag("database")] = "FIRESTORE_NATIVE";
  // How many Rules API requests had been made when the database was created.
  state.rulesLookupsBeforeCreate = fs.readFileSync(process.env.STUB_CURL_LOG, "utf8").split("\\n").filter(Boolean).length;
  save(); out("");
}
if (has("services enable")) {
  if (rest.includes("firebaserules.googleapis.com")) {
    if (state.rulesApiEnableFails) fail("(gcloud.services.enable) FAILED_PRECONDITION: Constraint constraints/gcp.restrictServiceUsage violated for projects/" + state.projectNumber + " attempting to enable service firebaserules.googleapis.com.");
    state.rulesApiOff = false;
  }
  if (rest.includes("firestore.googleapis.com")) state.firestoreApiOff = false;
  if (rest.includes("iamcredentials.googleapis.com") && state.credsApiEnableFails) fail("(gcloud.services.enable) FAILED_PRECONDITION: Constraint constraints/gcp.restrictServiceUsage violated for projects/" + state.projectNumber + " attempting to enable service iamcredentials.googleapis.com.");
  save(); out("");
}
if (has("storage buckets describe")) { if (!state.bucket) fail("gs://x not found: 404"); out(rest.includes("--raw") ? JSON.stringify(state.bucket) : "name: x\\n"); }
if (has("storage buckets create")) { state.bucket = { name: rest[3], projectNumber: state.projectNumber, iamConfiguration: { uniformBucketLevelAccess: { enabled: true }, publicAccessPrevention: "enforced" } }; save(); out(""); }
if (has("projects remove-iam-policy-binding")) { if (state.projectWideGrant) { state.projectWideGrant = false; save(); out(""); } fail("Policy binding with the specified principal, role, and condition not found!"); }
if (has("secrets describe")) { state.secrets.includes(rest[2]) ? out("name: " + rest[2] + "\\n") : fail("NOT_FOUND: secret"); }
if (has("secrets versions access")) out("stub-secret-value");
if (has("secrets create")) { state.secretData = { ...state.secretData, [rest[2]]: fs.readFileSync(0, "utf8") }; state.secrets.push(rest[2]); save(); out(""); }
// The regions of one service, or everything the project runs: the service of this run and the others.
if (has("run services list")) {
  if (state.listError) fail("(gcloud.run.services.list) " + state.listError);
  if (state.silentRegions) process.stderr.write("WARNING: The following Cloud Run regions did not respond: " + state.silentRegions.join(", ") + ". List results may be incomplete.\\n");
  const own = state.service ? [{ metadata: { name: "phd-engineer", labels: { "cloud.googleapis.com/location": "us-central1" } }, ...state.service }] : [];
  out(flag("format") === "json" ? JSON.stringify([...own, ...(state.others ?? [])]) : (state.regions ?? []).map((r) => r + "\\n").join(""));
}
if (has("run services describe")) {
  if (state.serviceError) fail("(gcloud.run.services.describe) " + state.serviceError);
  if (!state.service) fail("(gcloud.run.services.describe) Cannot find service [" + rest[3] + "]");
  out(flag("format") === "value(status.url)" ? (state.reportedUrl ?? "") + "\\n" : JSON.stringify(state.service));
}
// One version of the service. Without a word about it in the state it is not there, as a version that was deleted.
if (has("run revisions describe")) {
  if (state.revisionError) fail("(gcloud.run.revisions.describe) " + state.revisionError);
  const version = state.revisions?.[rest[3]];
  version ? out(JSON.stringify(version)) : fail("(gcloud.run.revisions.describe) Cannot find revision [" + rest[3] + "]");
}
if (has("iam service-accounts add-iam-policy-binding")) {
  if (state.selfGrantFails) fail("(gcloud.iam.service-accounts.add-iam-policy-binding) PERMISSION_DENIED: Permission 'iam.serviceAccounts.setIamPolicy' denied on resource (or it may not exist).");
  out("");
}
// Like gcloud, a settings file of the wrong shape is refused: a lifecycle file is {"rule": [...]},
// a CORS file is a list of entries made of four known fields. What is accepted becomes the
// bucket's setting — all of it, replacing what was there (bucketForgets: accepted, then not kept).
if (has("storage buckets update")) {
  if (state.bucketUpdateFails) fail("(gcloud.storage.buckets.update) HTTPError 403: the caller does not have storage.buckets.update access to the Google Cloud Storage bucket.");
  if (!state.bucket) fail("gs://x not found: 404");
  const read = (n) => { const f = flag(n); return f === undefined ? undefined : JSON.parse(fs.readFileSync(f, "utf8")); };
  const life = read("lifecycle-file"), cors = read("cors-file");
  if (life === undefined && cors === undefined) fail("the stub gcloud does not know: " + cmd);
  if (life !== undefined) {
    if (!life || Array.isArray(life) || !Array.isArray(life.rule) || Object.keys(life).length !== 1) fail("(gcloud.storage.buckets.update) Found invalid JSON/YAML for the lifecycle rule");
    if (!state.bucketForgets) state.bucket.lifecycle = { rule: life.rule };
  }
  if (cors !== undefined) {
    const known = ["origin", "method", "responseHeader", "maxAgeSeconds"];
    if (!Array.isArray(cors) || cors.some((e) => !e || typeof e !== "object" || Object.keys(e).some((k) => !known.includes(k)))) fail("(gcloud.storage.buckets.update) Found invalid JSON/YAML for the CORS configuration");
    if (!state.bucketForgets) state.bucket.cors = cors;
  }
  save(); out("");
}
// Cloud Scheduler: not in every region, and it can refuse (schedulerOff). A job is there or it is not, and it can be paused.
if (has("scheduler locations list")) out((state.schedulerRegions ?? ["asia-east1", "us-central1", "us-east1"]).join("\\n") + "\\n");
if (has("scheduler jobs")) {
  const [, , verb, a, b] = rest, name = a === "http" ? b : a, jobs = state.jobs ?? [];
  if (state.schedulerOff && verb !== "describe") fail("(gcloud.scheduler.jobs." + verb + ") FAILED_PRECONDITION: Constraint constraints/gcp.resourceLocations violated.");
  if (verb === "create" && jobs.includes(name)) fail("(gcloud.scheduler.jobs.create.http) ALREADY_EXISTS: Job already exists.");
  if (verb === "create") { state.jobs = [...jobs, name]; save(); out(""); }
  if (verb === "describe" && state.jobDescribeFails > 0) { state.jobDescribeFails--; save(); fail("(gcloud.scheduler.jobs.describe) UNAVAILABLE: The service is currently unavailable."); }
  if (!jobs.includes(name)) fail("(gcloud.scheduler.jobs." + verb + ") NOT_FOUND: Job not found.");
  if (verb === "describe") out((state.jobState ?? "ENABLED") + "\\n");
  if (verb === "update") out("");
}
// The address of the service on its own, and not among the settings of a release.
if (state.addressRefused && has("run services update") && rest.some((a) => a.startsWith("PHD_PUBLIC_URL="))) fail("(gcloud.run.services.update) PERMISSION_DENIED: Permission 'run.services.update' denied on resource (or resource may not exist).");
const fine = ["firestore indexes", "firestore fields", "storage buckets add-iam-policy-binding", "iam service-accounts describe",
  "iam service-accounts create", "projects add-iam-policy-binding", "secrets add-iam-policy-binding", "run deploy", "run services update"];
if (fine.some(has)) out("");
fail("the stub gcloud does not know: " + cmd);
`;

// ── a person at a terminal ───────────────────────────────────────────────────────────────────
// Runs a command on a pseudo-terminal and types one answer each time it prints "(input hidden): ".
// >>> WHY: deploy.sh asks for a bucket's access key on the terminal and never takes it as a flag.
// That one path only runs when there IS a terminal, so a test that pipes its input never reaches it.
// Python is already something deploy.sh needs; its pty module gives the child a real terminal
// (/dev/tty included), which a pipe from Node cannot.
// Usage: python3 typed_run.py "<answers joined by \x1f>" command args…   (prints the terminal's
// output; exits with the command's code, or 124 when it did not finish).
const TYPED_RUN = path.join(work, "typed_run.py");
const TYPED_RUN_PY = String.raw`import os, pty, select, sys, time
answers = sys.argv[1].split("\x1f") if sys.argv[1] else []
pid, fd = pty.fork()
if pid == 0:
    os.execvp(sys.argv[2], sys.argv[2:])
out = b""; buf = b""; i = 0; status = None
deadline = time.time() + 55
while time.time() < deadline:
    r, _, _ = select.select([fd], [], [], 0.2)
    if fd in r:
        try:
            data = os.read(fd, 65536)
        except OSError:
            data = b""
        if not data:
            break
        out += data; buf += data
        while i < len(answers) and b"(input hidden): " in buf:
            buf = buf.split(b"(input hidden): ", 1)[1]
            time.sleep(0.15)
            os.write(fd, answers[i].encode() + b"\n"); i += 1
    else:
        done, st = os.waitpid(pid, os.WNOHANG)
        if done:
            status = st
            break
if status is None:
    end = time.time() + 5
    while time.time() < end:
        done, st = os.waitpid(pid, os.WNOHANG)
        if done:
            status = st
            break
        time.sleep(0.05)
    if status is None:
        os.kill(pid, 9); os.waitpid(pid, 0)
sys.stdout.buffer.write(out)
sys.exit(os.WEXITSTATUS(status) if status is not None and os.WIFEXITED(status) else 124)
`;

// ── the stand-in Firebase Rules API, keyed by project so runs can go in parallel ─────────────
export type Answer = { status: number; body: unknown };
export type Rules = { releases?: Record<string, Answer>; rulesets?: Record<string, Answer> };
type Seen = { url: string; auth?: string; userProject?: string };
const rulesFor = new Map<string, Rules>();
const seenFor = new Map<string, Seen[]>();
let server: Server;
let api = "";

// The run's state says the Rules API is off (rulesApiOff), or was turned on a moment ago and still
// answers that it is off for rulesApiLag more requests: answer the way Google does, naming this
// project's number and the Rules API.
function rulesApiOff(project: string): Answer | undefined {
  const file = path.join(work, project, "state.json");
  if (!/^acme-\d+$/.test(project) || !existsSync(file)) return undefined;
  const st = JSON.parse(readFileSync(file, "utf8")) as State;
  if (!st.rulesApiOff && !((st.rulesApiLag ?? 0) > 0)) return undefined;
  if (!st.rulesApiOff) { st.rulesApiLag = (st.rulesApiLag ?? 0) - 1; writeFileSync(file, JSON.stringify(st)); }
  return { status: 403, body: { error: { code: 403, status: "PERMISSION_DENIED",
    message: `Firebase Rules API has not been used in project ${st.projectNumber} before or it is disabled.`,
    details: [{ "@type": "type.googleapis.com/google.rpc.ErrorInfo", reason: "SERVICE_DISABLED", domain: "googleapis.com",
      metadata: { consumer: `projects/${st.projectNumber}`, service: "firebaserules.googleapis.com" } }] } } };
}

// ── the stand-in Identity Toolkit admin API (--identity firebase), keyed by Firebase project ──
// Each run says what `GET admin/v2/projects/<P>/config` and `…/defaultSupportedIdpConfigs/google.com`
// answer. A project nobody set up answers the way an unset-up one does: CONFIGURATION_NOT_FOUND.
export type Identity = { project?: string; config?: Answer; google?: Answer };
const identityFor = new Map<string, Identity>();
const identitySeenFor = new Map<string, Seen[]>();
let identityServer: Server;
let identityApi = "";
let python = "python3";
const NOT_SET_UP: Answer = { status: 404, body: { error: { code: 404, message: "CONFIGURATION_NOT_FOUND", status: "NOT_FOUND" } } };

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
  // python3 too is the real one behind a wrapper that writes down its arguments: what deploy.sh hands
  // python (a Firebase answer holding an OAuth client's secret, for one) must go in a file, not argv.
  // The harness's own terminal runner calls the real python3 by its path, so what it types is not logged.
  python = execFileSync("bash", ["-c", "command -v python3"], { encoding: "utf8" }).trim();
  writeFileSync(path.join(bin, "python3"), [
    "#!/usr/bin/env bash",
    `[ -z "\${STUB_PY_LOG:-}" ] || printf '%s\\n' "$*" >> "$STUB_PY_LOG"`,
    `exec ${python} "$@"`, "",
  ].join("\n"));
  chmodSync(path.join(bin, "python3"), 0o755);
  writeFileSync(TYPED_RUN, TYPED_RUN_PY);
  identityServer = createServer((req, res) => {
    const m = /^\/admin\/v2\/projects\/([^/]+)\/(config|defaultSupportedIdpConfigs\/google\.com)$/.exec(req.url ?? "");
    const project = m?.[1] ?? /^\/admin\/v2\/projects\/([^/?]+)/.exec(req.url ?? "")?.[1] ?? "";
    const seen = identitySeenFor.get(project) ?? [];
    seen.push({ url: req.url ?? "", auth: req.headers.authorization, userProject: req.headers["x-goog-user-project"] as string | undefined });
    identitySeenFor.set(project, seen);
    const answers = identityFor.get(project) ?? {};
    const a = !m || req.method !== "GET" ? { status: 405, body: { error: { code: 405, message: "the stand-in answers GET config and GET google.com only" } } }
      : m[2] === "config" ? answers.config ?? NOT_SET_UP
      : answers.google ?? { status: 404, body: { error: { code: 404, message: "CONFIGURATION_NOT_FOUND", status: "NOT_FOUND" } } };
    res.writeHead(a.status, { "content-type": "application/json" });
    res.end(JSON.stringify(a.body));
  });
  await new Promise<void>((ok) => identityServer.listen(0, "127.0.0.1", ok));
  const iaddr = identityServer.address();
  identityApi = `http://127.0.0.1:${typeof iaddr === "object" && iaddr ? iaddr.port : 0}`;
  server = createServer((req, res) => {
    const m = /^\/v1\/projects\/([^/]+)\/(releases|rulesets)\/(.+)$/.exec(req.url ?? "");
    const project = m?.[1] ?? "";
    const seen = seenFor.get(project) ?? [];
    seen.push({ url: req.url ?? "", auth: req.headers.authorization, userProject: req.headers["x-goog-user-project"] as string | undefined });
    seenFor.set(project, seen);
    const rules = rulesFor.get(project) ?? {};
    const answer = !m ? undefined : m[2] === "releases" ? rules.releases?.[m[3]] : rules.rulesets?.[`projects/${project}/rulesets/${m[3]}`];
    const a = rulesApiOff(project) ?? answer ?? { status: 404, body: { error: { code: 404, status: "NOT_FOUND", message: "not found" } } };
    res.writeHead(a.status, { "content-type": "application/json" });
    res.end(JSON.stringify(a.body));
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const addr = server.address();
  api = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
});

after(() => { server?.close(); identityServer?.close(); rmSync(work, { recursive: true, force: true }); });

export type State = {
  projectNumber: string; token: string; databases: Record<string, string>; bucket: unknown;
  projectWideGrant: boolean; secrets: string[]; service: unknown;
  // gcloud cannot describe any database: the text after "(gcloud.firestore.databases.describe) ".
  describeError?: string;
  // The Firestore API is off until `services enable` turns it on, and then still answers "off" to
  // the next firestoreApiLag describes (Google spreading the change).
  firestoreApiOff?: boolean;
  firestoreApiLag?: number;
  // The same for the Firebase Rules API (answered by the stand-in Rules API), and an organization
  // policy that refuses to turn it on.
  rulesApiOff?: boolean;
  rulesApiLag?: number;
  rulesApiEnableFails?: boolean;
  // Written by the stub when the run creates a database.
  rulesLookupsBeforeCreate?: number;
  // Big skill files: the project may not turn on the IAM Credentials API; the service account may
  // not be given the right to sign as itself; the bucket's settings may not be changed; the bucket
  // accepts a setting and does not keep it.
  credsApiEnableFails?: boolean;
  selfGrantFails?: boolean;
  bucketUpdateFails?: boolean;
  bucketForgets?: boolean;
  // The jobs of Cloud Scheduler and the state of each, the regions that have it, and a project that may make no job.
  jobs?: string[];
  jobState?: "ENABLED" | "PAUSED";
  schedulerRegions?: readonly string[];
  schedulerOff?: boolean;
  // How many times the question about a job gets no answer.
  jobDescribeFails?: number;
  // The regions in which the project has a service of this name, and the region that gcloud on this computer is set to.
  regions?: readonly string[];
  gcloudRegion?: string;
  // What else the project runs, as `gcloud run services list` shows it, and that it cannot be listed: the text after "(gcloud.run.services.list) ".
  others?: readonly unknown[];
  listError?: string;
  // Regions that did not answer the list. gcloud only warns then, and ends well.
  silentRegions?: readonly string[];
  // gcloud cannot describe the service: the text after "(gcloud.run.services.describe) ".
  serviceError?: string;
  // The versions of the service by their names, as gcloud describes each, and that none can be described: the text after "(gcloud.run.revisions.describe) ".
  revisions?: Record<string, unknown>;
  revisionError?: string;
  // The address that Cloud Run says the service has.
  reportedUrl?: string;
  // gcloud refuses to write another address on the service.
  addressRefused?: boolean;
  // Written by the stub: what each secret this run created was created with (gcloud's standard input).
  secretData?: Record<string, string>;
};
// identitySeen: the requests the stand-in Identity Toolkit got · py: the arguments of every python3
// deploy.sh ran · dir: the run's own folder (its HOME and TMPDIR), to look for anything left behind.
export type Run = { project: string; code: number; out: string; err: string; calls: string[][]; curl: string; seen: Seen[]; identitySeen: Seen[]; py: string; dir: string; state: State };

let runs = 0;
/**
 * One run of deploy.sh. With `typed`, it runs at a terminal and each entry answers one hidden
 * question; everything the terminal showed is then in `out` (a terminal has no separate `err`).
 */
export async function deploy(args: string[], opts: { state?: Partial<State>; rules?: (project: string) => Rules; identity?: (project: string) => Identity; env?: Record<string, string>; typed?: string[] } = {}): Promise<Run> {
  const project = `acme-${++runs}`;
  const dir = path.join(work, project);
  mkdirSync(dir);
  // The Firebase project is the run's own unless the answers name another (--firebase-project).
  const identity = opts.identity?.(project);
  const firebaseProject = identity?.project ?? project;
  if (identity) identityFor.set(firebaseProject, identity);
  const state: State = {
    projectNumber: NUMBER, token: TOKEN, databases: {}, bucket: null, projectWideGrant: false, service: null,
    secrets: ["phd-engineer-secret", "phd-engineer-setup-code", "phd-engineer-cron-secret"], ...opts.state,
  };
  writeFileSync(path.join(dir, "state.json"), JSON.stringify(state));
  writeFileSync(path.join(dir, "gcloud.log"), "");
  writeFileSync(path.join(dir, "curl.log"), "");
  writeFileSync(path.join(dir, "python.log"), "");
  if (opts.rules) rulesFor.set(project, opts.rules(project));
  const env: NodeJS.ProcessEnv = {
    NODE_ENV: "test", PATH, HOME: dir, TMPDIR: dir, LANG: "C.UTF-8", NO_PROXY: "127.0.0.1", no_proxy: "127.0.0.1",
    STUB_STATE: path.join(dir, "state.json"), STUB_LOG: path.join(dir, "gcloud.log"), STUB_CURL_LOG: path.join(dir, "curl.log"),
    STUB_PY_LOG: path.join(dir, "python.log"),
    // No real waiting for a just-enabled API: the stand-ins decide how many answers say "off".
    PHD_TEST_RULES_API: api, PHD_TEST_IDENTITY_API: identityApi, PHD_TEST_WAIT_SECONDS: "0",
    // `release` packs the agent with the real npm, which would ask its registry for a newer npm.
    npm_config_offline: "true", npm_config_update_notifier: "false", ...opts.env,
  };
  const { code, out, err } = await new Promise<{ code: number; out: string; err: string }>((done) => {
    const run = [SCRIPT, "--project", project, "--region", "us-central1", ...args];      // what the test names wins
    // The real python3 by its path: the answers it types are on ITS command line, which is the test's, not the deploy's.
    const [cmd, argv] = opts.typed ? [python, [TYPED_RUN, opts.typed.join("\x1f"), "bash", ...run]] : ["bash", run];
    execFile(cmd, argv, { env, timeout: 60_000 }, (e, stdout, stderr) => {
      done({ code: e ? (typeof e.code === "number" ? e.code : -1) : 0, out: String(stdout), err: String(stderr) });
    });
  });
  const calls = readFileSync(path.join(dir, "gcloud.log"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as string[]);
  const final = JSON.parse(readFileSync(path.join(dir, "state.json"), "utf8")) as State;
  return {
    project, code, out, err, calls, curl: readFileSync(path.join(dir, "curl.log"), "utf8"), seen: seenFor.get(project) ?? [],
    identitySeen: identitySeenFor.get(firebaseProject) ?? [], py: readFileSync(path.join(dir, "python.log"), "utf8"), dir, state: final,
  };
}

// The gcloud calls whose command words (flags left out) contain `words`, plus every flag in `flags`.
export const called = (r: Run, words: string, ...flags: string[]) =>
  r.calls.filter((c) => ` ${c.filter((a) => !a.startsWith("-")).join(" ")} `.includes(` ${words} `) && flags.every((f) => c.includes(f)));
// Rules published for a database: the release names a ruleset, the ruleset holds the source.
export const published = (source: string, release = "cloud.firestore") => (project: string): Rules => ({
  releases: { [release]: { status: 200, body: { name: `projects/${project}/releases/${release}`, rulesetName: `projects/${project}/rulesets/rs-1` } } },
  rulesets: { [`projects/${project}/rulesets/rs-1`]: { status: 200, body: { name: `projects/${project}/rulesets/rs-1`, source: { files: [{ name: "firestore.rules", content: source }] } } } },
});
export const releaseAnswer = (status: number, body: unknown, release = "cloud.firestore") => (): Rules => ({ releases: { [release]: { status, body } } });
export const wrap = (body: string) => `rules_version = '2';\nservice cloud.firestore {\n  match /databases/{database}/documents {\n    match /{document=**} {\n      ${body}\n    }\n  }\n}\n`;
// A bucket the deploy may use: in this project, uniform access, public access prevented.
export const OWN_BUCKET = { name: "b", projectNumber: NUMBER, iamConfiguration: { uniformBucketLevelAccess: { enabled: true }, publicAccessPrevention: "enforced" } };
// What an earlier deploy left: the (default) database and the bucket.
// >>> Changed in round three: the bucket is here because configure, release and finish check it too.
export const EXISTING = { databases: { "(default)": "FIRESTORE_NATIVE" }, bucket: OWN_BUCKET };
export const nothingWritten = (r: Run) => {
  for (const w of ["firestore databases create", "firestore indexes", "firestore fields", "storage buckets create", "storage buckets update", "storage buckets add-iam-policy-binding",
    "projects add-iam-policy-binding", "secrets create", "run deploy", "run services update"]) {
    assert.equal(called(r, w).length, 0, `"${w}" ran before the deploy stopped`);
  }
};
export const noLeak = (r: Run) => {
  assert.ok(!r.curl.includes(TOKEN), "the access token was on curl's command line");
  assert.ok(!r.py.includes(TOKEN), "the access token was on python's command line");
  assert.ok(!r.calls.some((c) => c.join(" ").includes(TOKEN)), "the access token was passed to gcloud");
  assert.ok(!r.out.includes(TOKEN) && !r.err.includes(TOKEN), "the access token was printed");
};
// The settings a `run services update` (or `run deploy`) call gave the service.
export const settingsOf = (r: Run, words = "run services update") => {
  const u = called(r, words)[0];
  assert.ok(u, `no "${words}":\n${r.err}`);
  const value = (f: string) => { const i = u.indexOf(f); return i < 0 ? undefined : u[i + 1]; };
  return { env: value("--update-env-vars") ?? "", secrets: value("--update-secrets") ?? "", removeEnv: value("--remove-env-vars"), removeSecrets: value("--remove-secrets"), value };
};
