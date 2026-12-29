import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { EXISTING, NUMBER, OWN_BUCKET, called, deploy, noLeak, nothingWritten, published, releaseAnswer, root, settingsOf, wrap, type Run } from "./secDeploy2Harness";

/*
  deploy/deploy.sh, second round: what the first round's rules check still let through.

  >>> WHY: rules are kept by the Firebase Rules service under a database's id, not in the
  database, so a database deleted and made again (a common way to move it) gets the old one's
  rules. A check that skips new databases, or that reads "could not tell" as "nothing there", or
  an old setting left on the service, each points the app at a database nobody checked.
*/

const OPEN = wrap("allow read, write: if request.auth != null;");
const created = (r: Run) => called(r, "firestore databases create").length;

// ── a database this run creates: its id may already carry rules ─────────────────────────────

test("rules left under the id of a database this run would create stop the deploy before the database is made", async () => {
  const [plain, named, all] = await Promise.all([
    deploy(["provision"], { rules: published(OPEN) }),
    deploy(["provision", "--database", "phd-engineer"], { rules: published(wrap("allow read, write: if true;"), "cloud.firestore/phd-engineer") }),
    deploy(["--yes"], { rules: published(OPEN) }),
  ]);
  for (const [r, db, release] of [[plain, "(default)", "cloud.firestore"], [named, "phd-engineer", "cloud.firestore/phd-engineer"], [all, "(default)", "cloud.firestore"]] as const) {
    assert.equal(r.code, 1, `${r.out}\n${r.err}`);
    const id = db.replace(/[()]/g, "\\$&");
    assert.match(r.err, new RegExp(`Database "${id}" does not exist yet, but Firebase security rules are published under its id that can let web and mobile apps read or write it directly \\(line \\d+: `));
    assert.match(r.err, new RegExp(`This run has not created database "${id}": security rules are kept under a database's id, apart from the database, so rules published for an earlier database "${id}" can apply to the new one\\.`));
    assert.match(r.err, /Three ways forward:/);
    // >>> Changed in round three: the third way deletes the leftover rules. The Firebase console
    // shows rules under a database, so "replace them in the console" may not be possible once it is gone.
    assert.ok(r.err.includes(`3. If no web or mobile app uses them, delete them (the published rules named ${release}), then run again:\n`), r.err);
    assert.ok(r.err.includes(`gcloud auth print-access-token | sed 's/^/Authorization: Bearer /' | curl -sS -X DELETE -H @- -H 'x-goog-user-project: ${r.project}' https://firebaserules.googleapis.com/v1/projects/${r.project}/releases/${release}\n`), r.err);
    assert.doesNotMatch(r.err, /Firebase console/);
    noLeak(r);
    assert.deepEqual(r.seen.map((s) => s.url), [`/v1/projects/${r.project}/releases/${release}`, `/v1/projects/${r.project}/rulesets/rs-1`]);
    assert.equal(created(r), 0, "the database was created under open rules");
    nothingWritten(r);
  }
  assert.match(named.err, /run again with --database phd-engineer-data\./, "the way out names a database other than the one refused");
});

test("a new database is created only after its rules are read and found closed", async () => {
  const [none, deny, unreadable] = await Promise.all([
    deploy(["provision"]),
    deploy(["provision"], { rules: published(wrap("allow read, write: if false;")) }),
    deploy(["provision"], { rules: releaseAnswer(500, { error: { code: 500, message: "internal" } }) }),
  ]);
  for (const r of [none, deny]) {
    assert.equal(r.code, 0, r.err);
    assert.equal(created(r), 1);
    assert.ok((r.state.rulesLookupsBeforeCreate ?? 0) >= 1, "the database was created before its rules were read");
    assert.ok(called(r, "firestore indexes composite create").length > 0);
  }
  assert.match(none.out, /cannot reach database "\(default\)": no security rules are published for it/);
  assert.match(deny.out, /cannot reach database "\(default\)": the published rules allow nothing/);
  // Not knowing is not "closed": nothing is created, and there is no third way (nothing to replace).
  assert.equal(unreadable.code, 1);
  assert.match(unreadable.err, /Could not read the Firebase security rules of database "\(default\)" \(the Firebase Rules API answered 500: internal\)/);
  assert.match(unreadable.err, /This run has not created database "\(default\)"/);
  assert.match(unreadable.err, /Two ways forward:/);
  assert.equal(created(unreadable), 0);
  nothingWritten(unreadable);
});

