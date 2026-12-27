/** Which folders does a command push from? What Claude writes, and what only a shell can know. */
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { pushesIn } from "../lib/pushCommand.mjs";

const TOP = path.resolve("/work/shop"), HOME = path.resolve("/home/sam");
const THERE = new Set(["", "backend", "mobile app", "apps", "apps/sales_app", "apps/crm_plus", "web", "web/site", "it's"].map((d) => path.join(TOP, d)).concat(HOME, path.join(HOME, "other"), path.resolve("/srv/site")));
const pushes = (command, cwd = TOP) => pushesIn(command, { cwd, home: HOME, isDir: (d) => THERE.has(d) })
  .map(({ dir, remote }) => `${dir.startsWith(TOP) ? path.relative(TOP, dir).split(path.sep).join("/") || "." : dir}${remote ? ` → ${remote}` : ""}`);
/** Each line: the command, then the folder (and the remote) of every push in it. */
const table = (rows) => { for (const [command, ...want] of rows) assert.deepEqual(pushes(command), want, command); };

test("the folder and the remote of a push, in the ways it is written", () => {
  table([
    ["git push", "."],
    ["git push origin main", ". → origin"],
    ["git push -u origin feature/x", ". → origin"],
    ["git push --force-with-lease origin HEAD", ". → origin"],
    ["git push -o ci.skip origin main", ". → origin"],
    ["git push --push-option ci.skip", "."],
    ["git push --repo=fork", ". → fork"],
    ["git push --repo fork", ". → fork"],
    ["git push -- fork main", ". → fork"],
    ["git push https://github.com/demo-work/backend.git main", ". → https://github.com/demo-work/backend.git"],
    ["git push 2>&1 | tail -5", "."],
    ["git push > push.log 2>&1 &", "."],
    ["git --no-pager push", "."],
    ["/usr/bin/git push", "."],
    ["GIT_TERMINAL_PROMPT=0 git push", "."],
    ["timeout 60 git push", "."],
    ["time git push", "."],
    ["env FOO=1 git push", "."],
    ["git push origin \"$BRANCH\"", ". → origin"],
    ["git push origin 'refs/heads/*:refs/heads/*'", ". → origin"],
    ["git -C apps/sales_app push", "apps/sales_app"],
    ["git -C apps -C sales_app push origin main", "apps/sales_app → origin"],
    ["git -C \"mobile app\" push", "mobile app"],
    ["cd \"mobile app\" && git push", "mobile app"],
    ["cd mobile\\ app && git push", "mobile app"],
    ["cd 'mobile app'; git push", "mobile app"],
    ["cd \"it's\" && git push", "it's"],
    ["(cd backend; git push)", "backend"],
    ["(cd backend && git push); git push", "backend", "."],
    ["cd backend && git push && cd .. && git push", "backend", "."],
    ["cd backend && git push && cd - && git push", "backend"],
    ["cd web && cd site && git push", "web/site"],
    ["builtin cd backend && git push", "backend"],
    ["command cd backend && command git push", "backend"],
    ["cd /srv/site && git push", path.resolve("/srv/site")],
    ["cd ~/other && git push", path.join(HOME, "other")],
    ["cd && git push", HOME],
    ["cd backend || exit 1\ngit push", "backend"],
    ["cd backend || cd web; git push", "backend"],
    ["git push && git push --tags", "."],
    ["git push || git push --force", "."],
    ["git -C backend push; git -C web push origin main", "backend", "web → origin"],
    ["for d in backend web; do echo \"$d\"; done; git push", "."],
    ["if git push; then echo done; fi", "."],
    ["{ git push; }", "."],
    ["OUT=$(git push 2>&1); echo \"$OUT\"", "."],
    ["echo \"$(cd backend && git push)\" && git push", "backend", "."],
    ["cd backend | cat; git push", "."],
    ["cd backend & git push", "."],
    ["npm test && # the tests\ngit push", "."],
    ["export PATH=\"$HOME/bin:$PATH\" && git push", "."],
    ["source .venv/bin/activate && git push", "."],
    ["git remote -v && git config user.name && git push", "."],
    ["git status \\\n  && git push", "."],
    ["diff <(git log) <(cat x) ; git push", "."],
    ["echo $((1 + 2)) && git push", "."],
    ["echo ${X:-\"}\"} && git push", "."],
  ]);
});

test("the way Claude writes a commit does not hide the push behind it", () => {
  const commit = "git add -A && git commit -m \"$(cat <<'EOF'\nDon't lose (or \"quote\") the `git push` here $HOME\n\n- a line that ends in \\\nEOF\n)\" && git push";
  assert.deepEqual(pushes(commit), ["."]);
  assert.deepEqual(pushes(`cd backend && ${commit} -u origin main`), ["backend → origin"]);
  assert.deepEqual(pushes("cat > notes.md <<-EOF && git push\n\tgit -C web push\n\tEOF\necho done"), ["."]);
  assert.deepEqual(pushes("cat <<A <<B\ngit push\nA\ngit push\nB\ncd web && git push"), ["web"]);
});

test("what is no push, or only the shell can know, gives no answer", () => {
  table([
    ["git status"], ["git stash push -m wip"], ["git commit -m 'git push'"], ["echo git push"], ["# git push"], ["git log --grep push"],
    ["git lfs push origin main"], ["git subtree push --prefix x origin y"], ["mygit push"], ["npm run git push"],
    ["git -C \"$DIR\" push"], ["cd $DIR && git push"], ["cd \"$(git rev-parse --show-toplevel)\" && git push"], ["cd `pwd` && git push"],
    ["cd app* && git push"], ["cd {backend,web} && git push"], ["cd gone && git push"], ["cd backend web && git push"], ["cd ~sam && git push"],
    ["git push \"$REMOTE\" main"], ["git push $ARGS"],
    ["git -c credential.username=x push"], ["git --git-dir=/x/.git push"], ["GIT_DIR=/x/.git git push"], ["HOME=/x git push"], ["env GIT_CONFIG_GLOBAL=/x git push"],
    ["export GIT_DIR=/x; git push"], ["eval \"$CMD\" && git push"], ["popd && git push"],
    ["git remote set-url origin x && git push"], ["git config user.name x && git push"], ["(git remote add origin x); git push"], ["gh repo create x --source . && git push"],
    ["phd git account demo-work && git push"], ["node bin/cli.mjs git account demo-work && git push"],
    ["if [ -d x ]; then cd backend; else cd web; fi; git push"], ["for d in a b; do cd backend; git push; done"], ["git pull || cd web; git push"],
    ["case $x in a) git push;; esac"], ["f() { git push; }; f"], ["git push \"unclosed"], ["git push )"], ["cat <<EOF && git push\nno end"], ["ssh host 'git push'"],
  ]);
  assert.deepEqual(pushes("cd backend && git push; cd $X && git push; cd /srv/site && git push"), ["backend", path.resolve("/srv/site")], "the ones that are known stay");
  for (const odd of [null, undefined, 7, "", "git push\u00a0", "git\u00a0push", "$", "git push $", "git push \\", "`git push"]) assert.ok(Array.isArray(pushes(odd)));
});

test("a long command is read in a moment", () => {
  const long = `cat > big.txt <<'EOF'\n${"a line with 'quotes' and $(things) (in it\n".repeat(50_000)}EOF\ngit push`;
  const started = performance.now();
  assert.deepEqual(pushes(long), ["."]);
  assert.deepEqual(pushes(`git commit -m "${"push ".repeat(100_000)}" && git push`), ["."]);
  assert.ok(performance.now() - started < 1000);
});
