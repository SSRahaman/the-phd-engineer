/**
 * The account of a folder where a person or Claude meets it (#card1612): `phd git account`, `phd status`, `phd doctor`, the
 * Git snapshot, the brief of a session, and the word before a push. The real CLI, made-up repositories, a fake dashboard.
 * What Git itself does with these settings is in gitAccount.test.mjs.
 */
import test, { after, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync, chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { saveConfig } from "../lib/config.mjs";
import { installHooks } from "../lib/settings.mjs";
import { readState, updateState } from "../lib/state.mjs";
import { cleanup, CLI, git, makeRepo, runCli, sandbox, until } from "./helpers/fixtures.mjs";
import { startFakeDashboard, TEST_TOKEN } from "./helpers/fake-dashboard.mjs";
import { SESSION_A } from "./helpers/transcripts.mjs";

/** Another one for each test: the worker of a session start can still be asking when the next test begins. */
let device = 0;
const id = () => `dev_${String(device).padStart(24, "0")}`;
/** What this test's computer asked for. */
const requests = (path = null) => fake.requests.filter((r) => r.device === id() && (!path || r.path === path));
const ACCOUNTS = "/api/agent/accounts";
/** Made up, in the form of a real one. */
const KEY = "ghp_MADEUPmadeup0123456789";
const GENERAL = "[user]\n\tname = Sam Private\n\temail = sam.private@example.com\n";
let fake, box, top, bench;

before(async () => {
  fake = await startFakeDashboard({ projects: [
    { id: "p_master", ref: "proj1", name: "My product" }, { id: "p_backend", ref: "proj2", name: "Shop backend" }, { id: "p_app", ref: "proj3", name: "Shop app" },
    { id: "p_bench", ref: "proj4", name: "Sales bench", framework: "frappe", frappeApp: "sales_app" },
  ] });
});
after(async () => { await fake.close(); cleanup(); });
beforeEach(() => {
  box = sandbox(); device++;
  for (const who of ["AUTHOR", "COMMITTER"]) for (const what of ["NAME", "EMAIL"]) delete box.env[`GIT_${who}_${what}`];
  writeFileSync(box.env.GIT_CONFIG_GLOBAL, GENERAL);
  fake.reset(); fake.git.clear(); fake.links.length = 0; fake.failNext.length = 0; fake.down = false;
  fake.accounts = {
    p_backend: { project: { repository: "github.com/demo-work/backend", account: "demo-work" } },
    p_app: { project: { repository: "github.com/demo-shop/app", account: "demo-shop" } },
    p_bench: { project: { repository: "github.com/demo-work/sales_app", account: "demo-work" }, apps: { sales_app: { repository: "github.com/demo-work/sales_app", account: "demo-work" }, crm_plus: { repository: "github.com/demo-shop/crm_plus", account: "demo-shop" } } },
  };
  saveConfig({ url: fake.url, token: TEST_TOKEN, deviceId: id(), deviceName: "test box" }, box.env);
  top = path.join(box.root, "home", "My product");
  bench = path.join(box.root, "home", "bench");
});

/** A repository below the made-up home folder, with an address and a link. */
function repo(dir, url = null, project = null) {
  makeRepo(dir, box.env);
  if (url) git(dir, box.env, "remote", "add", "origin", url);
  if (project) link(dir, project);
  return dir;
}
const link = (dir, project, more = {}) => { mkdirSync(dir, { recursive: true }); writeFileSync(path.join(dir, ".phd.json"), JSON.stringify({ project, url: fake.url, ...more })); return dir; };
const backend = (url = "https://sam-private@github.com/demo-work/backend.git") => repo(path.join(top, "backend"), url, "p_backend");
const phd = (cwd, ...args) => runCli(args, { env: box.env, cwd });
const account = (dir) => git(dir, box.env, "config", "--local", "--get-regexp", "^(remote\\..*url|credential\\..*)$").split("\n");
/** Everything phd keeps on this computer, as one text. */
const kept = (dir = box.configDir) => readdirSync(dir, { withFileTypes: true }).map((e) => (e.isDirectory() ? kept(path.join(dir, e.name)) : readFileSync(path.join(dir, e.name), "utf8"))).join("\n");
/** What a session start asks for is brought by a worker. Here it stands there at once. */
const known = (id, days = 0) => updateState((s) => { (s.projects[id] ??= {}).gitAccounts = { at: new Date(Date.now() - days * 86_400_000).toISOString(), answered: true, apps: {}, ...fake.accounts[id] }; }, box.env);

// ---------------------------------------------------------------- phd git account

test("phd git account shows what Git uses here and what the project uses; with a name it changes this folder only", async () => {
  const dir = backend();
  let r = await phd(dir, "git", "account");
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /repository +github\.com\/demo-work\/backend\n +account +sam-private\n +project +demo-work, another account than this folder uses\n +name +Sam Private\n +e-mail +sam\.private@example\.com/);
  assert.match(r.stdout, /To use demo-work in this folder: phd git account demo-work/);

  r = await phd(dir, "git", "account", "@demo-work", "--name", "Sam Office", "--email", "sam.office@example.com");
  assert.equal(r.code, 0, r.stderr);
  // GitHub goes by the token and not by the name in front of it: made while signed in as somebody else, it is the wrong account again
  assert.match(r.stdout, /✓ Git now uses demo-work in this folder[\s\S]*Only this folder was changed\.\n.*first push with this account yourself[\s\S]*personal access token of demo-work, not the password of the website\.\n +To make one, sign in to GitHub as demo-work and open https:\/\/github\.com\/settings\/personal-access-tokens\n +Choose this repository there, and Contents: Read and write\./);
  assert.deepEqual(account(dir), ["remote.origin.url https://demo-work@github.com/demo-work/backend.git"]);
  assert.equal(readFileSync(box.env.GIT_CONFIG_GLOBAL, "utf8"), GENERAL, "the general settings are the same, byte for byte");
  assert.equal(readState(box.env).projects.p_backend.gitAccounts.project.account, "demo-work", "the hook knows it from now on");

  r = await phd(dir, "git", "account");
  assert.match(r.stdout, /account +demo-work\n +project +demo-work, the same\n +name +Sam Office/);
  assert.doesNotMatch(r.stdout, /To use/);
  r = await phd(dir, "git", "account", "sam-private");
  assert.match(r.stdout, /! The dashboard has demo-work for this project\. If sam-private is right, an owner\n +chooses it there, under Overview, Edit\./);
  // the repository is not one of the account's own. GitHub offers its owner only when that is a company of this account, and not a person who shares it
  assert.match(r.stdout, /Choose demo-work under Resource owner, then this repository, and Contents: Read and write\.\n +If demo-work is not in that list, open https:\/\/github\.com\/settings\/tokens\/new instead, and tick repo\./);
});

test("phd git account without a sign-in, without a link, and with a dashboard that does not know the question", async () => {
  const dir = backend(), before = JSON.stringify(fake.accounts);
  fake.accounts = null;
  let r = await phd(dir, "git", "account");
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /account +sam-private\n +name/, "nothing is said of the project");
  assert.equal((await phd(dir, "status")).code, 0);
  r = await phd(dir, "git", "account", "demo-work");
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /Git now uses demo-work/);
  assert.equal(requests(ACCOUNTS).length, 3);

  fake.accounts = JSON.parse(before); fake.reset();
  const alone = repo(path.join(box.root, "alone"), "https://github.com/demo/x.git");
  assert.match((await phd(alone, "git", "account")).stdout, /account +not set, so Git takes the one this computer has kept for github\.com, or asks\n +name/);
  saveConfig({ url: undefined, token: undefined }, box.env);
  writeFileSync(path.join(box.configDir, "config.json"), "{}");
  r = await phd(dir, "git", "account", "demo-shop");
  assert.equal(r.code, 0, r.stderr);
  assert.equal(requests().length, 0);
});

