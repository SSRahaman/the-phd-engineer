/** Git snapshots on real temp repositories: clean, dirty, ahead of a local bare remote, detached. */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parsePorcelainZ, projectRepos, remoteOf, repoState } from "../lib/git.mjs";
import { describeRemote, sanitizeRemote } from "../lib/remoteUrl.mjs";
import { cleanup, git, makeRepo, sandbox, tempDir, writeTree } from "./helpers/fixtures.mjs";

after(cleanup);

// lib/git.mjs runs git with the process environment; give it the sandboxed identity for the whole file
const box = sandbox();
Object.assign(process.env, { GIT_CONFIG_GLOBAL: box.env.GIT_CONFIG_GLOBAL, GIT_CONFIG_NOSYSTEM: "1" });
const env = box.env;

test("remote URLs are stripped of credentials before they can leave the machine", () => {
  assert.equal(sanitizeRemote("https://ghp_SECRET123456@github.com/org/app.git"), "https://github.com/org/app.git");
  assert.equal(sanitizeRemote("https://user:pa55word@gitlab.com/g/p.git?token=x#frag"), "https://gitlab.com/g/p.git");
  assert.equal(sanitizeRemote("ssh://git:secret@host.example:2222/org/repo.git"), "ssh://git@host.example:2222/org/repo.git");
  assert.equal(sanitizeRemote("git@github.com:org/repo.git"), "git@github.com:org/repo.git");
  // a second name of the same forge in the settings of SSH, for a second account. A name that could be a server of its own stays what it is
  for (const [alias, real] of [["git@github.com-work:org/repo.git", "git@github.com:org/repo.git"], ["github.com-my_shop:org/repo", "github.com:org/repo"], ["ssh://git@gitlab.com-2/g/p.git", "ssh://git@gitlab.com/g/p.git"], ["git@bitbucket.org-work:org/repo.git", "git@bitbucket.org:org/repo.git"]]) assert.equal(sanitizeRemote(alias), real);
  assert.equal(sanitizeRemote("ssh://git@github.com-mirror.example/org/repo.git"), "ssh://git@github.com-mirror.example/org/repo.git");
  assert.equal(sanitizeRemote("git@github.com-mirror.example:org/repo.git"), "git@github.com-mirror.example:org/repo.git");
  assert.equal(sanitizeRemote("https://github.com-work/org/repo.git"), "https://github.com-work/org/repo.git");
  for (const local of ["/srv/git/x.git", "file:///srv/x.git", "../x", "C:/repos/x", "", null]) assert.equal(sanitizeRemote(local), null);
  // an address that was typed or pasted wrongly: the password goes, or nothing is sent at all
  assert.equal(sanitizeRemote("https://sam@example.com:pa55word@github.com/org/app.git"), "https://github.com/org/app.git");
  assert.equal(sanitizeRemote("ssh://git:se@cret@host.example/org/repo.git"), "ssh://git@host.example/org/repo.git");
  for (const [url, safe] of [["ghp_SECRET123456@github.com:org/app.git", "github.com:org/app.git"], ["ssh://ghp_SECRET123456@github.com/org/app.git", "ssh://github.com/org/app.git"], ["git://ghp_SECRET123456@github.com/org/app.git", "git://github.com/org/app.git"]]) assert.equal(sanitizeRemote(url), safe);
  for (const url of ["https://sam:pa/55word@github.com/org/app.git", "https://sam:pa?55word@github.com/org/app.git", "https://github.com/ghp_SECRET123456@github.com/org/app.git", "https:ghp_SECRET123456@github.com/org/app.git", "https:/ghp_SECRET123456@github.com/org/app.git", "x-access-token:ghp_SECRET123456@github.com:org/app.git", "ssh://git:pa/55word@host.example/org/repo.git"]) assert.equal(sanitizeRemote(url), null, url);
  assert.deepEqual(describeRemote("git@github.com:org/repo.git"), { host: "github", webUrl: "https://github.com/org/repo" });
  assert.deepEqual(describeRemote("https://x:y@gitlab.example.com/a/b/c.git"), { host: "gitlab", webUrl: "https://gitlab.example.com/a/b/c" });
  assert.deepEqual(describeRemote("ssh://git@gitlab.example.com:2222/a/b.git"), { host: "gitlab", webUrl: "https://gitlab.example.com/a/b" }, "the port of SSH");
  assert.deepEqual(describeRemote("git@github.com:2222/repo.git"), { host: "github", webUrl: "https://github.com/2222/repo" }, "an owner of digits only");
});