test("the Cloud Run button's two halves: provision refuses a reused id with open rules, so finish never reaches the service", async () => {
  const rules = published(OPEN);
  const provision = await deploy(["provision"], { rules });
  assert.equal(provision.code, 1);
  assert.equal(created(provision), 0);
  // Had the database been made some other way, `finish` checks it again in its own process.
  const finish = await deploy(["finish"], { state: EXISTING, rules });
  assert.equal(finish.code, 1);
  assert.match(finish.err, /already has Firebase security rules/);
  assert.equal(called(finish, "run services update").length, 0);
});

// ── "could not tell" is not "no database" ───────────────────────────────────────────────────

test("when gcloud cannot say whether the database exists, every step stops with a sentence before using it", async () => {
  const error = "PERMISSION_DENIED: The caller does not have permission";
  const steps = [["configure"], ["release"], ["finish"], ["provision"], ["--yes"], ["configure", "--database", "team-db"]];
  const results = await Promise.all(steps.map((args) => deploy(args, { state: { ...EXISTING, describeError: error }, rules: published(OPEN) })));
  results.forEach((r, i) => {
    const db = steps[i].includes("team-db") ? "team-db" : "\\(default\\)";
    assert.equal(r.code, 1, `${steps[i].join(" ")}\n${r.err}`);
    assert.match(r.err, new RegExp(`Could not tell whether Firestore database "${db}" exists \\(ERROR: \\(gcloud\\.firestore\\.databases\\.describe\\) PERMISSION_DENIED: The caller does not have permission\\s*\\)\\. The deploy does not go on without knowing`), steps[i].join(" "));
    assert.match(r.err, /Check that you can see it: gcloud firestore databases describe --database=/);
    assert.equal(created(r), 0);
    assert.equal(called(r, "run services update").length + called(r, "run deploy").length, 0, `${steps[i].join(" ")} touched the service`);
    nothingWritten(r);
  });
});

test("configure or release on their own stop when the database is missing or in Datastore mode", async () => {
  const [missing, datastore] = await Promise.all([
    deploy(["configure"]),
    deploy(["release", "--database", "legacy"], { state: { databases: { legacy: "DATASTORE_MODE" } } }),
  ]);
  assert.equal(missing.code, 1);
  assert.match(missing.err, /Firestore database "\(default\)" does not exist\. Run the whole deploy \(\.\/deploy\/deploy\.sh\), or \.\/deploy\/deploy\.sh provision, first\./);
  assert.equal(datastore.code, 1);
  assert.match(datastore.err, /Database "legacy" is in Datastore mode, which the app cannot use/);
  for (const r of [missing, datastore]) assert.equal(called(r, "run services update").length + called(r, "run deploy").length, 0);
});