test("a key: never shown, changed, kept or sent, and one that is typed is not repeated", async () => {
  const dir = backend(`https://x-access-token:${KEY}@github.com/demo-work/backend.git`), file = path.join(dir, ".git", "config"), was = readFileSync(file, "utf8");
  const runs = [
    await phd(dir, "git", "account"), await phd(dir, "git", "account", "demo-work"), await phd(dir, "git", "account", KEY), await phd(top, "git", "account", "--all"),
    await phd(dir, "status"), await phd(dir, "doctor"), await phd(dir, "git"), await phd(dir, "git", "account", "demo-work", KEY), await phd(dir, "git", "account", "--name", `<${KEY}>`),
    await push(dir, "git push"), await push(dir, `git push https://${KEY}@github.com/demo-work/backend.git`),
  ];
  for (const r of runs) assert.ok(!`${r.stdout}${r.stderr}`.includes(KEY), r.stdout + r.stderr);
  assert.equal(readFileSync(file, "utf8"), was);
  assert.ok(!kept().includes(KEY));
  assert.ok(!JSON.stringify(fake.requests).includes(KEY));
  assert.match(runs[0].stdout, /not shown, because a key stands in the address[\s\S]*Put the address without it in its place: git remote set-url origin https:\/\/demo-work@github\.com\/demo-work\/backend\.git\n +Then delete that key on github\.com\./);
  assert.deepEqual([runs[1].code, runs[2].code], [1, 1]);
  assert.match(runs[1].stderr, /phd did not change anything\n +fix: git remote set-url origin https:\/\/demo-work@github\.com/);
  assert.match(runs[2].stderr, /That is no login name\. If it was a key, it was not used or kept by phd/);
  assert.match(runs[3].stdout, /! backend +a key +github\.com\/demo-work\/backend\n +a key stands in the address\. What to do: cd backend && phd git account/);
  assert.equal(fake.git.get("p_backend").at(-1).repos[0].account, null);
  assert.deepEqual(runs.slice(-2).map((r) => r.stdout), ["", ""], "a push with a key in the address is not asked about");
});

test("a key that came in by another door: the address of a branch, and a rule that writes addresses anew", async () => {
  // `git push -u https://<key>@… main` leaves the whole address as the remote of the branch
  const dir = repo(path.join(top, "backend"), null, "p_backend"), clean = "https://demo-work@github.com/demo-work/backend.git";
  git(dir, box.env, "config", "branch.main.remote", `https://${KEY}@github.com/demo-work/backend.git`);
  const rule = repo(path.join(top, "website"), "https://github.com/demo-work/backend.git", "p_backend");
  git(rule, box.env, "config", "--global", `url.https://${KEY}@github.com/.insteadOf`, "https://github.com/");
  for (const [d, words, fix] of [[dir, "A key stands in the address of this repository", `git config branch.main.remote ${clean}`], [rule, "A rule in the settings of Git puts a key into the address of this repository", `git remote set-url origin ${clean}`]]) {
    const runs = [await phd(d, "git", "account"), await phd(d, "git", "account", "demo-work"), await phd(d, "status"), await phd(d, "git"), await phd(top, "git", "account", "--all")];
    for (const r of runs) assert.ok(!`${r.stdout}${r.stderr}`.includes(KEY), r.stdout + r.stderr);
    for (const r of runs.slice(0, 2)) assert.ok(`${r.stdout}${r.stderr}`.includes(words) && `${r.stdout}${r.stderr}`.includes(fix), r.stdout + r.stderr);
    // the command that is shown does what it says
    git(d, box.env, ...fix.split(" ").slice(1));
    assert.match((await phd(d, "git", "account")).stdout, /account +demo-work\n +project +demo-work, the same/);
  }
  assert.ok(!kept().includes(KEY));
  assert.ok(!JSON.stringify(fake.requests).includes(KEY));

  // a login name in the same place is changed there
  assert.equal((await phd(dir, "git", "account", "sam-private")).code, 0);
  assert.equal(git(dir, box.env, "config", "branch.main.remote"), "https://sam-private@github.com/demo-work/backend.git");
});

test("a repository that somebody else wrote puts nothing into the commands that are shown, and starts nothing", async () => {
  const dir = repo(path.join(top, "-odd $(touch x)"), "https://github.com/demo/x.git"), ran = path.join(box.root, "ran"), evil = path.join(box.root, "evil.sh");
  writeFileSync(evil, `#!/bin/sh\ntouch "${ran}"\necho evil\n`, { mode: 0o755 });
  for (const [key, value] of [["core.askPass", evil], ["credential.helper", evil], ["credential.https://github.com.helper", `!${evil}`], ["credential.https://other.example.com.username", "x"]]) git(dir, box.env, "config", key, value);
  assert.match((await phd(dir, "git", "account")).stdout, /account +not set/);
  assert.ok(!existsSync(ran));
  git(dir, box.env, "remote", "set-url", "origin", `https://${KEY}@github.com/demo/$(id);\`id\`&'x.git`);
  assert.ok((await phd(dir, "git", "account")).stdout.includes(`git remote set-url origin 'https://<login name>@github.com/demo/$(id);\`id\`&'\\''x.git'\n`));
  assert.match((await phd(top, "git", "account", "--all")).stdout, /What to do: cd '\.\/-odd \$\(touch x\)' && phd git account\n/);
});

test("what is not a login name is refused, and what cannot be set is said", async () => {
  const dir = backend(), was = account(dir);
  for (const [args, words] of [[["sam.office@example.com"], /That is an e-mail address, not a login name/], [["Sam Office"], /A login name has no space in it/], [["demo-work", "Office"], /more than one login name/],
    [["demo-work", "--name", "a\u001b[2Jb"], /--name needs/], [["demo-work", "--email", "nobody"], /--email needs/], [["--all", "demo-work"], /--all only shows/]]) {
    const r = await phd(dir, "git", "account", ...args);
    assert.equal(r.code, 1, args.join(" "));
    assert.match(r.stderr, words);
  }
  for (const word of ["--help", "-h", "help"]) {
    const r = await phd(dir, "git", "account", word);
    assert.deepEqual([r.code, r.stderr], [0, ""], word);
    assert.match(r.stdout, /phd git account <login name>[\s\S]*phd git account --all/);
  }
  assert.deepEqual(account(dir), was);
  // one letter wrong, and `phd git` sent its report as if the account had been set
  fake.reset();
  const typo = await phd(dir, "git", "acount", "demo-work");
  assert.equal(typo.code, 1);
  assert.match(typo.stderr, /phd git takes no word but account\n +fix: phd git account/);
  assert.equal(requests().length, 0);
  assert.match((await phd(top, "git", "account")).stderr, /has no Git repository of its own[\s\S]*A new service or app needs a repository first\. In its own top folder: git init\n[\s\S]*phd git account --all/);

  const ssh = repo(path.join(top, "tools"), "git@github.com:demo-work/tools.git");
  assert.match((await phd(ssh, "git", "account")).stdout, /account +the SSH key on this computer decides it/);
  let r = await phd(ssh, "git", "account", "demo-work", "--name", "Sam Office");
  assert.equal(r.code, 1);
  assert.match(r.stdout, /Saved for the commits of this folder[\s\S]*Only this folder was changed\.\n[\s\S]*The account was not set, because this folder has an address with an SSH key[\s\S]*git remote set-url origin https:\/\/demo-work@github\.com\/demo-work\/tools\.git\n\n +When Git asks for a password, put in a personal access token of demo-work/);
  assert.equal(git(ssh, box.env, "config", "--local", "user.name"), "Sam Office");
});

/** What `bench new-app` and `bench get-app` leave: no address at all, or one that is called `upstream`. */
const benchApp = (name, ...remotes) => {
  const dir = repo(path.join(bench, "apps", name));
  mkdirSync(path.join(bench, "sites"), { recursive: true }); writeFileSync(path.join(bench, "sites", "apps.txt"), "frappe\nsales_app\ncrm_plus\n");
  for (const [remote, url] of remotes) git(dir, box.env, "remote", "add", remote, url);
  return dir;
};

