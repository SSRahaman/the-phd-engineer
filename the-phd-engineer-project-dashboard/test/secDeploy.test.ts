import { test } from "node:test";
import assert from "node:assert/strict";
import { EXISTING, NUMBER, TOKEN, called, deploy, noLeak, nothingWritten, published, releaseAnswer, settingsOf, wrap, type Run, type Rules } from "./secDeploy2Harness";

/*
  deploy/deploy.sh against a stand-in `gcloud` and a stand-in Firebase Rules API
  (test/secDeploy2Harness.ts, shared with test/secDeploy2.test.ts).

  >>> WHY: the deploy runs against someone's real Google Cloud project, often an existing Firebase
  project. What it refuses to touch (a database whose published rules let web and mobile apps in,
  a bucket that is someone else's or not private), how narrowly it grants access, and which
  sign-in settings it leaves on can only be seen by running it.
*/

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
    assert.match(r.err, /run again with --database phd-engineer\. Firestore's free daily quota covers one database of a project, as a rule the first one made in it\./);
    assert.match(r.err, /run again with --accept-existing-rules/);
    nothingWritten(r);
    // Looked up for real: the release, then its ruleset, with the operator's token in a header only.
    assert.deepEqual(r.seen.map((s) => s.url), [`/v1/projects/${r.project}/releases/cloud.firestore`, `/v1/projects/${r.project}/rulesets/rs-1`]);
    for (const s of r.seen) { assert.equal(s.auth, `Bearer ${TOKEN}`); assert.equal(s.userProject, r.project); }
    noLeak(r);
  }
  assert.match(results[0].r.err, /line 5: allow read, write: if request\.time < timestamp\.date\(2027, 1, 1\);/);
});