test("a first deploy into a project whose Firestore API is still off goes ahead, and a lone step there stops", async () => {
  // Before step 1 the API being off only means the (default) database cannot be in Datastore mode
  // yet; step 2 asks again once the API is on, with no allowance.
  const first = await deploy(["provision"], { state: { firestoreApiOff: true } });
  assert.equal(first.code, 0, first.err);
  assert.equal(created(first), 1);
  const off = await deploy(["configure"], { state: { firestoreApiOff: true } });
  assert.equal(off.code, 1);
  assert.match(off.err, /Could not tell whether Firestore database "\(default\)" exists \(.*Cloud Firestore API has not been used in project/);
  assert.equal(called(off, "run services update").length, 0);
});

// ── the Rules API is turned on; "off" counts only when the answer says so exactly ────────────

// >>> Changed in round three: the Rules API is turned on in a call of its own (an organization
// policy that keeps it off must not stop the APIs the app needs), and even the exact answer for this
// project and this API is no longer "nothing published": the deploy asks again, then stops.
test("step 1 turns on the Firebase Rules API by itself, and SERVICE_DISABLED is never read as 'nothing published'", async () => {
  const r = await deploy(["provision"]);
  assert.equal(r.code, 0, r.err);
  const enables = called(r, "services enable");
  assert.ok(enables.some((c) => c.includes("run.googleapis.com") && !c.includes("firebaserules.googleapis.com")), "the app's APIs are turned on in their own call");
  assert.ok(enables.some((c) => c.includes("firebaserules.googleapis.com") && c.filter((a) => a.endsWith(".googleapis.com")).length === 1), "the Rules API is not turned on by itself");
  assert.match(r.out, /Firebase Rules API on \(only read, to check the database's security rules\)/);

  const off = (metadata: unknown) => releaseAnswer(403, { error: { code: 403, status: "PERMISSION_DENIED", message: "API disabled", details: [{ reason: "SERVICE_DISABLED", ...(metadata === undefined ? {} : { metadata }) }] } });
  const closed = [
    { why: "no metadata", rules: off(undefined) },
    { why: "metadata is not an object", rules: off("projects/" + NUMBER) },
    { why: "no service named", rules: off({ consumer: `projects/${NUMBER}` }) },
    { why: "no consumer named", rules: off({ service: "firebaserules.googleapis.com" }) },
    { why: "another API is off", rules: off({ consumer: `projects/${NUMBER}`, service: "serviceusage.googleapis.com" }) },
    { why: "the Rules API is off in another project", rules: off({ consumer: "projects/999", service: "firebaserules.googleapis.com" }) },
  ];
  const results = await Promise.all(closed.map((c) => deploy(["provision"], { state: EXISTING, rules: c.rules })));
  results.forEach((x, i) => {
    assert.equal(x.code, 1, closed[i].why);
    assert.match(x.err, /Could not read the Firebase security rules of database "\(default\)" \(the Firebase Rules API answered 403: API disabled\)/, closed[i].why);
    nothingWritten(x);
  });
  // The exact answer, still given after step 1 turned the API on and after every wait: stop.
  const ours = await deploy(["provision"], { state: EXISTING, rules: off({ consumer: `projects/${NUMBER}`, service: "firebaserules.googleapis.com" }) });
  assert.equal(ours.code, 1, ours.err);
  assert.match(ours.err, /The Firebase Rules API was turned on, but it still answers that it is off, so the security rules of database "\(default\)" cannot be read yet\./);
  assert.match(ours.err, /1\. Turn the Firebase Rules API on \(gcloud services enable firebaserules\.googleapis\.com --project acme-\d+\), or ask someone who may, wait a minute, and run again\./);
  assert.doesNotMatch(ours.err, /--database phd-engineer/, "another database is read through the same API, so it is no way out");
  assert.equal(ours.seen.length, 6, "asked once, then again after each of five waits");
  assert.match(ours.out, /the Firebase Rules API was just turned on and does not answer yet; asking again in 0s/);
  nothingWritten(ours);
});

// ── the way around the check takes exactly 1 ─────────────────────────────────────────────────

test("PHD_ACCEPT_EXISTING_RULES turns the check off only when it is 1", async () => {
  const values = ["0", "false", "no", "yes", "true", " 1", "1 "];
  const results = await Promise.all(values.map((v) => deploy(["provision"], { state: EXISTING, rules: published(OPEN), env: { PHD_ACCEPT_EXISTING_RULES: v } })));
  results.forEach((r, i) => {
    assert.equal(r.code, 1, `PHD_ACCEPT_EXISTING_RULES=${JSON.stringify(values[i])} skipped the check`);
    assert.equal(r.seen.length, 2);
    assert.ok(r.out.includes(`PHD_ACCEPT_EXISTING_RULES is "${values[i]}", not 1, so the security rules are checked.`), r.out);
    nothingWritten(r);
  });
  const one = await deploy(["provision"], { state: EXISTING, rules: published(OPEN), env: { PHD_ACCEPT_EXISTING_RULES: "1" } });
  assert.equal(one.code, 0, one.err);
  assert.equal(one.seen.length, 0);
  assert.match(one.err, /not checked \(--accept-existing-rules\)/);
});

// ── the service uses the database this run checked ───────────────────────────────────────────

test("a run that uses (default) takes away a PHD_FIRESTORE_DATABASE an earlier run left on the service", async () => {
  const [configure, release, named] = await Promise.all([
    deploy(["configure"], { state: EXISTING }),
    deploy(["release"], { state: EXISTING }),
    deploy(["configure", "--database", "team-db"], { state: { databases: { "team-db": "FIRESTORE_NATIVE" }, bucket: OWN_BUCKET } }),
  ]);
  for (const r of [configure, release, named]) assert.equal(r.code, 0, r.err);
  for (const s of [settingsOf(configure), settingsOf(release, "run deploy")]) {
    assert.equal(s.removeEnv, "PHD_FIRESTORE_DATABASE");
    // >>> Changed in round three: one read from Secret Manager is taken away too.
    assert.equal(s.removeSecrets, "PHD_FIRESTORE_DATABASE");
    assert.doesNotMatch(s.env, /PHD_FIRESTORE_DATABASE/);
    assert.doesNotMatch(s.secrets, /PHD_FIRESTORE_DATABASE/);
  }
  assert.match(settingsOf(named).env, /@@PHD_FIRESTORE_DATABASE=team-db(@@|$)/);
  assert.equal(settingsOf(named).removeEnv, undefined);
  assert.equal(settingsOf(named).removeSecrets, undefined);
});

// ── memory and requests at a time ────────────────────────────────────────────────────────────

test("--concurrency sets how many requests one instance takes (default 40 at 1Gi) and is shown before anything changes", async () => {
  const [plain, flag, env] = await Promise.all([
    deploy(["configure"], { state: EXISTING }),
    deploy(["configure", "--concurrency", "12", "--memory", "2Gi"], { state: EXISTING }),
    deploy(["release"], { state: EXISTING, env: { PHD_CONCURRENCY: "25" } }),
  ]);
  for (const r of [plain, flag, env]) assert.equal(r.code, 0, r.err);
  assert.equal(settingsOf(plain).value("--concurrency"), "40");
  assert.equal(settingsOf(plain).value("--memory"), "1Gi");
  assert.equal(settingsOf(flag).value("--concurrency"), "12");
  assert.equal(settingsOf(flag).value("--memory"), "2Gi");
  assert.equal(settingsOf(env, "run deploy").value("--concurrency"), "25");

  const bad = ["0", "abc", "1001", "-5", "", "4 0", "08"];
  const refused = await Promise.all(bad.map((v) => deploy(["configure", "--concurrency", v], { state: EXISTING })));
  refused.forEach((r, i) => {
    assert.equal(r.code, 2, JSON.stringify(bad[i]));
    assert.ok(r.err.includes(`--concurrency takes a whole number from 1 to 1000, not '${bad[i]}'.`), r.err);
    assert.equal(r.calls.length, 0, "stopped before any gcloud call");
  });

  // Not a terminal and no --yes: the plan is printed, then nothing changes.
  const [shown, shownBig] = await Promise.all([deploy([]), deploy(["--concurrency", "12", "--memory", "2Gi"])]);
  assert.match(shown.out, /Scale {8}0 to 3 instances, 1Gi and 1 CPU each, at most 40 requests at a time on each/);
  assert.match(shownBig.out, /2Gi and 1 CPU each, at most 12 requests at a time on each/);
  for (const r of [shown, shownBig]) assert.equal(called(r, "services enable").length, 0);

  const help = await deploy(["--help"]);
  assert.equal(help.code, 0);
  assert.match(help.out, /--concurrency N {10}requests one instance serves at a time \(default 40\)/);

  // The Cloud Run button's first revision gets the same numbers.
  const button = JSON.parse(readFileSync(path.join(root, "app.json"), "utf8")) as { options: Record<string, unknown> };
  assert.equal(button.options.concurrency, 40);
  assert.equal(button.options.memory, "1Gi");
});

// ── round three: an API this run has just turned on, the bucket on a lone step, the rules reader ──

const describes = (r: Run) => called(r, "firestore databases describe").length;

test("right after step 1 turns the Firestore API on, a describe that still says 'off' is asked again, not taken as a stop", async () => {
  // The early look at (default) (before step 1), then two answers of "off" while Google spreads the change, then NOT_FOUND.
  const [lag, never] = await Promise.all([
    deploy(["provision"], { state: { firestoreApiOff: true, firestoreApiLag: 2 } }),
    deploy(["provision"], { state: { firestoreApiOff: true, firestoreApiLag: 99 } }),
  ]);
  assert.equal(lag.code, 0, lag.err);
  assert.equal(created(lag), 1);
  assert.equal(describes(lag), 4);
  assert.match(lag.out, /the Firestore API was just turned on and does not answer yet; asking again in 0s/);
  // Still "off" after five waits: stop, as for any other "could not tell".
  assert.equal(never.code, 1);
  assert.match(never.err, /Could not tell whether Firestore database "\(default\)" exists \(.*Cloud Firestore API has not been used in project/);
  assert.equal(describes(never), 1 + 6);
  assert.equal(created(never), 0);
  nothingWritten(never);
  // A step run on its own has not turned anything on, so there is nothing to wait for.
  const lone = await deploy(["configure"], { state: { ...EXISTING, firestoreApiOff: true } });
  assert.equal(lone.code, 1);
  assert.equal(describes(lone), 2, "the early look at (default), then the step's own, once each");
  assert.doesNotMatch(lone.out, /asking again/);
});

test("the Rules API answering 'off' just after it was turned on is asked again, so rules published before are still found", async () => {
  const OPEN = wrap("allow read, write: if request.auth != null;");
  const [existing, fresh] = await Promise.all([
    deploy(["provision"], { state: { ...EXISTING, rulesApiOff: true, rulesApiLag: 2 }, rules: published(OPEN) }),
    deploy(["provision"], { state: { rulesApiOff: true, rulesApiLag: 1 }, rules: published(OPEN) }),
  ]);
  assert.equal(existing.code, 1, existing.out);
  assert.match(existing.err, /Database "\(default\)" already has Firebase security rules that can let web and mobile apps read or write it directly \(line 5: /);
  assert.deepEqual(existing.seen.map((s) => s.url.split("/").slice(-1)[0]), ["cloud.firestore", "cloud.firestore", "cloud.firestore", "rs-1"]);
  assert.equal(fresh.code, 1, fresh.out);
  assert.match(fresh.err, /Database "\(default\)" does not exist yet, but Firebase security rules are published under its id/);
  for (const r of [existing, fresh]) { assert.equal(created(r), 0); nothingWritten(r); noLeak(r); }
});

test("a step run on its own turns the Rules API on when it is off, instead of reading 'off' as 'no rules'", async () => {
  const r = await deploy(["configure"], { state: { ...EXISTING, rulesApiOff: true }, rules: published(wrap("allow read, write: if true;")) });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /the Firebase Rules API is off in this project; turning it on \(the deploy only reads it\)/);
  assert.equal(called(r, "services enable").length, 1);
  assert.deepEqual(called(r, "services enable")[0].filter((a) => a.endsWith(".googleapis.com")), ["firebaserules.googleapis.com"]);
  assert.match(r.err, /already has Firebase security rules/);
  assert.equal(called(r, "run services update").length, 0);
  // Nothing published: it goes on once the API answers.
  const none = await deploy(["configure"], { state: { ...EXISTING, rulesApiOff: true } });
  assert.equal(none.code, 0, none.err);
  assert.match(none.out, /web and mobile apps cannot reach database "\(default\)": no security rules are published for it/);
});

test("an organization policy that keeps the Rules API off does not stop step 1; the rules check stops with a plain way forward", async () => {
  const policy = { rulesApiOff: true, rulesApiEnableFails: true };
  const [full, lone, accepted] = await Promise.all([
    deploy(["provision"], { state: policy }),
    deploy(["configure"], { state: { ...EXISTING, ...policy } }),
    deploy(["provision", "--accept-existing-rules"], { state: policy }),
  ]);
  assert.equal(full.code, 1);
  assert.match(full.out, /1\/7 {2}Google Cloud APIs\n {2}✓ enabled/);
  assert.match(full.err, /Could not turn on the Firebase Rules API \(ERROR: \(gcloud\.services\.enable\) FAILED_PRECONDITION: Constraint constraints\/gcp\.restrictServiceUsage violated/);
  assert.doesNotMatch(full.err, /Is billing enabled/);
  for (const r of [full, lone]) {
    assert.equal(r.code, 1);
    assert.match(r.err, /The Firebase Rules API is off in this project and could not be turned on \(ERROR: \(gcloud\.services\.enable\) FAILED_PRECONDITION: /);
    assert.match(r.err, /1\. Turn the Firebase Rules API on \(gcloud services enable firebaserules\.googleapis\.com --project acme-\d+\), or ask someone who may/);
    assert.match(r.err, /2\. Once you have checked .* run again with --accept-existing-rules\./);
    assert.equal(created(r), 0);
    nothingWritten(r);
  }
  assert.equal(called(full, "services enable", "firebaserules.googleapis.com").length, 1, "step 2 does not ask again after step 1 was refused");
  // Checked by hand and accepted: the deploy goes on.
  assert.equal(accepted.code, 0, accepted.err);
  assert.equal(created(accepted), 1);
});

test("configure, release and finish run on their own check the bucket before pointing the service at it", async () => {
  const foreign = { name: "b", projectNumber: "999999999999", iamConfiguration: { uniformBucketLevelAccess: { enabled: false }, publicAccessPrevention: "inherited" } };
  const steps = ["configure", "release", "finish"];
  const [taken, missing] = await Promise.all([
    Promise.all(steps.map((s) => deploy([s], { state: { ...EXISTING, bucket: foreign } }))),
    Promise.all(steps.map((s) => deploy([s], { state: { ...EXISTING, bucket: null } }))),
  ]);
  taken.forEach((r, i) => {
    assert.equal(r.code, 1, steps[i]);
    assert.match(r.err, /gs:\/\/acme-\d+-phd-files cannot hold the app's files:\n.*belongs to another Google Cloud project/, steps[i]);
    assert.match(r.err, /does not prevent public access/);
  });
  missing.forEach((r, i) => {
    assert.equal(r.code, 1, steps[i]);
    assert.match(r.err, /Could not read the settings of gs:\/\/acme-\d+-phd-files\. If it does not exist yet, run the whole deploy \(\.\/deploy\/deploy\.sh\), or \.\/deploy\/deploy\.sh provision, first\. Check that you can see it: gcloud storage buckets describe/, steps[i]);
  });
  for (const r of [...taken, ...missing]) {
    assert.equal(called(r, "run services update").length + called(r, "run deploy").length, 0, "the service was pointed at a bucket nobody checked");
    nothingWritten(r);
  }
  // The project's own private bucket: one look, then the service is updated.
  const own = await deploy(["configure"], { state: EXISTING });
  assert.equal(own.code, 0, own.err);
  assert.equal(called(own, "storage buckets describe", "--raw").length, 1);
  assert.equal(called(own, "run services update").length, 1);
});

test("the rules reader does not read a raw or triple-quoted string as longer than it is", async () => {
  // Read the old way, each string runs on past its end and hides the open rule after it.
  const open = [
    "service cloud.firestore {\n  function f() { return r'\\'; }\n  match /databases/{database}/documents {\n    match /{document=**} { allow read, write: if true; } // '\n  }\n}\n",
    "service cloud.firestore {\n  function g() { return '''it's'''; }\n  match /databases/{database}/documents {\n    match /{document=**} { allow read, write: if true; } // '\n  }\n}\n",
  ];
  const opened = await Promise.all(open.map((s) => deploy(["provision"], { state: EXISTING, rules: published(s) })));
  opened.forEach((r, i) => {
    assert.equal(r.code, 1, `case ${i}: ${r.out}`);
    assert.match(r.err, /already has Firebase security rules .* \(line 4: match \/\{document=\*\*\} \{ allow read, write: if true; \} \/\/ '\)/, `case ${i}`);
    nothingWritten(r);
  });
  // Text inside such strings is still not a rule.
  const closed = await deploy(["provision"], { state: EXISTING, rules: published(
    "service cloud.firestore {\n  function f() { return r'allow read: if true; \\' + '''allow write: if true; it's''' + \"it\\\"s allow get;\"; }\n  match /databases/{database}/documents {\n    match /{document=**} { allow read, write: if false; }\n  }\n}\n") });
  assert.equal(closed.code, 0, closed.err);
  assert.match(closed.out, /the published rules allow nothing/);
});