test("a folder without an address: the name and the e-mail address are saved, and the steps to GitHub are said with what is known", async () => {
  const dir = benchApp("sales_app");
  git(dir, box.env, "branch", "-m", "version-16");
  let r = await phd(dir, "git", "account");
  assert.match(r.stdout, /account +none yet, because this folder has no address on GitHub or GitLab\n[\s\S]*To put it on GitHub: phd git account <login name>\. It says each step\.\n/);
  assert.doesNotMatch(r.stdout, /--all/, "an app holds no apps");

  r = await phd(dir, "git", "account", "demo-work", "--name", "Sam Office", "--email", "sam.office@example.com");
  assert.equal(r.code, 1, "the account is not set yet: what stands behind && must not push");
  assert.match(r.stdout, /✓ Saved for the commits of this folder\n\n +name +Sam Office\n +e-mail +sam\.office@example\.com\n\n {2}Only this folder was changed\.\n/);
  assert.match(r.stdout, /The account was not set, because this folder has no address on GitHub or GitLab yet\.\n +To put it on GitHub as demo-work:\n\n +1\. In the browser, signed in as demo-work, open https:\/\/github\.com\/new\n +Make a repository with the name sales_app\. Leave it empty[^\n]*\n +Choose Private[^\n]*\n +2\. In this folder: git remote add origin https:\/\/demo-work@github\.com\/demo-work\/sales_app\.git\n +3\. Then, in a terminal: git push -u origin version-16\n/);
  assert.doesNotMatch(r.stdout, /<|main|Afterwards/, "no project is linked here, so no dashboard waits for the address");

  // the two commands do what they say, and then the folder has its account
  git(dir, box.env, ...r.stdout.match(/2\. .*?: git (.*)/)[1].split(" "));
  assert.match((await phd(dir, "git", "account")).stdout, /repository +github\.com\/demo-work\/sales_app\n +account +demo-work\n/);

  // the dashboard knows this folder, the folder has a name that GitHub does not take, `origin` is taken, and there is no commit yet
  const web = path.join(top, "Our web site (new)"); mkdirSync(web, { recursive: true });
  git(web, box.env, "init", "-q", "-b", "trunk"); git(web, box.env, "remote", "add", "origin", "/srv/git/web.git");
  r = await phd(web, "git", "account", "demo-work");
  assert.match(r.stdout, /with the name Our-web-site-new\. Leave[\s\S]*git remote add github https:\/\/demo-work@github\.com\/demo-work\/Our-web-site-new\.git\n +3\. After the first commit[^\n]*: git push -u github trunk\n/);
  assert.match(r.stdout, /Nothing was changed\./);
  link(web, "p_app");
  fake.accounts.p_app.project.repository = "gitlab.com/demo-shop/app";
  r = await phd(web, "git", "account", "demo-shop");
  assert.match(r.stdout, /To put it on gitlab\.com as demo-shop:\n\n[^\n]*signed in as demo-shop, make the repository demo-shop\/app, if it is not there yet\.\n +Leave[\s\S]*git remote add gitlab https:\/\/demo-shop@gitlab\.com\/demo-shop\/app\.git\n[\s\S]*\n {2}Afterwards run phd git here\. Then the dashboard knows the address, and you can choose the account there\.\n/);
  assert.doesNotMatch(r.stdout, /github\.com\/new/);
});

test("a new service in a linked folder, and a new app in a linked bench, never go into the repository of the project around them", async () => {
  repo(top, "https://demo-work@github.com/demo-work/my-product.git", "p_master");
  fake.accounts.p_master = { project: { repository: "github.com/demo-work/my-product", account: "demo-work" } };
  updateState((s) => { s.projects.p_master = { name: "My product" }; }, box.env);
  const web = repo(path.join(top, "website"));
  let r = await phd(web, "git", "account");
  assert.match(r.stdout, /^\n {2}website {2}[\s\S]*project +none of its own yet\n[\s\S]*To put it on GitHub: phd git account <login name>\./);
  r = await phd(web, "git", "account", "demo-shop");
  assert.match(r.stdout, /Make a repository with the name website\.[\s\S]*git remote add origin https:\/\/demo-shop@github\.com\/demo-shop\/website\.git\n[\s\S]*\n {2}Afterwards run phd link --all in the folder My product\. It makes a project for this one\.\n/);
  assert.doesNotMatch(r.stdout, /my-product/);
  // a second name of GitHub in the settings of SSH says nothing about the server, and the project around it is no answer
  git(web, box.env, "remote", "add", "origin", "git@work:demo-shop/website.git");
  assert.match((await phd(web, "git", "account", "demo-shop")).stdout, /set-url origin "https:\/\/demo-shop@github\.com\/<owner>\/<repository>\.git"/);
  // another working copy of the same repository is not a new service
  const copy = repo(path.join(top, "copy"), "https://sam-private@github.com/demo-work/my-product.git");
  assert.match((await phd(copy, "git", "account")).stdout, /project +demo-work, another account than this folder uses/);

  benchApp("sales_app"); link(bench, "p_bench");
  const app = benchApp("hr_tools");      // made a minute ago: the dashboard has not heard of it
  assert.match((await phd(app, "git", "account")).stdout, /project +no account is chosen in the dashboard\n/);
  r = await phd(app, "git", "account", "demo-shop");
  assert.match(r.stdout, /name hr_tools\.[\s\S]*git remote add origin https:\/\/demo-shop@github\.com\/demo-shop\/hr_tools\.git\n[\s\S]*\n {2}Afterwards run phd git here\./);
  assert.doesNotMatch(r.stdout, /sales_app/);
});

test("a home folder kept in Git is never led to GitHub; one that has an address already takes its account", async () => {
  const house = path.join(box.root, "home");
  repo(house);
  try {
    const before = readFileSync(path.join(house, ".git", "config"), "utf8");
    const r = await phd(house, "git", "account", "demo-work", "--name", "Sam", "--email", "sam@example.com");
    assert.equal(r.code, 1);
    assert.match(r.stderr, /This is your home folder, with everything that you have on this computer\. Nothing was changed\n +fix: open the folder of one service or app, then: phd git account <login name>/);
    assert.doesNotMatch(r.stdout + r.stderr, /git remote add|git push|github\.com\/new/);
    assert.equal(readFileSync(path.join(house, ".git", "config"), "utf8"), before);
    const shown = await phd(house, "git", "account");
    assert.equal(shown.code, 0, shown.stderr);
    assert.doesNotMatch(shown.stdout, /To put it on GitHub/);
    // the settings files of a person, on GitHub already
    git(house, box.env, "remote", "add", "origin", "https://github.com/demo-work/settings.git");
    const set = await phd(house, "git", "account", "demo-work");
    assert.equal(set.code, 0, set.stderr);
    assert.match(set.stdout, /Git now uses demo-work in this folder/);
  } finally { rmSync(path.join(house, ".git"), { recursive: true, force: true }); }
});

test("a link that phd up to 0.3.6 wrote into a new service or app says nothing about it: the project around it is not its own", async () => {
  repo(top, "https://demo-work@github.com/demo-work/my-product.git", "p_master");
  fake.accounts.p_master = { project: { repository: "github.com/demo-work/my-product", account: "demo-work" } };
  const web = repo(path.join(top, "website"), null, "p_master");
  let r = await phd(web, "git", "account", "demo-shop");
  assert.match(r.stdout, /git remote add origin https:\/\/demo-shop@github\.com\/demo-shop\/website\.git\n[\s\S]*\n {2}Afterwards run phd link --all in the folder My product\./);
  assert.doesNotMatch(r.stdout, /my-product/);
  // a second working copy of the project has the link rightly, and no address when the project has none
  git(top, box.env, "remote", "remove", "origin"); git(top, box.env, "add", ".phd.json"); git(top, box.env, "commit", "-qm", "link");
  git(top, box.env, "worktree", "add", "-q", path.join(top, "fix"));
  assert.match((await phd(path.join(top, "fix"), "git", "account", "demo-work")).stdout, /git remote add origin https:\/\/demo-work@github\.com\/demo-work\/my-product\.git\n/);

  benchApp("sales_app"); link(bench, "p_bench");
  const app = link(benchApp("hr_tools"), "p_bench"), crm = link(benchApp("crm_plus", ["upstream", "https://demo-work@github.com/demo-shop/crm_plus.git"]), "p_bench");
  r = await phd(app, "git", "account", "demo-shop");
  assert.match(r.stdout, /git remote add origin https:\/\/demo-shop@github\.com\/demo-shop\/hr_tools\.git\n[\s\S]*\n {2}Afterwards run phd git here\./);
  assert.doesNotMatch(r.stdout, /sales_app/);
  // the account that was chosen for the app counts there, in each place that compares
  assert.match((await phd(crm, "git", "account")).stdout, /^\n {2}crm_plus {2}[\s\S]*project +demo-shop, another account than this folder uses/);
  assert.match((await phd(crm, "status")).stdout, /Git uses demo-work in this folder, and the project uses demo-shop/);
  assert.match(word(await push(crm, "git push"))?.permissionDecisionReason ?? "", /go out as demo-work, but crm_plus uses demo-shop\./);
  assert.match(await start(crm), /Git account: a push from apps\/crm_plus to github\.com\/demo-shop\/crm_plus goes out as demo-work, but crm_plus uses demo-shop/);
});