// >>> Changed in round three: the Rules API being off no longer counts as "nothing published"
// (rules published before it was turned off may still apply). The deploy turns it on and reads
// the rules; test/secDeploy2.test.ts covers the waits and the stops.
test("published rules that allow nothing, no published rules, or the Rules API off in this project let the deploy go on", async () => {
  const cases: { why: string; rules: (project: string) => Rules; says: RegExp; state?: object }[] = [
    { why: "locked mode", rules: published(wrap("allow read, write: if false;")), says: /the published rules allow nothing/ },
    { why: "comments and strings are not rules", rules: published(`// allow read, write: if true;\n/* allow write: if true; */\nservice cloud.firestore {\n  function f() { return 'allow read: if true;'; }\n  match /databases/{database}/documents {\n    match /{document=**} { allow get, list: if (false); allow write: if false }\n  }\n}\n`), says: /the published rules allow nothing/ },
    { why: "no rules at all", rules: published("service cloud.firestore {}\n"), says: /the published rules allow nothing/ },
    { why: "nothing published (404)", rules: () => ({}), says: /no security rules are published for it/ },
    { why: "Rules API off in this project until step 1 turns it on", rules: () => ({}), says: /no security rules are published for it/, state: { rulesApiOff: true } },
  ];
  const results = await Promise.all(cases.map((c) => deploy(["provision"], { state: { ...EXISTING, ...c.state }, rules: c.rules })));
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

// >>> Changed in round two: a database this run creates is looked up too (before it is created),
// because rules are kept under the database's id and outlive it. test/secDeploy2.test.ts covers
// rules left from an earlier database.
test("a database this run creates is looked up first (nothing published), and the person is told never to open it to clients", async () => {
  const r = await deploy(["provision"]);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(r.seen.map((s) => s.url), [`/v1/projects/${r.project}/releases/cloud.firestore`]);
  assert.equal(r.state.rulesLookupsBeforeCreate, 1, "the rules are read before the database is created");
  assert.match(r.out, /web and mobile apps cannot reach database "\(default\)": no security rules are published for it/);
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
    assert.match(r.err, /This run stored nothing in it and granted no access to it\./);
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
  assert.match(r.out, /can use Firestore database "\(default\)" and the files in gs:\/\/acme-\d+-phd-files, sign addresses for single files in it as itself, and \(next step\) read its own secrets — the script grants it nothing else/);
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

const updateOf = (r: Run) => settingsOf(r);
// >>> Changed in round two: `configure` now stops when the database does not exist, and a run that
// uses (default) always removes PHD_FIRESTORE_DATABASE (test/secDeploy2.test.ts), so these runs
// start from an existing database and every removal list begins with that name.
const DB = "PHD_FIRESTORE_DATABASE";

test("--allowed-emails \"\" removes the allow-list; left out, the service keeps its own", async () => {
  const [cleared, set, omitted] = await Promise.all([
    deploy(["configure", "--allowed-emails", ""], { state: EXISTING }),
    deploy(["configure", "--allowed-emails", "@acme.com"], { state: EXISTING }),
    deploy(["configure"], { state: EXISTING }),
  ]);
  for (const r of [cleared, set, omitted]) assert.equal(r.code, 0, r.err);
  // A plain setting, or one that somebody put in Secret Manager.
  assert.equal(updateOf(cleared).removeEnv, `${DB},PHD_ALLOWED_EMAILS`);
  assert.equal(updateOf(cleared).removeSecrets, `${DB},PHD_ALLOWED_EMAILS`);
  assert.doesNotMatch(updateOf(cleared).env, /PHD_ALLOWED_EMAILS/);
  assert.match(updateOf(set).env, /@@PHD_ALLOWED_EMAILS=@acme\.com(@@|$)/);
  assert.equal(updateOf(set).removeEnv, DB);
  assert.equal(updateOf(omitted).removeEnv, DB);
  assert.doesNotMatch(updateOf(omitted).env, /PHD_ALLOWED_EMAILS/);
});

test("--remove-sign-in turns a provider off on the service", async () => {
  const [google, both] = await Promise.all([
    deploy(["configure", "--remove-sign-in", "google"], { state: EXISTING }),
    deploy(["configure", "--remove-sign-in", "github", "--allowed-emails", "", "--remove-sign-in", "google"], { state: EXISTING }),
  ]);
  assert.equal(google.code, 0, google.err);
  // Each name in both forms: on a service made by hand the id can be in Secret Manager, and the secret a plain setting.
  const GOOGLE = "GOOGLE_OAUTH_CLIENT_ID,GOOGLE_OAUTH_CLIENT_SECRET", GITHUB = "GITHUB_OAUTH_CLIENT_ID,GITHUB_OAUTH_CLIENT_SECRET,PHD_FIREBASE_GITHUB_WEB_KEY";
  assert.equal(updateOf(google).removeEnv, `${DB},${GOOGLE}`);
  // >>> Changed in round three: PHD_FIRESTORE_DATABASE is also removed as a Secret Manager setting.
  assert.equal(updateOf(google).removeSecrets, `${DB},${GOOGLE}`);
  assert.equal(both.code, 0, both.err);
  for (const names of [updateOf(both).removeEnv, updateOf(both).removeSecrets]) assert.equal(names, `${DB},PHD_ALLOWED_EMAILS,${GOOGLE},${GITHUB}`);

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
  const [named, kept, removed, fresh] = await Promise.all([
    deploy([], { state: { service }, env: { GOOGLE_OAUTH_CLIENT_ID: "5678-new.apps.googleusercontent.com" } }),
    deploy([], { state: { service } }),
    deploy(["--allowed-emails", "", "--remove-sign-in", "google"], { state: { service } }),
    deploy(["--allowed-emails", "a@x.com,@acme.com"], { env: { GITHUB_OAUTH_CLIENT_ID: "Iv1.abc" } }),
  ]);
  for (const r of [named, kept, removed, fresh]) {
    assert.equal(r.code, 1);
    assert.match(r.err, /Not a terminal\. Pass --yes to confirm\./);
    assert.equal(called(r, "services enable").length, 0);
  }
  assert.match(kept.out, /Allow-list {3}@acme\.com — kept from the running service \(--allowed-emails "" removes it\)/);
  assert.match(kept.out, /Google {7}stays on, as set on the running service \(--remove-sign-in google turns it off\)/);
  assert.match(kept.out, /GitHub {7}off\n/);
  // Its secret is not stored yet, so this run leaves the client that is there. "off" was not true (#card2010).
  assert.match(named.out, /Google {7}stays on, as set on the running service \(--remove-sign-in google turns it off\)\. The client that you named is not used, because there is no secret phd-engineer-google-oauth-secret in Secret Manager yet \(deploy\/README\.md\)\n/);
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
