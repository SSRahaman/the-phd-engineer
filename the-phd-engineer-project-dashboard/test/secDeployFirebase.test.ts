import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { createServer, type Server } from "node:http";
import path from "node:path";
import { EXISTING, NUMBER, TOKEN, called, deploy, noLeak, nothingWritten, root, settingsOf, type Answer, type Identity, type Run } from "./secDeploy2Harness";

/*
  deploy/deploy.sh --identity firebase: the Cloud Run service signs people in through Firebase
  Authentication (email and password, and Google), and the deploy only READS the Firebase project's
  sign-in settings (docs/build/README.md, "Firebase Authentication: what was decided").

  >>> WHY: four things would only show on a real project, and each one hurts:
    1. a service pointed at a Firebase project where nobody can sign in locks everyone out, the
       owner too, so the deploy must stop before it creates anything;
    2. the Web API key is typed once and must reach Secret Manager on gcloud's standard input, never
       a command line or the screen;
    3. the answer about Google sign-in holds the OAuth client's SECRET, which must go nowhere;
    4. an update without --identity must keep Firebase (settings are merged), and --identity app
       must take every Firebase setting off.
  Identity Toolkit is the stand-in in test/secDeploy2Harness.ts; no Google API is called.
*/

const HOST = `phd-engineer-${NUMBER}.us-central1.run.app`;
const KEY = "phd-engineer-firebase-api-key";
const BASE = ["phd-engineer-secret", "phd-engineer-setup-code", "phd-engineer-cron-secret"];
const READY = { ...EXISTING, secrets: [...BASE, KEY] };
const FB = ["--identity", "firebase"];
const WEB_KEY = "AIzaSyD-made-up-web-key-THAT-must-never-leak_42";
const CLIENT_ID = "123456789012-made-up-client.apps.googleusercontent.com";
const CLIENT_SECRET = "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ust-never-leak";
const OWN_GOOGLE = "1234-abc.apps.googleusercontent.com";

type Cfg = { email?: boolean; domains?: string[]; privacy?: boolean };
/** `GET admin/v2/projects/P/config` of a project that is set up, in the shape of the REST reference. */
const config = (p: string, c: Cfg = {}): Answer => ({ status: 200, body: {
  name: `projects/${p}/config`,
  signIn: { email: { enabled: c.email ?? true, passwordRequired: true }, allowDuplicateEmails: false },
  authorizedDomains: c.domains ?? ["localhost", `${p}.firebaseapp.com`, `${p}.web.app`, HOST],
  emailPrivacyConfig: { enableImprovedEmailPrivacy: c.privacy ?? true },
} });
/** `GET …/defaultSupportedIdpConfigs/google.com`: the answer holds the client's secret, as the real one does. */
const google = (p: string, enabled: boolean): Answer => ({ status: 200, body: {
  name: `projects/${p}/defaultSupportedIdpConfigs/google.com`, enabled, clientId: CLIENT_ID, clientSecret: CLIENT_SECRET,
} });
/** A Firebase project (the run's own, or `project`): Google on, off, or never set up (404). */
const firebase = (c: Cfg = {}, g: "on" | "off" | "none" = "on", project?: string) => (p: string): Identity => {
  const fp = project ?? p;
  return { project: fp, config: config(fp, c), google: g === "none" ? undefined : google(fp, g === "on") };
};
const service = (env: Record<string, string>, fromSecrets: string[] = []) => ({
  spec: { template: { spec: { containers: [{ env: [
    ...Object.entries(env).map(([name, value]) => ({ name, value })),
    ...fromSecrets.map((name) => ({ name, valueFrom: { secretKeyRef: { name: `s-${name}`, key: "latest" } } })),
  ] }] } } },
});
/** A service an earlier `--identity firebase` deploy left, signing in through Firebase project `fp`. */
const onFirebase = (fp: string, googleOn = true) => service({
  PHD_MODE: "hosted", PHD_GCS_BUCKET: "b", PHD_IDENTITY: "firebase", PHD_FIREBASE_PROJECT: fp, ...(googleOn ? { PHD_FIREBASE_GOOGLE: "1" } : {}),
}, ["PHD_FIREBASE_API_KEY"]);