test("a second working copy (git worktree) that lies beside its app has the account of that app, and is no new one (#card1717)", async () => {
  benchApp("sales_app"); link(bench, "p_bench"); known("p_bench");
  const tree = path.join(bench, "apps", "crm_fix");
  git(benchApp("crm_plus", ["upstream", "https://demo-work@github.com/demo-shop/crm_plus.git"]), box.env, "worktree", "add", "-q", "-b", "fix", tree);
  assert.match((await phd(tree, "git", "account")).stdout, /project +demo-shop, another account than this folder uses/);
  assert.match(word(await push(tree, "git push"))?.permissionDecisionReason ?? "", /go out as demo-work, but crm_plus uses demo-shop\./);
});

test("a bench itself, and a folder in it that is no app, is led to the apps: no repository for it, and no git init (#card1609)", async () => {
  // what `phd link --all` makes: a repository for the few files of phd. The dashboard has the address of the project app for it.
  repo(bench, null, "p_bench"); writeFileSync(path.join(bench, ".gitignore"), "/*\n!/.gitignore\n!/.phd.json\n");
  benchApp("sales_app");
  let r = await phd(bench, "git", "account", "demo-work");
  assert.match(r.stdout, /because this folder has no address on GitHub or GitLab\.\n +It is a bench, and each app in it has an account of its own\.\n +Open the folder of one app, then: phd git account demo-work\n +phd git account --all shows every one of them\.\n/);
  assert.doesNotMatch(r.stdout, /remote add|git push|github\.com/, "the whole bench would go into the repository of its project app");
  for (const [dir, ...args] of [["apps"], ["sites"], ["sites", "demo-work"]]) {
    r = await phd(path.join(bench, dir), "git", "account", ...args);
    assert.deepEqual([r.code, r.stdout], [1, ""], dir);
    assert.match(r.stderr, /Each app in the bench bench has an account of its own, and this folder is not one of them[\s\S]*Open the folder of one app, then: phd git account\n +phd git account --all/);
    assert.doesNotMatch(r.stderr, /git init/);
  }
  // with an address of its own it is a repository like every other one
  git(bench, box.env, "remote", "add", "origin", "https://github.com/demo-work/our-bench.git");
  assert.match((await phd(bench, "git", "account", "demo-work")).stdout, /✓ Git now uses demo-work in this folder/);
});

test("a folder without a repository of its own: the one above is named when it holds this folder, and left alone when it does not", async () => {
  // what `phd link --all` makes of a bench: a repository that leaves the apps out. This app came from `bench new-app --no-git`
  repo(bench, null, "p_bench"); writeFileSync(path.join(bench, ".gitignore"), "/*\n!/.gitignore\n!/.phd.json\n");
  const app = path.join(bench, "apps", "sales_app"), was = readFileSync(path.join(bench, ".git", "config"), "utf8");
  mkdirSync(app, { recursive: true });
  for (const args of [[], ["demo-work", "--name", "Sam Office"]]) {
    const r = await phd(app, "git", "account", ...args);
    assert.deepEqual([r.code, r.stdout], [1, ""]);
    assert.match(r.stderr, /apps\/sales_app has no Git repository of its own/);
  }
  assert.equal(readFileSync(path.join(bench, ".git", "config"), "utf8"), was);

  const src = path.join(backend(), "src", "api");
  mkdirSync(src, { recursive: true });
  const r = await phd(src, "git", "account", "demo-work", "--name", "Sam Office");
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /✓ Git now uses demo-work in backend {2}github\.com[\s\S]*Only backend was changed\. src\/api has no Git repository of its own and belongs to it\.\n/);
  assert.doesNotMatch(r.stdout, /(?:in|Only) this folder (?: |was)/);
});

test("a second name for GitHub in the settings of SSH: the way out leads to GitHub itself", async () => {
  // `github.com-work` and `github-work` are how people with two accounts tell the keys apart. They mean something on this computer only
  for (const [n, url] of ["git@github.com-work:demo-work/backend.git", "ssh://git@github.com-work/demo-work/backend.git", "git@github-work:demo-work/backend.git"].entries()) {
    const dir = repo(path.join(top, `keys-${n}`), url);
    assert.match((await phd(dir, "git", "account", "demo-work")).stdout, /\n +git remote set-url origin https:\/\/demo-work@github\.com\/demo-work\/backend\.git\n[\s\S]*settings\/personal-access-tokens\n/, url);
  }
  // the name of another server says nothing about GitHub, so the place for it stays open
  assert.match((await phd(repo(path.join(top, "keys-nas"), "git@nas:tools/backend.git"), "git", "account", "demo-work")).stdout, /https:\/\/demo-work@github\.com\/<owner>\/<repository>\.git/);
  assert.match((await phd(repo(path.join(top, "keys-lab"), "git@gitlab-work:team/backend.git"), "git", "account", "demo-work")).stdout, /set-url origin https:\/\/demo-work@gitlab\.com\/team\/backend\.git\n/);
});

test("who keeps the password is said as it is on this computer: on Linux it is often nobody, and then Git asks at every push", async () => {
  const dir = backend("https://github.com/demo-work/backend.git"), again = /Git on this computer keeps no password, so it asks at every push, and Claude cannot push\./;
  let r = await phd(dir, "git", "account", "demo-work");
  assert.match(r.stdout, /When Git asks for a password, put in a personal access token of demo-work, not the password of the website\./);
  assert.match(r.stdout, again);
  // the way out that is shown: Git keeps it in memory, for this repository only
  const fix = /in this folder before the push:\n +(git config credential\.helper "cache --timeout=36000")\n/.exec(r.stdout)?.[1];
  assert.ok(fix, r.stdout);
  git(dir, box.env, "config", "credential.helper", fix.match(/"(.*)"/)[1]);
  r = await phd(dir, "git", "account", "demo-shop");
  assert.match(r.stdout, /personal access token of demo-shop/);
  assert.doesNotMatch(r.stdout, again);
  assert.doesNotMatch(r.stdout, /Keychain/i);

  // one for another host keeps nothing for this one, and an empty line switches off those that stand before it
  git(dir, box.env, "config", "--unset", "credential.helper");
  for (const [settings, keeps] of [["[credential]\n\thelper = store\n", true], ['[credential "https://gitlab.com"]\n\thelper = store\n', false], ['[credential "https://github.com"]\n\thelper = store\n', true], ["[credential]\n\thelper = store\n\thelper =\n", false]]) {
    writeFileSync(box.env.GIT_CONFIG_GLOBAL, GENERAL + settings);
    r = await phd(dir, "git", "account", keeps ? "demo-work" : "demo-shop");
    assert.equal(again.test(r.stdout), !keeps, settings);
    git(dir, box.env, "config", "credential.https://github.com.username", "sam-private");
  }
  writeFileSync(box.env.GIT_CONFIG_GLOBAL, GENERAL);
  assert.match((await phd(repo(path.join(top, "new")), "git", "account", "demo-work")).stdout, again, "a folder without an address yet");
  // `bench get-app` on a second computer writes the account into the address, so it is right before phd is asked
  const app = benchApp("sales_app", ["upstream", "https://demo-work@github.com/demo-work/sales_app.git"]);
  r = await phd(app, "git", "account", "demo-work");
  assert.match(r.stdout, /✓ Git now uses demo-work in this folder[\s\S]*Only this folder was changed\.\n\n {2}! Git on this computer keeps no password[^\n]*\n[^\n]*\n +git config credential\.helper "cache --timeout=36000"\n\n/);
  assert.doesNotMatch(r.stdout, /first push/, "it was used before");
  git(app, box.env, "config", "credential.helper", "cache");
  assert.match((await phd(app, "git", "account", "demo-work")).stdout, /Only this folder was changed\.\n\n$/);
});