test("porcelain -z parsing keeps leading-space codes, spaces in names, and skips a rename's old path", () => {
  const out = " M src/a b.js\0R  new name.txt\0old name.txt\0?? untracked/\0A  added.rs\0";
  assert.deepEqual(parsePorcelainZ(out), [
    { code: "M", path: "src/a b.js" }, { code: "R", path: "new name.txt" }, { code: "??", path: "untracked/" }, { code: "A", path: "added.rs" },
  ]);
  assert.deepEqual(parsePorcelainZ(""), []);
});

test("a folder that is not a repository", async () => {
  const dir = tempDir("phd-norepo-");
  const s = await repoState(dir);
  assert.equal(s.isRepo, false);
  assert.equal(s.root, dir);
  assert.deepEqual([s.branch, s.dirty, s.changedCount, s.lastCommit, s.remoteUrl], [null, false, 0, null, null]);
  assert.equal(await remoteOf(dir), null);
});

test("clean repository, no remote", async () => {
  const dir = makeRepo(path.join(tempDir("phd-git-"), "clean"), env);
  const s = await repoState(dir);
  assert.equal(s.isRepo, true);
  assert.equal(s.root, dir);
  assert.equal(s.branch, "main");
  assert.equal(s.detached, false);
  assert.equal(s.dirty, false);
  assert.deepEqual(s.changed, []);
  assert.equal(s.upstream, null);
  assert.deepEqual([s.ahead, s.behind], [0, 0]);
  assert.equal(s.remoteUrl, null);
  assert.equal(s.fetchedAt, null);
  assert.equal(s.lastCommit.subject, "first commit");
  assert.equal(s.lastCommit.author, "Test");
  assert.match(s.lastCommit.hash, /^[0-9a-f]{40}$/);
  assert.ok(!Number.isNaN(Date.parse(s.lastCommit.date)));
  assert.equal(s.log.length, 1);
});

test("dirty repository: modified, staged, untracked, renamed", async () => {
  const dir = makeRepo(path.join(tempDir("phd-git-"), "dirty"), env, { "a.txt": "a\n", "b.txt": "b\n", "old name.txt": "same content that is long enough to be detected as a rename\n" });
  writeFileSync(path.join(dir, "a.txt"), "changed\n");
  writeTree(dir, { "new dir/c.txt": "c\n", "staged.txt": "s\n" });
  git(dir, env, "add", "staged.txt");
  git(dir, env, "mv", "old name.txt", "new name.txt");
  const s = await repoState(dir);
  assert.equal(s.dirty, true);
  assert.equal(s.changedCount, 4);
  const by = Object.fromEntries(s.changed.map((c) => [c.path, c.code]));
  assert.equal(by["a.txt"], "M");
  assert.equal(by["staged.txt"], "A");
  assert.equal(by["new dir/"], "??");
  assert.equal(by["new name.txt"], "R");
  assert.ok(!("old name.txt" in by));
});