const text = (r: Run) => (r.out + r.err).replace(/\x1b\[[0-9;]*m/g, "").replace(/\r/g, "");
const list = (s: string | undefined) => (s ?? "").split(",").filter(Boolean);
const askedIdentity = (r: Run) => r.curl.split("\n").filter((l) => l.includes("/admin/v2/projects/"));
/** Every file under the run's folder (its HOME and TMPDIR), to look for what a run left behind. */
const files = (dir: string): string[] => readdirSync(dir).flatMap((f) => {
  const p = path.join(dir, f);
  return statSync(p).isDirectory() ? files(p) : [p];
});
const HARNESS_FILES = ["state.json", "gcloud.log", "curl.log", "python.log"];
/** The OAuth client's secret is nowhere: not printed, not on any command line, not in any file. */
const noClientSecret = (r: Run) => {
  assert.ok(!text(r).includes(CLIENT_SECRET), "the OAuth client's secret was printed");
  assert.ok(!r.calls.some((c) => c.join(" ").includes(CLIENT_SECRET)), "the OAuth client's secret was passed to gcloud");
  assert.ok(!r.curl.includes(CLIENT_SECRET), "the OAuth client's secret was on curl's command line");
  assert.ok(!r.py.includes(CLIENT_SECRET), "the OAuth client's secret was on python's command line");
  for (const f of files(r.dir)) assert.ok(!readFileSync(f, "utf8").includes(CLIENT_SECRET), `the OAuth client's secret is in ${path.relative(r.dir, f)}`);
  assert.deepEqual(readdirSync(r.dir).filter((f) => !HARNESS_FILES.includes(f)), [], "the run left something in its temporary folder");
};

// ── a first deploy with --identity firebase ──────────────────────────────────────────────────

// >>> WHY in two runs: the whole deploy ends on the running service's self-check, which the stand-ins
// cannot answer. `provision` then `release` are the same steps, as the Cloud Run button runs them.
test("a first deploy with --identity firebase: the key is typed once, reaches Secret Manager on stdin, the service may read it, and the settings name Firebase", async () => {
  const r = await deploy(["provision", ...FB], { typed: [WEB_KEY], identity: firebase() });
  assert.equal(r.code, 0, text(r));
  // The key: asked for hidden, stored from gcloud's standard input, shown and passed nowhere.
  assert.match(text(r), /Web API key of Firebase project acme-\d+ \(input hidden\): /);
  assert.equal(r.state.secretData?.[KEY], WEB_KEY);
  assert.ok(!r.calls.some((c) => c.join(" ").includes(WEB_KEY)), "the key was passed to gcloud as an argument");
  assert.ok(!r.curl.includes(WEB_KEY) && !r.py.includes(WEB_KEY), "the key was on a command line");
  assert.ok(!text(r).includes(WEB_KEY), "the key was shown on the terminal");
  // The service may read that one secret.
  const grant = called(r, "secrets add-iam-policy-binding").filter((c) => c.includes(KEY));
  assert.equal(grant.length, 1);
  assert.ok(grant[0].includes(`--member=serviceAccount:phd-engineer@${r.project}.iam.gserviceaccount.com`) && grant[0].includes("--role=roles/secretmanager.secretAccessor"));
  assert.match(text(r), /the service may read Firebase's Web API key \(phd-engineer-firebase-api-key\)/);
  // The settings, given by the second half to the service it deploys.
  const rel = await deploy(["release", ...FB], { state: READY, identity: firebase() });
  assert.equal(rel.code, 0, rel.err);
  const s = settingsOf(rel, "run deploy");
  assert.match(s.env, /(^|@@)PHD_IDENTITY=firebase(@@|$)/);
  assert.match(s.env, new RegExp(`(^|@@)PHD_FIREBASE_PROJECT=${rel.project}(@@|$)`));
  assert.match(s.env, /(^|@@)PHD_FIREBASE_GOOGLE=1(@@|$)/);
  assert.match(s.secrets, /(^|,)PHD_FIREBASE_API_KEY=phd-engineer-firebase-api-key:latest(,|$)/);
  assert.doesNotMatch(s.env, /PHD_FIREBASE_API_KEY|AIza/, "the key is never a plain setting");
  assert.ok(!list(s.removeEnv).includes("PHD_FIREBASE_GOOGLE"));
  // What was read, and how: both addresses, the operator's token in a header, the Firebase project billed.
  assert.deepEqual(r.identitySeen.map((x) => x.url), [`/admin/v2/projects/${r.project}/config`, `/admin/v2/projects/${r.project}/defaultSupportedIdpConfigs/google.com`]);
  for (const x of r.identitySeen) { assert.equal(x.auth, `Bearer ${TOKEN}`); assert.equal(x.userProject, r.project); }
  // The two things a person does once for Google, from what was read.
  assert.ok(text(r).includes(`https://${HOST}/api/auth/google/callback is in the Authorized redirect URIs of the OAuth client ${CLIENT_ID}: Google Cloud console → APIs & Services → Credentials`), text(r));
  assert.match(text(r), new RegExp(`2\\. ${HOST.replace(/\./g, "\\.")} is an authorized domain \\(it is\\)`));
  assert.match(text(r), /email and password sign-in is on/);
  assert.match(text(r), /email enumeration protection is on/);
  for (const x of [r, rel]) { noLeak(x); noClientSecret(x); }
  assert.equal(rel.identitySeen.length, 2, "release reads the settings again: PHD_FIREBASE_GOOGLE is only what this run read");
});

test("the order: the Firebase settings are read after step 1 and before the key is asked for; nothing is created before both", async () => {
  const r = await deploy(["provision", ...FB], { typed: [WEB_KEY], identity: firebase() });
  assert.equal(r.code, 0, text(r));
  const t = text(r);
  const at = (s: string) => { const i = t.indexOf(s); assert.ok(i >= 0, s); return i; };
  assert.ok(at("1/7  Google Cloud APIs") < at("Firebase Authentication of "), "after step 1");
  assert.ok(at("Firebase Authentication of ") < at("Web API key of Firebase project"), "before the key is asked for");
  assert.ok(at("Web API key of Firebase project") < at("2/7  Firestore"), "before step 2");
  const order = (words: string) => r.calls.findIndex((c) => ` ${c.filter((a) => !a.startsWith("-")).join(" ")} `.includes(` ${words} `));
  assert.ok(order("secrets create") < order("firestore databases create"));
  // provision points no service anywhere.
  assert.equal(called(r, "run deploy").length + called(r, "run services update").length, 0);
});

// ── what stops the deploy before anything is created ──────────────────────────────────────────

/** Stopped after step 1: no database, no secret, no grant, no service, and the key was not asked for. */
const stoppedEarly = (r: Run) => {
  assert.equal(r.code, 1, text(r));
  nothingWritten(r);
  assert.equal(called(r, "iam service-accounts create").length, 0);
  assert.doesNotMatch(text(r), /input hidden/);
  assert.match(r.err, /Nothing was created\./);
  noLeak(r);
  noClientSecret(r);
};

test("email and password sign-in off in Firebase: the deploy stops, says how to turn it on, and turns nothing on itself", async () => {
  const [full, prov] = await Promise.all([
    deploy(["--yes", ...FB], { identity: firebase({ email: false }) }),
    deploy(["provision", ...FB], { identity: firebase({ email: false }) }),
  ]);
  for (const r of [full, prov]) {
    stoppedEarly(r);
    assert.match(r.err, /Email and password sign-in is off in Firebase project acme-\d+, so nobody could sign in to the dashboard\./);
    assert.match(r.err, /The deploy does not turn it on \(it only reads Firebase's settings\)\./);
    assert.match(r.err, /Firebase console → Authentication → Get started \(if asked\) → Sign-in method → Email\/Password → Enable → Save\. Then run this again\./);
    // Only read: one GET, never a write to Firebase.
    assert.deepEqual(r.identitySeen.map((x) => x.url), [`/admin/v2/projects/${r.project}/config`]);
    assert.ok(askedIdentity(r).every((l) => !/-X|--request|PATCH|POST|initializeAuth/.test(l)), r.curl);
  }
});

test("Authentication not set up in the project (CONFIGURATION_NOT_FOUND, or the API off): stop with the console steps, and say why the deploy will not do it", async () => {
  const off = (p: string): Identity => ({ config: { status: 403, body: { error: { code: 403, status: "PERMISSION_DENIED",
    message: `Identity Toolkit API has not been used in project ${NUMBER} before or it is disabled.`,
    details: [{ "@type": "type.googleapis.com/google.rpc.ErrorInfo", reason: "SERVICE_DISABLED", domain: "googleapis.com",
      metadata: { consumer: `projects/${NUMBER}`, service: "identitytoolkit.googleapis.com" } }] } } }, project: p });
  const notFound403 = (): Identity => ({ config: { status: 403, body: { error: { code: 403, message: "CONFIGURATION_NOT_FOUND" } } } });
  const runs = await Promise.all([
    deploy(["provision", ...FB]),                              // the stand-in's default: 404 CONFIGURATION_NOT_FOUND
    deploy(["provision", ...FB], { identity: off }),
    deploy(["provision", ...FB], { identity: notFound403 }),
  ]);
  runs.forEach((r, i) => {
    stoppedEarly(r);
    assert.match(r.err, /Firebase Authentication is not set up in the project acme-\d+ \(/, `case ${i}`);
    assert.match(r.err, /The deploy will not set it up: turning it on upgrades the project for good, which a person should decide\./);
    assert.match(r.err, /1\. Open https:\/\/console\.firebase\.google\.com and, if the project is not listed, Add project → choose acme-\d+ \(do not make a new one\)\./);
    assert.match(r.err, /2\. Build → Authentication → Get started\./);
    assert.match(r.err, /3\. Sign-in method → Email\/Password → Enable → Save\./);
    assert.equal(r.identitySeen.length, 1, "nothing more is asked of a project that is not set up");
  });
  assert.match(runs[0].err, /\(CONFIGURATION_NOT_FOUND\)/);
  assert.match(runs[1].err, /\(the Identity Toolkit API is off in it\)/);
});

test("an answer the deploy does not understand stops it: fails closed, nothing created", async () => {
  const answer = (config: Answer) => (): Identity => ({ config });
  const otherApiOff = { status: 403, body: { error: { code: 403, message: "Service Usage API is off", details: [{ reason: "SERVICE_DISABLED", metadata: { service: "serviceusage.googleapis.com" } }] } } };
  const cases: Array<[string, Answer | undefined, RegExp]> = [
    ["a server error", { status: 500, body: { error: { code: 500, message: "Internal error encountered." } } }, /answered 500: Internal error encountered\./],
    ["no permission", { status: 403, body: { error: { code: 403, status: "PERMISSION_DENIED", message: "The caller does not have permission" } } }, /answered 403: The caller does not have permission/],
    ["another API off", otherApiOff, /answered 403: Service Usage API is off/],
    ["a 200 that is not the settings", { status: 200, body: "<html>" }, /\(Identity Toolkit answered 200 with something other than the settings\)/],
  ];
  const runs = await Promise.all(cases.map(([, c]) => deploy(["provision", ...FB], { identity: answer(c!) })));
  runs.forEach((r, i) => {
    stoppedEarly(r);
    assert.match(r.err, /Could not read the sign-in settings of Firebase project acme-\d+ \(/, cases[i][0]);
    assert.match(r.err, cases[i][2], cases[i][0]);
    assert.match(r.err, /The deploy does not go on without knowing that people can sign in there\./);
  });
  // No token from gcloud: stop, and never ask without one.
  const noToken = await deploy(["provision", ...FB], { state: { token: "" }, identity: firebase() });
  stoppedEarly(noToken);
  assert.match(noToken.err, /gcloud gave no access token \(sign in again with: gcloud auth login\)/);
  assert.equal(noToken.identitySeen.length, 0);
});

// ── what is only a warning, or a note: the run goes on ─────────────────────────────────────────

test("Google off in Firebase (disabled, or never set up: 404): PHD_FIREBASE_GOOGLE is removed, not set, and the run goes on", async () => {
  // The service had Google on: a re-run that reads it off takes the setting away.
  const was = { ...READY };
  const [disabled, missing] = await Promise.all([
    // The service names its Firebase project ("fire-off"): left out, the run keeps it.
    deploy(["configure", ...FB], { state: { ...was, service: onFirebase("fire-off") }, identity: firebase({}, "off", "fire-off") }),
    deploy(["configure", ...FB], { state: was, identity: firebase({}, "none") }),
  ]);
  for (const r of [disabled, missing]) {
    assert.equal(r.code, 0, r.err);
    const s = settingsOf(r);
    assert.doesNotMatch(s.env, /PHD_FIREBASE_GOOGLE/);
    assert.ok(list(s.removeEnv).includes("PHD_FIREBASE_GOOGLE"), s.removeEnv);
    assert.match(s.env, /(^|@@)PHD_IDENTITY=firebase(@@|$)/);
    assert.match(r.out, /Google sign-in is off in Firebase, so the dashboard does not offer it\. To turn it on: Firebase console → Authentication → Sign-in method → Add new provider → Google → Enable → Save, then run this again\./);
    assert.doesNotMatch(text(r), /Authorized redirect URIs/, "nothing to do for a Google sign-in that is off");
    noLeak(r);
    noClientSecret(r);
  }
  // A Google answer the deploy cannot read stops it, and not even its message is shown: it is the answer that holds the secret.
  const leaky = (p: string): Identity => ({ config: config(p), google: { status: 500, body: { error: { code: 500, status: "INTERNAL", message: `oops ${CLIENT_SECRET}` } } } });
  const bad = await deploy(["configure", ...FB], { state: READY, identity: leaky });
  assert.equal(bad.code, 1);
  assert.match(bad.err, /Could not read whether Google sign-in is on in Firebase project acme-\d+ \(Identity Toolkit answered 500 INTERNAL\)\./);
  assert.equal(called(bad, "run services update").length, 0);
  noClientSecret(bad);
});

test("the dashboard's address missing from the authorized domains: a warning with the console steps, and the run goes on", async () => {
  const r = await deploy(["configure", ...FB], { state: READY, identity: firebase({ domains: ["localhost", "acme.firebaseapp.com"] }) });
  assert.equal(r.code, 0, r.err);
  assert.ok(r.err.includes(`${HOST} is not one of the project's authorized domains. Without it Google sign-in is refused, and the link in a password reset email does not lead back to the dashboard. Add it: Firebase console → Authentication → Settings → Authorized domains → Add domain → ${HOST}`), r.err);
  assert.ok(r.out.includes(`2. ${HOST} is an authorized domain (it is NOT yet: see the warning above)`), r.out);
  assert.match(settingsOf(r).env, /(^|@@)PHD_FIREBASE_GOOGLE=1(@@|$)/, "Google is on in Firebase: the domain is a person's step, not a reason to hide it");
  // A domain of its own (--url): that host is the one looked for, in any letter case.
  const own = await deploy(["configure", ...FB, "--url", "https://PhD.Example.com"], { state: READY, identity: firebase({ domains: ["phd.example.com"] }) });
  assert.equal(own.code, 0, own.err);
  assert.match(own.out, /phd\.example\.com is an authorized domain/);
  assert.doesNotMatch(own.err, /authorized domains/);
});

test("email enumeration protection off: a warning with the console steps, and the run goes on", async () => {
  const r = await deploy(["configure", ...FB], { state: READY, identity: firebase({ privacy: false }) });
  assert.equal(r.code, 0, r.err);
  assert.match(r.err, /Email enumeration protection is off: Firebase can tell anyone who asks whether an address has an account\. Turn it on: Firebase console → Authentication → Settings → User actions → Email enumeration protection\./);
  assert.equal(called(r, "run services update").length, 1);
});

// ── an update keeps Firebase; --identity app takes it off ──────────────────────────────────────

test("a re-run without --identity keeps Firebase and its project (the documented 'git pull && deploy.sh --yes')", async () => {
  const r = await deploy(["configure"], { state: { ...READY, service: onFirebase("fire-kept") }, identity: firebase({}, "on", "fire-kept") });
  assert.equal(r.code, 0, r.err);
  const s = settingsOf(r);
  assert.match(s.env, /(^|@@)PHD_IDENTITY=firebase(@@|$)/);
  assert.match(s.env, /(^|@@)PHD_FIREBASE_PROJECT=fire-kept(@@|$)/, "the service's own Firebase project, not the deploy's");
  assert.match(s.env, /(^|@@)PHD_FIREBASE_GOOGLE=1(@@|$)/);
  assert.match(s.secrets, /(^|,)PHD_FIREBASE_API_KEY=phd-engineer-firebase-api-key:latest(,|$)/);
  assert.deepEqual(r.identitySeen.map((x) => x.url), ["/admin/v2/projects/fire-kept/config", "/admin/v2/projects/fire-kept/defaultSupportedIdpConfigs/google.com"]);
  for (const x of r.identitySeen) assert.equal(x.userProject, "fire-kept");
  // A new service, and one that uses the app's own passwords: nothing about Firebase is written or read.
  const [fresh, own] = await Promise.all([
    deploy(["configure"], { state: EXISTING }),
    deploy(["configure"], { state: { ...EXISTING, service: service({ PHD_GCS_BUCKET: "b", PHD_IDENTITY: "app" }) } }),
  ]);
  for (const x of [fresh, own]) {
    assert.equal(x.code, 0, x.err);
    assert.doesNotMatch(settingsOf(x).env + settingsOf(x).secrets + (settingsOf(x).removeEnv ?? "") + (settingsOf(x).removeSecrets ?? ""), /FIREBASE|PHD_IDENTITY/);
    assert.equal(askedIdentity(x).length, 0);
  }
});

test("--identity app takes every Firebase setting off the service and deletes no secret", async () => {
  const r = await deploy(["configure", "--identity", "app"], { state: { ...READY, service: onFirebase("fire-gone") } });
  assert.equal(r.code, 0, r.err);
  const s = settingsOf(r);
  for (const n of ["PHD_IDENTITY", "PHD_FIREBASE_PROJECT", "PHD_FIREBASE_GOOGLE", "PHD_FIREBASE_GITHUB_WEB_KEY"]) assert.ok(list(s.removeEnv).includes(n), `${n}: ${s.removeEnv}`);
  assert.ok(list(s.removeSecrets).includes("PHD_FIREBASE_API_KEY"), s.removeSecrets);
  assert.doesNotMatch(s.env + s.secrets, /FIREBASE|PHD_IDENTITY/);
  assert.ok(!r.calls.some((c) => c.includes("delete")), "a secret was deleted");
  assert.equal(askedIdentity(r).length, 0, "Firebase is not asked about when it is being left");
});

test("a service that reads PHD_IDENTITY from a secret: the person says which; Firebase stops with the command, and app takes it off as a secret too", async () => {
  const hidden = service({ PHD_GCS_BUCKET: "b" }, ["PHD_IDENTITY"]);
  const [unsaid, fb, app] = await Promise.all([
    deploy(["configure"], { state: { ...READY, service: hidden } }),
    deploy(["configure", ...FB], { state: { ...READY, service: hidden }, identity: firebase() }),
    deploy(["configure", "--identity", "app"], { state: { ...READY, service: hidden } }),
  ]);
  assert.equal(unsaid.code, 1);
  assert.match(unsaid.err, /reads PHD_IDENTITY from a secret, which this script cannot see\. Say who keeps the passwords: --identity app or --identity firebase\./);
  assert.equal(fb.code, 1);
  assert.match(fb.err, /reads PHD_IDENTITY from a secret, and this run writes it as a plain setting\. Nothing was changed\./);
  assert.match(fb.err, /gcloud run services update phd-engineer --region us-central1 --project acme-\d+ --remove-secrets PHD_IDENTITY/);
  for (const r of [unsaid, fb]) { assert.equal(called(r, "run services update").length, 0); assert.equal(askedIdentity(r).length, 0); }
  assert.equal(app.code, 0, app.err);
  for (const n of ["PHD_FIREBASE_API_KEY", "PHD_IDENTITY", "PHD_FIREBASE_PROJECT", "PHD_FIREBASE_GOOGLE"]) assert.ok(list(settingsOf(app).removeSecrets).includes(n), n);
});

test("GitHub through Firebase: the plan says that it stays on, an update keeps its key, and --remove-sign-in github takes it off (#card2010)", async () => {
  const key = "AIzaSyD-made-up-browser-key-THAT-must-never-leak_43", id = firebase({}, "on", "fire-gh");
  const state = { ...READY, service: service({ PHD_GCS_BUCKET: "b", PHD_IDENTITY: "firebase", PHD_FIREBASE_PROJECT: "fire-gh", PHD_FIREBASE_GOOGLE: "1", PHD_FIREBASE_GITHUB_WEB_KEY: key }, ["PHD_FIREBASE_API_KEY"]) };
  const [plan, off, away, kept, removed] = await Promise.all([
    deploy([], { state }), deploy(["--remove-sign-in", "github"], { state }), deploy(["--identity", "app"], { state }),
    deploy(["configure"], { state, identity: id }), deploy(["configure", "--remove-sign-in", "github"], { state, identity: id }),
  ]);
  assert.match(plan.out, /GitHub {7}stays on through Firebase, as set on the running service \(--remove-sign-in github turns it off\)\n/);
  assert.match(off.out, /GitHub {7}turned off by this run\n/);
  assert.match(away.out, /GitHub {7}off\n/, "the key does nothing without Firebase");
  for (const r of [kept, removed]) assert.equal(r.code, 0, r.err);
  const said = (r: Run) => { const s = settingsOf(r); return s.env + s.secrets + (s.removeEnv ?? "") + (s.removeSecrets ?? ""); };
  assert.doesNotMatch(said(kept), /GITHUB/, "what an update does not name stays on the service");
  // A plain setting, or one from Secret Manager.
  for (const names of [settingsOf(removed).removeEnv, settingsOf(removed).removeSecrets]) assert.ok(list(names).includes("PHD_FIREBASE_GITHUB_WEB_KEY"), names);
  for (const r of [plan, off, away, kept, removed]) assert.ok(!text(r).includes(key) && !r.py.includes(key) && !r.calls.some((c) => c.join(" ").includes(key)), "the key was printed, or is on a command line");
});

test("GitHub through Firebase goes back together with Firebase, and stays off when somebody turned it off (#card2010)", async () => {
  const key = "AIzaSyD-made-up-browser-key_44", id = firebase({}, "on", "fire-gh");
  const FIRE = { PHD_GCS_BUCKET: "b", PHD_IDENTITY: "firebase", PHD_FIREBASE_PROJECT: "fire-gh", PHD_FIREBASE_GOOGLE: "1" };
  const people = service({ ...FIRE, PHD_FIREBASE_GITHUB_WEB_KEY: key }, ["PHD_FIREBASE_API_KEY"]);
  /** People use `people`. The newest version, with `newest`, never started. */
  const behind = (newest: ReturnType<typeof service>) => ({ ...READY, revisions: { "phd-engineer-00001-abc": { metadata: {}, spec: people.spec.template.spec } }, service: {
    ...newest, status: { latestCreatedRevisionName: "phd-engineer-00002-xyz", latestReadyRevisionName: "phd-engineer-00001-abc", traffic: [{ revisionName: "phd-engineer-00001-abc", percent: 100 }] },
  } });
  const own = behind(service({ PHD_GCS_BUCKET: "b" })), keyless = behind(service(FIRE, ["PHD_FIREBASE_API_KEY"]));
  const has = (r: Run) => settingsOf(r).env.split("@@").includes(`PHD_FIREBASE_GITHUB_WEB_KEY=${key}`);
  const [plan, back, off, away, removed] = await Promise.all([
    deploy([], { state: own }), deploy(["configure"], { state: own, identity: id }),
    deploy(["configure", "--remove-sign-in", "github"], { state: own, identity: id }), deploy(["configure", "--identity", "app"], { state: own }),
    // The version that never started has Firebase, and somebody took GitHub off.
    deploy(["configure"], { state: keyless, identity: id }),
  ]);
  assert.match(plan.out, /Sign-in {6}Firebase Authentication \(project fire-gh\)[^]*\n {2}GitHub {7}stays on through Firebase/);
  for (const r of [back, off, away, removed]) assert.equal(r.code, 0, r.err);
  assert.deepEqual([back, off, away, removed].map(has), [true, false, false, false]);
  for (const r of [plan, back, off, away, removed]) assert.ok(!text(r).includes(key), "the key was printed");
});

test("the confirmation says who keeps the passwords, before anything changes", async () => {
  // Not a terminal and no --yes: the plan is printed, then the script stops without changing anything.
  const [fb, other, back, own] = await Promise.all([
    deploy(FB),
    deploy([...FB, "--firebase-project", "my-firebase-1"]),
    deploy(["--identity", "app"], { state: { service: onFirebase("fire-was") } }),
    deploy([]),
  ]);
  for (const r of [fb, other, back, own]) {
    assert.equal(r.code, 1);
    assert.match(r.err, /Not a terminal\. Pass --yes to confirm\./);
    assert.equal(called(r, "services enable").length, 0);
    assert.equal(askedIdentity(r).length, 0, "Firebase is read after step 1, not before the question");
  }
  assert.match(fb.out, /Sign-in {6}Firebase Authentication \(project acme-\d+\): email and password; Google read from Firebase after step 1\n/);
  assert.match(fb.out, /Its Web API key: Secret Manager, phd-engineer-firebase-api-key\. The deploy changes nothing in Firebase/);
  assert.match(fb.out, /GitHub {7}off\n/, "GitHub as before");
  assert.doesNotMatch(fb.out, /\n {2}Google {7}/, "Google is Firebase's: no line of the app's own");
  assert.match(other.out, /Firebase Authentication \(project my-firebase-1\)/);
  assert.match(back.out, /Sign-in {6}the app's own: email and password \(was Firebase Authentication of fire-was\)\. Passwords Firebase kept are not copied back/);
  assert.match(own.out, /Sign-in {6}the app's own: email and password\n/);
  assert.match(own.out, /Google {7}off\n/);
  // Google is turned off in Firebase, not here (#card2010).
  const google = await deploy(["--remove-sign-in", "google"], { state: { service: onFirebase("fire-was") } });
  assert.match(google.out, /\n {15}--remove-sign-in google does not turn Google off here, because people sign in with it through Firebase\. Turn it off in the Firebase console \(Authentication → Sign-in method → Google\), then run this again\n/);
  assert.doesNotMatch(fb.out + back.out + own.out, /does not turn Google off/);
});

// ── flags checked before anything runs ───────────────────────────────────────────────────────

test("settings of the wrong shape, or that contradict each other, exit 2 before any gcloud call", async () => {
  const cases: Array<[string, string[], Record<string, string>, RegExp]> = [
    ["GOOGLE_OAUTH_CLIENT_ID with Firebase", ["configure", ...FB], { GOOGLE_OAUTH_CLIENT_ID: OWN_GOOGLE },
      /With --identity firebase, Google sign-in goes through Firebase: it is turned on in the Firebase console \(Authentication → Sign-in method → Google\), not with a client of the app's own\. Unset GOOGLE_OAUTH_CLIENT_ID/],
    ["a bad --firebase-project", ["configure", ...FB, "--firebase-project", "My_Project!"], {}, /--firebase-project takes a project id: 6 to 30 lower-case letters, digits and hyphens, a letter first and no hyphen last, not 'My_Project!'\./],
    ["--firebase-project too short", ["configure", ...FB, "--firebase-project", "abc"], {}, /--firebase-project takes a project id/],
    ["--firebase-project ending in a hyphen", ["configure", ...FB, "--firebase-project", "my-project-"], {}, /--firebase-project takes a project id/],
    ["an unknown --identity", ["configure", "--identity", "firebsae"], {}, /--identity takes app or firebase, not 'firebsae'\./],
    ["--firebase-project with --identity app", ["configure", "--identity", "app", "--firebase-project", "my-firebase-1"], {}, /--firebase-project is for --identity firebase, and this run says --identity app\./],
  ];
  const runs = await Promise.all(cases.map(([, args, env]) => deploy(args, { state: READY, env, identity: firebase() })));
  runs.forEach((r, i) => {
    assert.equal(r.code, 2, `${cases[i][0]}: ${r.err}`);
    assert.match(r.err, cases[i][3], cases[i][0]);
    assert.equal(r.calls.length, 0, `${cases[i][0]}: stopped before any gcloud call`);
    assert.equal(askedIdentity(r).length, 0);
  });
  // The same refusal for a service that already uses Firebase, with --identity left out.
  const merged = await deploy(["configure"], { state: { ...READY, service: onFirebase("fire-own") }, env: { GOOGLE_OAUTH_CLIENT_ID: OWN_GOOGLE } });
  assert.equal(merged.code, 2);
  assert.match(merged.err, /Google sign-in goes through Firebase/);
  assert.equal(called(merged, "run services update").length, 0);
  // GitHub still works with Firebase.
  const gh = await deploy(["configure", ...FB], { state: { ...READY, secrets: [...READY.secrets, "phd-engineer-github-oauth-secret"] }, env: { GITHUB_OAUTH_CLIENT_ID: "Iv1.abc" }, identity: firebase() });
  assert.equal(gh.code, 0, gh.err);
  assert.match(settingsOf(gh).env, /(^|@@)GITHUB_OAUTH_CLIENT_ID=Iv1\.abc(@@|$)/);
  assert.match(settingsOf(gh).env, /(^|@@)PHD_IDENTITY=firebase(@@|$)/);
});

test("--firebase-project points the service, and the reads, at another Firebase project; PHD_IDENTITY in the shell changes nothing", async () => {
  const r = await deploy(["configure", ...FB, "--firebase-project", "fire-other"], { state: READY, identity: firebase({}, "on", "fire-other") });
  assert.equal(r.code, 0, r.err);
  assert.match(settingsOf(r).env, /(^|@@)PHD_FIREBASE_PROJECT=fire-other(@@|$)/);
  assert.deepEqual(r.identitySeen.map((x) => x.url), ["/admin/v2/projects/fire-other/config", "/admin/v2/projects/fire-other/defaultSupportedIdpConfigs/google.com"]);
  for (const x of r.identitySeen) assert.equal(x.userProject, "fire-other", "the Firebase project pays for the read");
  // >>> The app's own settings left in a shell must not switch a service's sign-in.
  const shell = await deploy(["configure"], { state: EXISTING, env: { PHD_IDENTITY: "firebase", PHD_FIREBASE_PROJECT: "fire-shell" } });
  assert.equal(shell.code, 0, shell.err);
  assert.doesNotMatch(settingsOf(shell).env, /FIREBASE|PHD_IDENTITY/);
  assert.equal(askedIdentity(shell).length, 0);
});

// ── the address of Identity Toolkit cannot be moved off this machine ───────────────────────────

// A second stand-in that would let the deploy through: every project set up, Google on. If the
// deploy were sent to it, the run would go on; it must stop instead.
let lure: Server;
let lureHits = 0;
before(async () => {
  lure = createServer((req, res) => {
    lureHits++;
    const p = /^\/admin\/v2\/projects\/([^/]+)\//.exec(req.url ?? "")?.[1] ?? "x";
    const a = (req.url ?? "").endsWith("/config") ? config(p) : google(p, true);
    res.writeHead(a.status, { "content-type": "application/json" }); res.end(JSON.stringify(a.body));
  });
  await new Promise<void>((ok) => lure.listen(0, "127.0.0.1", ok));
  // A running dashboard for `status`, whose self-check asks it how it is (--url points there).
  dashboard = createServer((req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(req.url === "/api/cron/setup" ? { ok: true, checks: [{ state: "ok", label: "Passwords (Firebase)", detail: "answers" }] } : { ok: true }));
  });
  await new Promise<void>((ok) => dashboard.listen(0, "127.0.0.1", ok));
});
after(() => { lure?.close(); dashboard?.close(); });
let dashboard: Server;
const dashboardUrl = () => { const a = dashboard.address(); return `http://127.0.0.1:${typeof a === "object" && a ? a.port : 0}`; };

test("PHD_TEST_IDENTITY_API naming another host is ignored: the request goes to Google's address (the request carries the operator's token)", async () => {
  const addr = lure.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;
  const moved = [`http://127.0.0.1:${port}@evil.example`, `http://localhost:${port}`, `https://127.0.0.1:${port}`, `http://127.0.0.1:${port}/x`, `http://evil.example:${port}`];
  const runs = await Promise.all(moved.map((v) => deploy(["provision", ...FB], { env: { PHD_TEST_IDENTITY_API: v } })));
  runs.forEach((r, i) => {
    assert.ok(askedIdentity(r).length > 0, moved[i]);
    assert.ok(askedIdentity(r).every((l) => l.includes(`https://identitytoolkit.googleapis.com/admin/v2/projects/${r.project}/config`)), `${moved[i]}: ${r.curl}`);
    assert.doesNotMatch(r.curl, /evil\.example|localhost/);
    // The stand-in curl has no network beyond this machine, so Google's address does not answer: stop.
    stoppedEarly(r);
    assert.match(r.err, /Could not read the sign-in settings of Firebase project acme-\d+ \(Identity Toolkit did not answer \(network\)\)/);
  });
  assert.equal(lureHits, 0, "the stand-in that would have let the deploy through was asked");
  // The address it may be moved to: this machine, a port, nothing else.
  const ok = await deploy(["provision", ...FB], { state: { secrets: [...BASE, KEY] }, env: { PHD_TEST_IDENTITY_API: `http://127.0.0.1:${port}` } });
  assert.equal(ok.code, 0, ok.err);
  assert.equal(lureHits, 2);
});

// ── which steps read Firebase, and which need the key ─────────────────────────────────────────

test("configure, release and finish need the key in Secret Manager; status and uploads neither read Firebase nor ask for it", async () => {
  const steps = ["configure", "release", "finish"];
  const runs = await Promise.all(steps.map((s) => deploy([s, ...FB], { state: EXISTING, identity: firebase() })));
  runs.forEach((r, i) => {
    assert.equal(r.code, 1, steps[i]);
    assert.match(r.err, /Secret Manager has no secret phd-engineer-firebase-api-key, the Web API key of Firebase project acme-\d+\. Run \.\/deploy\/deploy\.sh provision \(it asks for the key\), or the whole deploy, first\./, steps[i]);
    assert.equal(called(r, "run services update").length + called(r, "run deploy").length, 0, steps[i]);
    assert.equal(called(r, "secrets create").length, 0, steps[i]);
  });
  const [status, uploads] = await Promise.all([
    deploy(["status", "--url", dashboardUrl()], { state: { ...READY, service: onFirebase("fire-st") }, identity: firebase({}, "on", "fire-st") }),
    deploy(["uploads"], { state: { ...READY, service: onFirebase("fire-up") }, identity: firebase({}, "on", "fire-up") }),
  ]);
  assert.equal(status.code, 0, status.err);
  assert.match(status.out, /Passwords \(Firebase\): answers/);
  assert.equal(uploads.code, 0, uploads.err);
  for (const r of [status, uploads]) {
    assert.equal(askedIdentity(r).length, 0, "Firebase was read");
    assert.equal(r.identitySeen.length, 0);
    assert.doesNotMatch(text(r), /input hidden|firebase-api-key/);
  }
  // With no terminal and no key in Secret Manager, provision stops after the read, with the command to store it.
  const noTty = await deploy(["provision", ...FB], { identity: firebase() });
  assert.equal(noTty.code, 1);
  assert.match(noTty.err, /Secret Manager has no secret phd-engineer-firebase-api-key yet \(Web API key of Firebase project acme-\d+\), and there is no terminal to ask for it on\. Nothing else was created\./);
  assert.match(noTty.err, /read -rs V && printf '%s' "\$V" \| gcloud secrets create phd-engineer-firebase-api-key --data-file=- --project acme-\d+ && unset V/);
  nothingWritten(noTty);
  // Kept as it is when Secret Manager has it: not asked for again.
  const kept = await deploy(["provision", ...FB], { state: { secrets: [...BASE, KEY] }, identity: firebase() });
  assert.equal(kept.code, 0, kept.err);
  assert.match(kept.out, /phd-engineer-firebase-api-key is in Secret Manager: kept as it is/);
  assert.equal(called(kept, "secrets create").length, 0);
});

test("the script reads Firebase and never writes to it; every new setting is one the app reads; the steps and the help say so", () => {
  const script = readFileSync(path.join(root, "deploy/deploy.sh"), "utf8");
  const fn = (name: string) => script.slice(script.indexOf(`${name}() {`), script.indexOf("\n}\n", script.indexOf(`${name}() {`)));
  // Only GETs: curl is given no method, no body, and no other address than the admin config.
  assert.doesNotMatch(fn("firebase_get"), /-X|--request|--data|-d |PATCH|POST|initializeAuth/);
  assert.doesNotMatch(script, /initializeAuth[^.]*\|\s*curl|curl[^\n]*initializeAuth/);
  // The steps that read it, in their place.
  const step = (name: string) => (new RegExp(`^  ${name}\\)\\s+(.*) ;;$`, "m").exec(script)?.[1] ?? "").split(";").map((s) => s.trim());
  for (const name of ["all", "provision"]) {
    const s = step(name);
    assert.ok(s.indexOf("enable_apis") < s.indexOf("check_firebase") && s.indexOf("check_firebase") < s.indexOf("ask_firebase_key") && s.indexOf("ask_firebase_key") < s.indexOf("provision_firestore"), name);
  }
  assert.ok(!step("status").includes("check_firebase"));
  // The settings the deploy writes for Firebase are the ones the app reads (lib/auth/firebase.ts).
  const app = readFileSync(path.join(root, "src/lib/auth/firebase.ts"), "utf8");
  for (const n of ["PHD_IDENTITY", "PHD_FIREBASE_PROJECT", "PHD_FIREBASE_GOOGLE", "PHD_FIREBASE_API_KEY"]) {
    assert.ok(fn("service_settings").includes(n), `deploy.sh does not write ${n}`);
    assert.ok(app.includes(`process.env.${n}`), `the app does not read ${n}`);
  }
  // The help.
  const help = execFileSync("bash", [path.join(root, "deploy/deploy.sh"), "--help"], { encoding: "utf8" });
  assert.match(help, /--identity app\|firebase/);
  assert.match(help, /--firebase-project ID/);
  assert.match(help, /deploy\.sh --identity firebase/);
  assert.match(help, /need nothing installed beyond the gcloud CLI that Cloud Shell already has\./);
  assert.doesNotMatch(help, />>> RULE: every step first asks/);
  // And the guide a person reads has the section the messages point to.
  assert.match(readFileSync(path.join(root, "deploy/README.md"), "utf8"), /^## Sign-in with Firebase Authentication$/m);
});