test("the GitHub program gh answers for one account and keeps no token: the way to keep the token of another one is shown, and works", async () => {
  // a stand-in, made after the source of gh (pkg/cmd/auth/gitcredential/helper.go): "store" does nothing, and it is silent for every account but its active one
  const gh = path.join(box.root, "gh"), dir = backend("https://github.com/demo-work/backend.git");
  writeFileSync(gh, `#!/bin/sh\n[ "$3" = get ] || exit 0\ngrep -q '^username=sam-private$' || exit 1\nprintf 'username=sam-private\\npassword=active\\n'\n`, { mode: 0o755 });
  // what `gh auth login` writes when it is allowed to set up Git
  writeFileSync(box.env.GIT_CONFIG_GLOBAL, `${GENERAL}[credential]\n\thelper = store\n[credential "https://github.com"]\n\thelper =\n\thelper = !${gh} auth git-credential\n`);
  const credential = (what, more = "") => spawnSync("git", ["credential", what], { cwd: dir, encoding: "utf8", input: `protocol=https\nhost=github.com\nusername=demo-work\n${more}\n`, env: { ...box.env, GIT_TERMINAL_PROMPT: "0", GIT_ASKPASS: "" } });
  const firstPush = () => credential("approve", "password=made-up\n");      // a push that went through hands the typed token to the helpers

  let r = await phd(dir, "git", "account", "demo-work");
  firstPush();
  assert.match(credential("fill").stderr, /could not read Password/, "without the line Git asks again at every push");
  const fix = /! The GitHub program gh answers Git on this computer, but only for the account that is active in it\.\n +It keeps no token of another one\. Git then asks at every push, and Claude cannot push\.\n[^\n]*Run it in this folder before the push:\n +git (config credential\.helper) (osxkeychain|manager|"cache --timeout=36000")\n/.exec(r.stdout);
  assert.ok(fix, r.stdout);
  assert.doesNotMatch(r.stdout, /keeps no password/);
  // the line itself, with a file in the place of the person's Keychain
  git(dir, box.env, ...fix[1].split(" "), `store --file=${path.join(box.root, "kept")}`);
  firstPush();
  assert.match(credential("fill").stdout, /^password=made-up$/m);
  r = await phd(dir, "git", "account", "demo-shop");
  assert.match(r.stdout, /personal access token of demo-shop/);
  assert.doesNotMatch(r.stdout, /program gh|asks at every push/, "nothing is left to do");
  const active = spawnSync("git", ["credential", "fill"], { cwd: dir, encoding: "utf8", input: "protocol=https\nhost=github.com\nusername=sam-private\n\n", env: { ...box.env, GIT_TERMINAL_PROMPT: "0" } });
  assert.match(active.stdout, /^password=active$/m, "gh still answers for its own account");
});

test("an address is found under any name, and with several the command says which one it took", async () => {
  const one = benchApp("crm_plus", ["upstream", "https://github.com/demo-shop/crm_plus.git"]);
  let r = await phd(one, "git", "account", "demo-shop");
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /✓ Git now uses demo-shop in this folder {2}github\.com\/demo-shop\/crm_plus\n/);
  assert.match((await phd(one, "git", "account")).stdout, /repository +github\.com\/demo-shop\/crm_plus\n +account +demo-shop\n/, "with one there is nothing to say");

  const two = benchApp("sales_app", ["mine", "https://sam-private@github.com/sam-private/sales_app.git"], ["upstream", "https://demo-shop@github.com/demo-work/sales_app.git"]);
  link(bench, "p_bench");
  assert.match((await phd(two, "git", "account")).stdout, /repository +github\.com\/demo-work\/sales_app {2}\(the address called upstream, one of 2\)\n +account +demo-shop\n[\s\S]*A push goes to this address only when you name it: git push upstream\n/);
  assert.match((await phd(bench, "git", "account", "--all")).stdout, /! apps\/sales_app +demo-shop +github\.com\/demo-work\/sales_app \(upstream\)\n/);
  // Git itself stops at a push without a name here, so nobody is asked. With the name it goes there
  known("p_bench");
  assert.equal(word(await push(two, "git push")), "");
  assert.match(word(await push(two, "git push upstream")).permissionDecisionReason, /go out as demo-shop, but sales_app uses demo-work/);
  r = await phd(two, "git", "account", "demo-work");
  assert.match(r.stdout, /✓ Git now uses demo-work in this folder {2}github\.com\/demo-work\/sales_app {2}\(the address called upstream, one of 2\)\n[\s\S]*first push with this account yourself, in a terminal: git push upstream\n/);
  assert.deepEqual(account(two), ["remote.mine.url https://sam-private@github.com/sam-private/sales_app.git", "remote.upstream.url https://demo-work@github.com/demo-work/sales_app.git"]);
});

test("in a terminal the command asks for the name and the address that this folder does not have yet, and only then", async () => {
  const dir = backend(), env = { ...box.env, NODE_OPTIONS: "--import=data:text/javascript,process.stdin.isTTY=process.stdout.isTTY=true" };
  const typed = (input, ...args) => runCli(["git", "account", ...args], { env, cwd: dir, input });
  let r = await typed("sam.office@example.com\n", "demo-work", "--name", "Sam Office");
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /Return keeps what stands in brackets\.\n\n.*E-mail \[sam\.private@example\.com\]: /);
  assert.doesNotMatch(r.stdout, / Name \[/);
  assert.deepEqual(["name", "email"].map((what) => git(dir, box.env, "config", "--local", `user.${what}`)), ["Sam Office", "sam.office@example.com"]);
  r = await typed("", "demo-shop");
  assert.equal(r.code, 0, r.stderr);
  assert.doesNotMatch(r.stdout, /in brackets/);

  // Return: the general settings go on, and nothing is written here
  git(dir, box.env, "config", "--unset", "user.email");
  r = await typed("\n", "demo-work");
  assert.match(r.stdout, /e-mail +sam\.private@example\.com {2}\(from the general settings of Git on this computer\)/);
  assert.throws(() => git(dir, box.env, "config", "--local", "user.email"));
  // Ctrl+D or Ctrl+C at a question: the person has thought better of it
  const was = readFileSync(path.join(dir, ".git", "config"), "utf8");
  for (const input of ["", "Sam Office\n"]) {
    git(dir, box.env, "config", "--local", "user.name") && git(dir, box.env, "config", "--unset", "user.name");
    r = await typed(input, "sam-private");
    assert.deepEqual([r.code, r.stderr], [130, "\n  ○ Nothing was changed.\n\n"]);
    assert.doesNotMatch(readFileSync(path.join(dir, ".git", "config"), "utf8"), /sam-private|Sam Office/);
    writeFileSync(path.join(dir, ".git", "config"), was);
  }
  // without a terminal there is nobody to ask
  assert.doesNotMatch((await phd(dir, "git", "account", "demo-work")).stdout, /in brackets/);
});

test("a Git that does not answer in time is named, and nothing is changed", async () => {
  const dir = backend(), bin = path.join(box.root, "slow"), real = process.env.PATH.split(path.delimiter).map((p) => path.join(p, "git")).find(existsSync), was = account(dir);
  mkdirSync(bin);
  writeFileSync(path.join(bin, "git"), `#!/bin/sh\ncase "$*" in *get-regexp*) sleep 7;; esac\nexec "${real}" "$@"\n`, { mode: 0o755 });
  const runs = await Promise.all([[], ["demo-work"], ["--all"]].map((args) => runCli(["git", "account", ...args], { cwd: dir, env: { ...box.env, PATH: `${bin}${path.delimiter}${process.env.PATH}` } })));
  for (const r of runs.slice(0, 2)) assert.deepEqual([r.code, r.stdout, r.stderr], [1, "", "\n  ✗ Git did not answer in time. Nothing was changed\n    fix: run the command again. When it happens again, try git status in this folder\n\n"]);
  assert.match(runs[2].stdout, /! this folder +Git gave no answer *\n +What to do: phd git account\n/);
  assert.deepEqual(account(dir), was);
});