test("ahead of (and behind) a local bare remote — without fetching unless asked", async () => {
  const base = tempDir("phd-git-remote-");
  const bare = path.join(base, "origin.git");
  git(base, env, "init", "-q", "--bare", "-b", "main", bare);
  const dir = makeRepo(path.join(base, "work"), env);
  git(dir, env, "remote", "add", "origin", bare);
  git(dir, env, "push", "-q", "-u", "origin", "main");

  let s = await repoState(dir);
  assert.equal(s.upstream, "origin/main");
  assert.deepEqual([s.ahead, s.behind], [0, 0]);
  assert.equal(s.remoteUrl, null, "a local-path remote names nothing outside this machine");

  writeFileSync(path.join(dir, "two.txt"), "2\n");
  git(dir, env, "add", "-A"); git(dir, env, "commit", "-q", "-m", "second");
  writeFileSync(path.join(dir, "three.txt"), "3\n");
  git(dir, env, "add", "-A"); git(dir, env, "commit", "-q", "-m", "third");
  s = await repoState(dir);
  assert.deepEqual([s.ahead, s.behind], [2, 0]);
  assert.equal(s.lastCommit.subject, "third");
  assert.deepEqual(s.log.map((c) => c.subject), ["third", "second", "first commit"]);

  // someone else pushes to the remote
  const other = path.join(base, "other");
  git(base, env, "clone", "-q", bare, other);
  writeFileSync(path.join(other, "theirs.txt"), "x\n");
  git(other, env, "add", "-A"); git(other, env, "commit", "-q", "-m", "theirs"); git(other, env, "push", "-q");

  s = await repoState(dir);
  assert.deepEqual([s.ahead, s.behind], [2, 0], "no fetch was asked for, so the remote's new commit is not known yet");
  assert.equal(s.fetchedAt, null, "and nothing was fetched");

  s = await repoState(dir, { fetch: true });
  assert.deepEqual([s.ahead, s.behind], [2, 1]);
  assert.equal(s.trackedBranch, "main");
  assert.equal(s.statusKnown, true);
  assert.equal(s.comparisonKnown, true);
  assert.match(s.upstreamHash, /^[a-f0-9]{40}$/);
  assert.deepEqual(s.committedDiff.files.map(f => f.code + " " + f.path).sort(), ["A three.txt", "A two.txt", "D theirs.txt"]);
  assert.ok(s.fetchedAt && Date.now() - Date.parse(s.fetchedAt) < 60_000);
  assert.equal(s.fetchError, undefined);

  // a remote with a credential in it: reported sanitised
  git(dir, env, "remote", "set-url", "origin", "https://ghp_TOPSECRETTOKEN999@github.com/acme/work.git");
  s = await repoState(dir);
  assert.equal(s.remoteUrl, "https://github.com/acme/work.git");
  assert.equal(s.host, "github");
  assert.equal(s.webUrl, "https://github.com/acme/work");
  assert.ok(!JSON.stringify(s).includes("TOPSECRET"));
  assert.equal(await remoteOf(path.join(dir)), "https://github.com/acme/work.git");
});

test("detached HEAD, and a repository with no commit yet", async () => {
  const base = tempDir("phd-git-det-");
  const dir = makeRepo(path.join(base, "detached"), env);
  writeFileSync(path.join(dir, "two.txt"), "2\n");
  git(dir, env, "add", "-A"); git(dir, env, "commit", "-q", "-m", "second");
  const first = git(dir, env, "rev-list", "--max-parents=0", "HEAD");
  git(dir, env, "checkout", "-q", "--detach", first);
  let s = await repoState(dir);
  assert.equal(s.detached, true);
  assert.equal(s.branch, null);
  assert.equal(s.upstream, null);
  assert.equal(s.lastCommit.hash, first);
  assert.equal(s.lastCommit.subject, "first commit");

  const unborn = path.join(base, "unborn");
  mkdirSync(unborn);
  git(unborn, env, "init", "-q", "-b", "trunk");
  s = await repoState(unborn);
  assert.equal(s.isRepo, true);
  assert.equal(s.branch, "trunk");
  assert.equal(s.detached, false);
  assert.equal(s.lastCommit, null);
  assert.deepEqual(s.log, []);
});

test("a bench reports one repository per app, the project's app first; a sub-folder resolves to its repo root", async () => {
  const bench = tempDir("phd-git-bench-");
  writeTree(bench, { "sites/apps.txt": "frappe\n", "apps/not_a_repo/x.py": "" });
  makeRepo(path.join(bench, "apps", "frappe"), env);
  makeRepo(path.join(bench, "apps", "shop"), env, { "shop/api/x.py": "" });
  writeFileSync(path.join(bench, "apps", "shop", "shop", "api", "y.py"), "");
  const { repos } = await projectRepos({ root: bench, bench, frappeApp: "shop" });
  assert.deepEqual(repos.map((r) => r.app), ["shop", "frappe"]);
  assert.equal(repos[0].dirty, true);
  assert.equal(repos[1].dirty, false);
  assert.equal(repos[0].root, path.join(bench, "apps", "shop"));

  const { repos: [single] } = await projectRepos({ root: path.join(bench, "apps", "shop", "shop", "api") });
  assert.equal(single.app, null);
  assert.equal(single.root, path.join(bench, "apps", "shop"));
});