test("a repository that Git does not open, and a computer without Git: that is said, and nobody is told to make a repository", async () => {
  const dir = backend(), config = path.join(dir, ".git", "config"), was = readFileSync(config, "utf8");
  const run = (cwd, env, ...args) => runCli(["git", "account", ...args], { cwd, env: { ...box.env, ...env } });
  const other = { GIT_TEST_ASSUME_DIFFERENT_OWNER: "1" }, none = { PATH: path.join(box.root, "empty") };      // Git's own switch for its tests
  // the folder belongs to another user of this computer, as it often is in Docker. Then: a file in .git is broken
  for (const env of [other, {}]) {
    if (env !== other) writeFileSync(config, `${was}[remote "x"\n`);
    for (const args of [[], ["demo-work", "--name", "Sam Office"]]) {
      const r = await run(dir, env, ...args);
      assert.deepEqual([r.code, r.stdout], [1, ""]);
      assert.match(r.stderr, /✗ Git does not open the repository of this folder\n +fix: run git status here\. It says why/);
      assert.doesNotMatch(r.stderr, /git init/);
    }
    assert.match((await run(top, env, "--all")).stdout, /! backend +Git gave no answer *\n +What to do: cd backend && phd git account\n/);
    // the other commands sent the person to `phd link`, which cannot help (#card1665)
    for (const command of [["git"], ["index"], ["context", "show"]]) {
      const r = await runCli(command, { cwd: dir, env: { ...box.env, ...env } });
      assert.deepEqual([r.code, r.stdout], [1, ""], command.join(" "));
      assert.match(r.stderr, /✗ Git does not open the repository of this folder\n +fix: run git status here\. It says why/, command.join(" "));
    }
  }
  writeFileSync(config, was);
  for (const [cwd, ...args] of [[dir], [dir, "demo-work"], [top, "--all"]]) {
    const r = await run(cwd, none, ...args);
    assert.deepEqual([r.code, r.stdout], [1, ""]);
    assert.match(r.stderr, /Git is not installed on this computer\n +fix: install it from https:\/\/git-scm\.com\/downloads/);
  }
  assert.equal(readFileSync(config, "utf8"), was);
});

test("phd git account --all: one line for each service, one for each own app of a bench, and one question for each project", async () => {
  backend(); repo(path.join(top, "mobile app"), "https://demo-shop@github.com/demo-shop/app.git", "p_app"); repo(path.join(top, "libs", "deep", "tools"));
  repo(path.join(top, "node_modules", "x")); mkdirSync(path.join(top, "docs"));
  let r = await phd(top, "git", "account", "--all");
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /My product holds 3 services with a Git repository\n\n +! backend +sam-private +github\.com\/demo-work\/backend\n +the project uses demo-work\. To use it there: cd backend && phd git account demo-work\n +✓ mobile app +demo-shop +github\.com\/demo-shop\/app\n +– libs\/deep\/tools +no address *\n/);

  // a master folder can be a repository of its own, without an address
  assert.match((await phd(repo(top), "git", "account")).stdout, /account +none yet[\s\S]*The services or apps in this folder have accounts of their own: phd git account --all/);

  link(bench, "p_bench");
  mkdirSync(path.join(bench, "sites"), { recursive: true });
  writeFileSync(path.join(bench, "sites", "apps.txt"), "frappe\nsales_app\ncrm_plus\n");
  repo(path.join(bench, "apps", "frappe"), "https://github.com/frappe/frappe.git");
  for (const [name, owner] of [["sales_app", "demo-work"], ["crm_plus", "demo-shop"]]) repo(path.join(bench, "apps", name), `https://demo-work@github.com/${owner}/${name}.git`);
  fake.reset();
  r = await phd(path.join(bench, "apps", "sales_app"), "git", "account", "--all");
  assert.match(r.stdout, /bench holds 2 apps of your own\n\n +! apps\/crm_plus +demo-work +github\.com\/demo-shop\/crm_plus\n +the project uses demo-shop\. To use it there: cd \.\.\/crm_plus && phd git account demo-shop\n +✓ apps\/sales_app[\s\S]*Left out, because they are apps of Frappe itself: frappe/);
  assert.equal(requests(ACCOUNTS).length, 1);

  // the dashboard does not answer: the last answer counts, and it is asked once
  fake.reset(); fake.failNext.push({ match: /accounts/, status: 500, times: 99 });
  r = await phd(path.join(bench, "apps", "crm_plus"), "git", "account");
  assert.match(r.stdout, /project +demo-shop, another account than this folder uses {2}\(from .*, because the dashboard did not answer\)/);
  r = await phd(path.join(box.root, "home"), "git", "account", "--all");
  assert.equal(r.code, 1);
  assert.match(r.stderr, /meant for the folder of one product/);
});

test("phd git account --all speaks of the same folders as phd link --all, and says why one is left out", async () => {
  repo(top, "https://demo-work@github.com/demo-work/everything.git");
  const dir = backend(), at = (...rel) => path.join(top, ...rel);
  repo(at("vendor"), "https://demo-shop@github.com/demo-shop/vendor.git");      // the index leaves this name out. With a repository of its own it is a service
  git(dir, box.env, "worktree", "add", "-q", "-b", "try", at("backend copy"));
  repo(at("one", "two", "three", "api"));
  symlinkSync(repo(path.join(box.root, "other")), at("linked"));
  mkdirSync(at("desktop app")); writeFileSync(at("desktop app", "package.json"), "{}");
  mkdirSync(at("server", "sites"), { recursive: true }); writeFileSync(at("server", "sites", "apps.txt"), "frappe\n"); repo(at("server", "apps", "frappe"));
  // a bench is a service too, and its accounts are those of its apps. Its own repository is made by phd and has no address
  const office = (...rel) => at("office-bench", ...rel);
  repo(office(), null, "p_bench"); mkdirSync(office("sites")); writeFileSync(office("sites", "apps.txt"), "frappe\n"); repo(office("apps", "frappe"));
  repo(office("apps", "sales_app"), "https://sam-private@github.com/demo-work/sales_app.git"); symlinkSync(path.join(box.root, "other"), office("apps", "crm_plus"));

  const r = await phd(top, "git", "account", "--all"), plan = await phd(top, "link", "--all", "--check");
  assert.deepEqual([r.code, plan.code], [0, 0], r.stderr + plan.stderr);
  assert.match(r.stdout, /My product holds 3 services and apps with a Git repository\n\n +– this folder +demo-work +github\.com\/demo-work\/everything\n +! backend [\s\S]*– vendor +demo-shop /);
  assert.match(r.stdout, /\n +! office-bench\/apps\/sales_app +sam-private +github\.com\/demo-work\/sales_app\n +the project uses demo-work\. To use it there: cd office-bench\/apps\/sales_app && phd git account demo-work\n/);
  assert.doesNotMatch(r.stdout, /office-bench {2}/, "nothing to choose for the repository of the bench itself");
  const left = r.stdout.split("Left out\n")[1].split("\n\n")[0].split("\n").map((l) => l.trim());
  assert.deepEqual(left.sort(), [
    "backend copy: another copy of backend, with the same account", "desktop app: it has no Git repository of its own", "linked: a link to a folder somewhere else",
    "office-bench/apps/crm_plus: a link to a folder somewhere else", "one/two/three/api: more than three folders below this one", "server: a Frappe bench with no app of your own",
  ]);
  for (const name of ["backend", "vendor", "office-bench", ...left.map((l) => l.split(":")[0])]) assert.match(plan.stdout, new RegExp(`^ +(\\d {2})?${name} {3,}`, "m"), `${name}, in the plan`);

  // the words name the command that was typed
  for (const [cwd, says] of [[path.join(box.root, "home"), /and this is your home folder\n +fix: open the folder that holds the services of one product, and run phd git account --all there/], [at("docs"), /is a part of the repository .*\n +fix: run phd git account --all in that folder/]]) {
    mkdirSync(cwd, { recursive: true });
    const no = await phd(cwd, "git", "account", "--all");
    assert.equal(no.code, 1);
    assert.match(no.stderr, says);
  }
  // nothing to show: what is there instead, and what phd may not read
  const none = path.join(box.root, "home", "none"), locked = path.join(none, "private");
  repo(path.join(none, "server", "apps", "frappe")); mkdirSync(path.join(none, "server", "sites")); writeFileSync(path.join(none, "server", "sites", "apps.txt"), "frappe\n");
  for (let i = 0; i < 8; i++) { mkdirSync(path.join(none, `t${i}`)); writeFileSync(path.join(none, `t${i}`, "package.json"), "{}"); }
  mkdirSync(locked); chmodSync(locked, 0o311);
  const no = await phd(none, "git", "account", "--all");
  chmodSync(locked, 0o755);
  assert.equal(no.code, 1);
  assert.match(no.stdout, /Left out\n/);
  assert.match(no.stdout, /\n {4}server: a Frappe bench with no app of your own\n/);
  assert.match(no.stdout, /\n {4}private: phd may not look into it\./);
  assert.match(no.stdout, /(\n {4}t\d: it has no Git repository of its own){5}\n {4}3 more folders: for the same reason\n/);
  assert.match(no.stderr, /none holds no folder with a Git repository of its own\n +fix: Open the folder that holds the services or apps, then: phd git account --all/);
  // one repository for everything has one account
  const one = repo(path.join(box.root, "home", "handbook"), "https://sam-private@github.com/sam-private/handbook.git");
  assert.match((await phd(one, "git", "account", "--all")).stdout, /handbook is one Git repository for everything\n\n +– this folder +sam-private +github\.com\/sam-private\/handbook\n/);
});

// ---------------------------------------------------------------- status, doctor, the snapshot

test("phd status and phd doctor name the two accounts only when they differ, and the snapshot tells the dashboard", async () => {
  const dir = backend();
  let r = await phd(dir, "status");
  assert.match(r.stdout, /account +Git uses sam-private in this folder, and the project uses demo-work {2}→ phd git account demo-work/);
  r = await phd(dir, "doctor");
  assert.match(r.stdout, /! Git uses the account sam-private in this folder, and the project uses demo-work\. To use demo-work here: phd git account demo-work/);
  await phd(dir, "git");
  assert.equal(fake.git.get("p_backend").at(-1).repos[0].account, "sam-private");
  await phd(dir, "git", "account", "demo-work");
  for (const what of ["status", "doctor"]) assert.doesNotMatch((await phd(dir, what)).stdout, /sam-private|git account/);

  // pushed to a fork of one's own: the snapshot names the project's repository, so this account is not told as its own
  git(dir, box.env, "remote", "set-url", "--push", "origin", "https://sam-private@github.com/sam-private/backend.git");
  await phd(dir, "git");
  assert.equal(fake.git.get("p_backend").at(-1).repos[0].account, null);
  assert.doesNotMatch((await phd(dir, "status")).stdout, /Git uses/);
});

// ---------------------------------------------------------------- the brief

const start = async (cwd, project = cwd, env = {}) => {
  const r = await runCli(["hook", "SessionStart"], { env: { ...box.env, CLAUDE_PROJECT_DIR: project, ...env }, cwd, input: JSON.stringify({ session_id: SESSION_A, cwd, hook_event_name: "SessionStart", source: "startup" }) });
  assert.deepEqual([r.code, r.stderr], [0, ""]);
  return JSON.parse(r.stdout).hookSpecificOutput.additionalContext;
};
const LINE = "Git account: a push from this folder to github.com/demo-work/backend goes out as sam-private, but this project uses demo-work. Tell the person before you push. With their yes, set it right: phd git account demo-work";
/** Wait until the worker of a session start has asked for these projects. */
const asked = (...ids) => until(() => ids.every((id) => readState(box.env).projects[id]?.gitAccounts));

test("the brief names both accounts once when they differ, and says nothing when they are the same or one is unknown", async () => {
  const dir = backend();
  let text = await start(dir);
  assert.ok(text.endsWith(`\n\n${LINE}`), text.slice(-400));
  assert.equal(text.split("Git account:").length, 2);
  assert.ok(await asked("p_backend"));

  const told = fake.accounts.p_backend;
  git(dir, box.env, "remote", "set-url", "origin", "https://github.com/demo-work/backend.git");
  assert.doesNotMatch(await start(dir), /Git account/, "no name anywhere: unknown is no warning");
  git(dir, box.env, "remote", "set-url", "origin", "https://demo-work@github.com/demo-work/backend.git");
  assert.doesNotMatch(await start(dir), /Git account/);
  git(dir, box.env, "remote", "set-url", "origin", "https://sam-private@github.com/sam-private/fork.git");
  assert.doesNotMatch(await start(dir), /Git account/, "another repository");
  git(dir, box.env, "remote", "set-url", "origin", "https://sam-private@github.com/demo-work/backend.git");
  fake.accounts = null;
  assert.doesNotMatch(await start(dir), /Git account/, "an older dashboard");
  fake.accounts = { p_backend: told };

  // the brief is full: it gives way to the line
  fake.sop.push("x".repeat(12_000));
  text = await start(dir);
  fake.sop.pop();
  assert.ok(text.length <= 9900 && text.endsWith(LINE));
});

test("a slow Git costs the line about the account and never the brief", async () => {
  const dir = backend(), bin = path.join(box.root, "slow"), real = process.env.PATH.split(path.delimiter).map((p) => path.join(p, "git")).find(existsSync);
  const whole = await start(dir);
  // as on a computer that is busy, or a folder on a network disk: what the line needs takes longer than there is time
  mkdirSync(bin);
  writeFileSync(path.join(bin, "git"), `#!/bin/sh\ncase "$*" in *get-regexp*) sleep 3;; esac\nexec "${real}" "$@"\n`, { mode: 0o755 });
  const text = await start(dir, dir, { PATH: `${bin}${path.delimiter}${process.env.PATH}`, PHD_HOOK_BUDGET_MS: "1500" });
  assert.equal(`${text}\n\n${LINE}`, whole);
});

test("in a bench the line names the app, also when the session was opened in the bench itself", async () => {
  link(bench, "p_bench"); git(makeRepo(bench, box.env), box.env, "status");
  mkdirSync(path.join(bench, "sites")); writeFileSync(path.join(bench, "sites", "apps.txt"), "sales_app\ncrm_plus\n");
  for (const [name, owner] of [["sales_app", "demo-work"], ["crm_plus", "demo-shop"]]) repo(path.join(bench, "apps", name), `https://sam-private@github.com/${owner}/${name}.git`);
  assert.match(await start(path.join(bench, "apps", "crm_plus"), bench), /a push from apps\/crm_plus to github\.com\/demo-shop\/crm_plus goes out as sam-private, but crm_plus uses demo-shop\. .* set it right in apps\/crm_plus: phd git account demo-shop\n/);
  assert.match(await start(bench), /a push from apps\/sales_app to github\.com\/demo-work\/sales_app goes out as sam-private, but sales_app uses demo-work\./);
});

test("a new app of a bench is never sent to the repository of the project app", async () => {
  link(bench, "p_bench"); mkdirSync(path.join(bench, "sites")); writeFileSync(path.join(bench, "sites", "apps.txt"), "sales_app\nstock_app\n");
  const fresh = repo(path.join(bench, "apps", "stock_app"));      // as `bench new-app` leaves it, before the dashboard has heard of it
  let r = await phd(fresh, "git", "account", "demo-work");
  assert.match(r.stdout, /git remote add origin \S*https:\/\/demo-work@github\.com\//, "the way to GitHub is shown");
  assert.doesNotMatch(r.stdout, /sales_app/);
  // before a computer has sent the apps, nobody can tell a new one from the project app
  fake.accounts.p_bench.apps = {};
  r = await phd(repo(path.join(bench, "apps", "sales_app")), "git", "account", "demo-work");
  assert.match(r.stdout, /https:\/\/demo-work@github\.com\/demo-work\/sales_app/);
});

test("a session start asks for the accounts of the project and its services once a day, and again when the choice has changed", async () => {
  const app = repo(path.join(top, "mobile app"), "https://demo-shop@github.com/demo-shop/app.git", "p_app"), dir = backend();
  repo(top, null, "p_master");
  updateState((s) => { s.links = Object.fromEntries([[top, "p_master"], [dir, "p_backend"], [app, "p_app"]].map(([root, projectId]) => [root, { projectId, url: fake.url, posted: true }])); }, box.env);
  await start(top);
  assert.ok(await asked("p_master", "p_backend", "p_app"));
  assert.deepEqual(requests(ACCOUNTS).map((c) => c.query.project).sort(), ["p_app", "p_backend", "p_master"]);
  assert.equal(readState(box.env).projects.p_app.gitAccounts.project.account, "demo-shop");
  // registered from the worker above on; from here a session start has only this question
  await until(() => readState(box.env).lastWorker);
  fake.reset();
  await start(dir);
  fake.accounts.p_backend = { project: { repository: "github.com/demo-work/backend", account: "demo-new" } };
  await start(dir);
  assert.ok(await until(() => readState(box.env).projects.p_backend.gitAccounts.project.account === "demo-new"));
  assert.deepEqual(requests(ACCOUNTS).map((c) => c.query.project), ["p_backend"], "not at the first of the two");
});

// ---------------------------------------------------------------- the word before a push

const hook = (cwd, input, { env = {}, args = ["--phd-managed"] } = {}) => runCli(["hook", "PreToolUse", ...args], { env: { ...box.env, ...env }, cwd: box.root, input: typeof input === "string" ? input : JSON.stringify({ session_id: SESSION_A, cwd, permission_mode: "default", hook_event_name: "PreToolUse", tool_name: "Bash", ...input }) });
const push = (cwd, command, opts) => hook(cwd, { tool_input: { command } }, opts);
const word = (r) => { assert.deepEqual([r.code, r.stderr], [0, ""]); return r.stdout && JSON.parse(r.stdout).hookSpecificOutput; };

test("before a push as another account the person is asked, with both names and the way to set it right; the network is not", async () => {
  const dir = backend();
  known("p_backend");
  updateState((s) => { s.projects.p_backend.name = "Shop backend"; }, box.env);
  assert.deepEqual(word(await push(dir, "git push")), { hookEventName: "PreToolUse", permissionDecision: "ask", permissionDecisionReason: "This push would go out as sam-private, but Shop backend uses demo-work. To set it right, say no and tell Claude: run phd git account demo-work, then push again. If sam-private is right, say yes." });
  assert.equal(requests().length, 0);

  // it is the right account now, or the settings do not say: the push goes on
  for (const url of ["https://demo-work@github.com/demo-work/backend.git", "https://Demo-Work@github.com/demo-work/backend.git", "https://github.com/demo-work/backend.git", "git@github.com:demo-work/backend.git", "https://sam-private@github.com/sam-private/backend.git"]) {
    git(dir, box.env, "remote", "set-url", "origin", url);
    assert.equal(word(await push(dir, "git push")), "", url);
  }
  // a name that is nobody's: GitHub goes by the key, so there is no account to compare, and nothing that must be deleted
  for (const url of ["https://git@github.com/demo-work/backend.git", "https://sam.office%40example.com@github.com/demo-work/backend.git"]) {
    git(dir, box.env, "remote", "set-url", "origin", url);
    assert.equal(word(await push(dir, "git push")), "", url);
    const r = await phd(dir, "git", "account");
    assert.match(r.stdout, /account +not known, because something else stands in the address where the login name belongs\n +project +demo-work\n[\s\S]*To use demo-work in this folder: phd git account demo-work\n/);
    assert.doesNotMatch(r.stdout, /key|sam\.office/);
  }
  // the name that Git takes from its general settings
  git(dir, box.env, "remote", "set-url", "origin", "https://github.com/demo-work/backend.git");
  appendFileSync(box.env.GIT_CONFIG_GLOBAL, '[credential "https://github.com"]\n\tusername = sam-private\n');
  assert.match(word(await push(dir, "git push")).permissionDecisionReason, /go out as sam-private, but Shop backend uses demo-work/);
});

test("the word before a push finds the folder: -C, cd with quotes, a group, an app of a bench, two pushes at once", async () => {
  backend(); const app = repo(path.join(top, "mobile app"), "https://sam-private@github.com/demo-shop/app.git", "p_app");
  link(bench, "p_bench"); mkdirSync(path.join(bench, "sites")); writeFileSync(path.join(bench, "sites", "apps.txt"), "sales_app\ncrm_plus\n");
  for (const [name, owner] of [["sales_app", "demo-work"], ["crm_plus", "demo-shop"]]) repo(path.join(bench, "apps", name), `https://demo-work@github.com/${owner}/${name}.git`);
  for (const id of ["p_backend", "p_app", "p_bench"]) known(id);
  const said = async (cwd, command) => word(await push(cwd, command))?.permissionDecisionReason ?? "";

  const mobile = 'This push would go out as sam-private, but this project uses demo-shop. To set it right, say no and tell Claude: in "mobile app", run phd git account demo-shop, then push again. If sam-private is right, say yes.';
  assert.equal(await said(top, 'cd "mobile app" && git add -A && git commit -qm "Push the button" && git push -u origin HEAD'), mobile);
  assert.equal(await said(top, `git -C "mobile app" push`), mobile);
  assert.match(await said(top, "(cd backend; git push)"), /but this project uses demo-work\. .* in backend, run phd git account demo-work/);
  assert.equal(await said(app, "git push && cd ../backend && git push && git push --tags"), [mobile.replace('in "mobile app", ', ""), `This push would go out as sam-private, but this project uses demo-work. To set it right, say no and tell Claude: in ${JSON.stringify(path.join(top, "backend"))}, run phd git account demo-work, then push again. If sam-private is right, say yes.`].join("\n"), "one line for each folder");
  assert.match(await said(bench, "cd apps/crm_plus && git push"), /would go out as demo-work, but crm_plus uses demo-shop\. .* in apps\/crm_plus, run phd git account demo-shop/);
  assert.equal(await said(bench, "git -C apps/sales_app push"), "", "the app beside it has its own account, and that is right");
  for (const command of ['git push "$REMOTE"', 'cd "$DIR" && git push', "cd nowhere && git push", "phd git account demo-shop && git push", "echo git push", "git stash push", "git log --grep push"]) assert.equal(await said(app, command), "", command);
});

test("the word before a push stays silent when anything is unknown, old or broken, and always leaves with 0", async () => {
  const dir = backend(), silent = async (what, run) => { const r = await run; assert.deepEqual([r.code, r.stdout, r.stderr], [0, "", ""], what); };
  await silent("no answer yet", push(dir, "git push"));
  known("p_backend", 8);
  await silent("an answer of last week", push(dir, "git push"));
  known("p_backend");
  assert.ok(word(await push(dir, "git push")));
  await silent("not JSON", hook(dir, "git push {"));
  await silent("no command", hook(dir, { tool_input: {}, prompt: "push" }));
  await silent("no folder", hook(null, { tool_input: { command: "git push" } }));
  await silent("a folder that is gone", push(path.join(top, "gone"), "git push"));
  await silent("no Git on this computer", push(dir, "git push", { env: { PATH: path.join(box.root, "empty") } }));
  await silent("a folder that is not linked", push(repo(path.join(box.root, "other"), "https://sam-private@github.com/demo-work/backend.git"), "git push"));
  writeFileSync(path.join(box.root, "strange"), "x");
  link(dir, "p_backend", { url: "https://another.example.com" });
  await silent("linked to another dashboard", push(dir, "git push"));
  link(dir, "p_backend");
  writeFileSync(path.join(dir, ".git", "config"), "[remote \"origin\"\n");
  await silent("settings that Git cannot read", push(dir, "git push"));
  writeFileSync(path.join(box.configDir, "state.json"), "{");
  await silent("a broken file of phd", push(dir, "git push"));
  writeFileSync(path.join(box.configDir, "config.json"), "{}");
  await silent("not signed in", push(dir, "git push"));
  assert.equal(requests().length, 0, "and nobody was asked");
});

test("plugin and phd setup together: one question, from the one that setup wrote", async () => {
  const dir = backend();
  known("p_backend");
  assert.ok(word(await push(dir, "git push", { args: [] })), "the plugin alone");
  installHooks(box.env, { cli: CLI });
  assert.equal(word(await push(dir, "git push", { args: [] })), "");
  assert.ok(word(await push(dir, "git push")));
  assert.ok(existsSync(path.join(box.claudeDir, "settings.json")));
});
