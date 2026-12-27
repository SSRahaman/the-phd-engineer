/**
 * `phd git account` — which account Git uses in this folder, and how to use another one here (lib/gitAccount.mjs).
 *
 * It works without the dashboard, because the account of a folder is a setting of Git. In a linked folder of a computer that
 * is signed in, it also says which account the project uses, and the hooks know it from then on.
 *
 * >>> RESTRICTION: what was typed is repeated only once it is a login name (`isLogin`). A key that was pasted here by mistake
 * must not stand in the output too, and phd never asks for one.
 */
import { existsSync, readdirSync, realpathSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "../args.mjs";
import { clientFor } from "../client.mjs";
import { loadConfig } from "../config.mjs";
import { repoRoot } from "../git.mjs";
import { addressFor, appIn, askAccounts, chosenFor, fewAtATime, isLogin, knownAccounts, otherAccount, ownIdentity, readAccount, sameRepository, setAccount, spoken } from "../gitAccount.mjs";
import { benchContext, scanBench } from "../index/frappe.mjs";
import { IGNORE } from "../index/walk.mjs";
import { ago, b, dim, Fail, ok, printable, say, warn } from "../log.mjs";
import { home } from "../paths.mjs";
import { activeLink } from "../project.mjs";
import { readState } from "../state.mjs";
import { ask, interactive } from "./context.mjs";

const MOST_FOLDERS = 30, DEEP = 3;
const HOW = 'phd git account <login name> --name "Your Name" --email you@example.com';
const row = (label, value) => say(`    ${label.padEnd(13)}${value}`);
const command = (login) => b(`phd git account ${login}`);

export async function gitAccount(argv, ctx) {
  const args = parseArgs(argv, { string: ["name", "email"], boolean: ["all"] });
  const { login, name, email } = typed(args);
  if (args.all) {
    if (login || name || email) throw new Fail("--all only shows the accounts. Each folder gets its own", { fix: `Open the folder of one service or app, then: ${HOW}` });
    return showAll(ctx);
  }
  const root = await repoRoot(ctx.cwd);
  if (!root) throw new Fail(`${ctx.cwd} has no Git repository of its own`, { fix: "Open the folder of one service or app, then: phd git account\n       phd git account --all     shows every one of them, from the folder that holds them" });
  if (login || name || email) await set(ctx, root, { login, name, email }); else await show(ctx, root);
}

/* ── what was typed ───────────────────────────────────────────────────────────────────── */

const NAME = /^[^<>\p{Cc}]{1,120}$/u, EMAIL = /^[^\s<>@"]+@[^\s<>@"]+$/;
const isName = (s) => NAME.test(s) && !!s.trim() && printable(s) === s, isEmail = (s) => EMAIL.test(s) && s.length <= 254 && printable(s) === s;

function typed(args) {
  if (args._.length > 1) throw new Fail("That is more than one login name. A name with a space in it needs quotes", { fix: HOW });
  const login = args._[0]?.trim().replace(/^@/, "") ?? null;
  const which = "The login name is what stands behind github.com/ in the address of your profile";
  if (login !== null && isEmail(login)) throw new Fail("That is an e-mail address, not a login name", { fix: `${HOW}\n       ${which}` });
  if (/\s/.test(login ?? "")) throw new Fail("A login name has no space in it. The name on your commits goes behind --name", { fix: `${HOW}\n       ${which}` });
  if (login !== null && !isLogin(login)) throw new Fail("That is no login name. If it was a key, it was not used or kept by phd. Delete that key on GitHub or GitLab, because your terminal remembers what is typed", { fix: `${HOW}\n       ${which}` });
  if (args.name !== undefined && !isName(args.name)) throw new Fail("--name needs the name that stands on your commits, without < and >", { fix: HOW });
  if (args.email !== undefined && !isEmail(args.email)) throw new Fail("--email needs an e-mail address", { fix: HOW });
  return { login, name: args.name?.trim() ?? null, email: args.email ?? null };
}

/* ── what the dashboard says ──────────────────────────────────────────────────────────── */

/**
 * The account chosen for the project of this folder. → `{ link, app, name, chosen, old }`, or null when there is nothing to
 * compare: not signed in, not linked, or a dashboard that does not know the question. `old` says how old a kept answer is.
 * @param {{ answers: Map<string, Promise<object | null>>, silent?: boolean }} asked   one question for each project, also when
 *   it has many apps, and none after the first without an answer: thirty services would wait thirty times
 */
async function ofProject({ env, cwd }, dir, asked = { answers: new Map() }) {
  const cfg = loadConfig({ env, cwd }), { link } = activeLink(dir, cfg);
  if (!cfg.url || !cfg.token || !link) return null;
  const id = link.project;
  const kept = () => { asked.silent = true; const last = knownAccounts(readState(env), id); return last && { ...last, old: ago(last.at) }; };
  if (!asked.answers.has(id)) asked.answers.set(id, asked.silent ? kept() : askAccounts({ api: clientFor(cfg, env, { timeoutMs: 8000 }), env, projectId: id }).catch(kept));
  const accounts = await asked.answers.get(id), app = appIn(link, dir);
  if (!accounts?.answered) return null;
  return { app, name: app ?? readState(env).projects[id]?.name ?? null, chosen: chosenFor(accounts, app), old: accounts.old ?? null };
}

/* ── phd git account ──────────────────────────────────────────────────────────────────── */

const keyWords = (read) => (read.byRule ? "A rule in the settings of Git puts a key into the address of this repository" : "A key stands in the address of this repository, and everybody who can read this folder can use it");
/** The command that puts the address without the key in its place. */
const replaceKey = (read, login) => `git ${read.remote ? `remote set-url ${read.pushUrl ? "--push " : ""}${spoken(printable(read.remote))}` : `config ${spoken(printable(read.setting))}`} ${spoken(printable(addressFor(login, read.addresses[0])))}`;

function accountWords(a) {
  if (a?.kind === "key") return warn("not shown, because a key stands in the address");
  if (a?.kind === "ssh") return "the SSH key on this computer decides it";
  if (a?.kind !== "https") return "none yet, because this folder has no address on GitHub or GitLab";
  return a.login ? b(a.login) : `not set, so Git takes the one this computer has kept for ${a.host}, or asks`;
}

async function show(ctx, root) {
  const read = await readAccount(root), project = await ofProject(ctx, root), a = read.addresses[0], chosen = project?.chosen;
  say(`\n  ${b(printable(project?.name ?? path.basename(root)))}  ${dim(root)}\n`);
  if (a?.repository) row("repository", a.repository);
  row("account", accountWords(a));
  const here = sameRepository(a, chosen), other = otherAccount(read, chosen);
  if (project) row("project", !chosen ? "no account is chosen in the dashboard" : `${b(chosen.account)}${other ? warn(", another account than this folder uses") : here && a.login ? ", the same" : here ? "" : ` for ${chosen.repository ?? "its repository"}`}${project.old ? dim(`  (from ${project.old}, because the dashboard did not answer)`) : ""}`);
  row("name", read.name ? printable(read.name) : "not set");
  row("e-mail", read.email ? printable(read.email) : "not set");
  say("");
  if (a?.kind === "other" && (await benchContext(root) || repositoriesBelow(root).length)) say(`  The services or apps in this folder have accounts of their own: ${b("phd git account --all")}\n`);
  if (a?.kind === "key") say(`  ${warn("!")} ${keyWords(read)}.\n    Put the address without it in its place: ${b(replaceKey(read, chosen?.account ?? "<login name>"))}\n    Then delete that key on ${a.host}.\n`);
  else if (chosen && here && a.kind === "https" && (other || !a.login)) say(`  To use ${chosen.account} in this folder: ${command(chosen.account)}\n`);
}

/* ── phd git account <login> ──────────────────────────────────────────────────────────── */

async function set(ctx, root, { login, name, email }) {
  const read = await readAccount(root), a = read.addresses[0];
  if (login && a?.kind === "key") throw new Fail(`${keyWords(read)}. phd did not change anything`, { fix: `${replaceKey(read, login)}\n       Then delete that key on ${a.host}, and run the command again` });
  if (login && interactive()) ({ name, email } = await missing(root, read, { name, email }));
  const { now, set: done } = await setAccount(root, { login, name, email });
  const own = await ownIdentity(root), general = dim("  (from the general settings of Git on this computer)");

  say(done ? `\n  ${ok("✓")} Git now uses ${b(now.login)} in this folder  ${dim(now.addresses[0].repository)}` : name || email ? `\n  ${ok("✓")} Saved for the commits of this folder` : "");
  if (login && !done) {
    say(`  ${warn("!")} The account was not set, because ${a?.kind === "ssh" ? "this folder has an address with an SSH key, and that key decides it" : "this folder has no address on GitHub or GitLab yet"}.`);
    const project = await ofProject(ctx, root), repository = a?.host?.includes(".") ? `${a.host}${a.path}` : project?.chosen?.repository;
    say(`    ${a?.kind === "ssh" ? "With an address like this one, the login name decides" : "Once the repository is on GitHub or GitLab, this gives the folder its address and its account"}:\n      ${b(`git remote ${a?.kind === "ssh" && read.remote ? `set-url ${spoken(printable(read.remote))}` : "add origin"} ${spoken(printable(`https://${login}@${repository ?? "github.com/<owner>/<repository>.git"}`))}`)}`);
    process.exitCode = 1;
  }
  say("");
  row("name", now.name ? `${printable(now.name)}${own.name ? "" : general}` : 'not set. Git needs one before the first commit: phd git account --name "Your Name"');
  row("e-mail", now.email ? `${printable(now.email)}${own.email ? "" : general}` : "not set. Git needs one before the first commit: phd git account --email you@example.com");
  say(done || name || email ? "\n  Only this folder was changed." : "\n  Nothing was changed.");
  if (!done) return say("");
  if (now.login !== read.login) say(`  Do the first push with this account yourself, in a terminal. Git asks for a password there. Put in a\n  personal access token of ${now.login}, not the password of the website. phd and Claude never see it.`);
  const project = await ofProject(ctx, root);      // asked after the change, so that the hooks know it before the next push
  if (otherAccount(now, project?.chosen)) say(`\n  ${warn("!")} The dashboard has ${b(project.chosen.account)} for ${printable(project.name ?? "this project")}. If ${now.login} is right, an owner chooses it there.`);
  say("");
}

/** The name and the address on commits, when they were not typed and this repository has none of its own. Return keeps what Git uses now. */
async function missing(root, read, { name, email }) {
  const own = await ownIdentity(root);
  if ((name || own.name) && (email || own.email)) return { name, email };
  say("\n  Every commit from this folder carries a name and an e-mail address. Return keeps what stands in brackets.\n");
  const question = async (what, now, good, again) => {
    for (;;) {
      const answer = await ask(`  ${what}${now ? ` [${printable(now)}]` : ""}: `);
      if (!answer || good(answer)) return answer || null;
      say(`  ${again}`);
    }
  };
  return {
    name: name ?? (own.name ? null : await question("Name", read.name, isName, "A name without < and >.")),
    email: email ?? (own.email ? null : await question("E-mail", read.email, isEmail, "That is no e-mail address. One looks like you@example.com.")),
  };
}

/* ── phd git account --all ────────────────────────────────────────────────────────────── */

/** The folders below with a Git repository of their own: three levels down, and not inside one that was found. */
function repositoriesBelow(top) {
  const found = [];
  const look = (dir, left) => {
    let entries = [];
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const { name } of entries.filter((d) => d.isDirectory() && !d.name.startsWith(".") && !IGNORE.has(d.name)).sort((x, y) => x.name.localeCompare(y.name))) {
      const at = path.join(dir, name);
      if (existsSync(path.join(at, ".git"))) found.push(at); else if (left > 1) look(at, left - 1);
    }
  };
  look(top, DEEP);
  return found;
}

async function showAll(ctx) {
  const real = (dir) => { try { return realpathSync(dir); } catch { return dir; } };
  const bench = await benchContext(ctx.cwd), top = bench?.bench ?? ctx.cwd;
  if (!bench && [real(home(ctx.env)), path.parse(top).root].includes(real(top))) throw new Fail("This is meant for the folder of one product, not for all folders of this computer", { fix: "Open the folder that holds the services, then: phd git account --all" });
  const apps = bench ? (await scanBench(top))?.apps ?? [] : [];
  const folders = bench ? apps.filter((a) => !a.core).map((a) => path.join(top, "apps", a.name)) : [...(existsSync(path.join(top, ".git")) ? [top] : []), ...repositoriesBelow(top)];
  if (!folders.length) throw new Fail(`${top} holds no ${bench ? "app of your own" : "folder with a Git repository of its own"}`, { fix: "Open the folder that holds the services or apps, then: phd git account --all" });

  const asked = { answers: new Map() };
  const rows = await fewAtATime(folders.slice(0, MOST_FOLDERS), async (dir) => {
    const read = await readAccount(dir), project = await ofProject(ctx, dir, asked), a = read?.addresses[0], chosen = project?.chosen;
    const short = !read ? "no repository" : a?.kind === "key" ? "a key" : a?.kind === "ssh" ? "SSH key" : a?.kind === "https" ? a.login ?? "not set" : "no address";
    return { dir, folder: printable(path.relative(top, dir).split(path.sep).join("/")) || "this folder", short, repository: a?.repository ?? "", chosen, other: read && otherAccount(read, chosen), same: sameRepository(a, chosen) && !!a.login, open: sameRepository(a, chosen) && a.kind === "https" && !a.login, key: a?.kind === "key" };
  });
  const wide = (what) => Math.max(...rows.map((r) => r[what].length)) + 3;
  say(`\n  ${b(printable(path.basename(top)))} holds ${folders.length} ${bench ? "app" : "folder"}${folders.length === 1 ? "" : "s"} ${bench ? "of your own" : "with a Git repository"}\n`);
  for (const r of rows) {
    say(`  ${r.other || r.key ? warn("!") : r.same ? ok("✓") : dim("–")} ${r.folder.padEnd(wide("folder"))}${r.short.padEnd(wide("short"))}${dim(r.repository)}`);
    const there = path.relative(ctx.cwd, r.dir).replace(/^-/, "./-"), go = there ? `cd ${spoken(printable(there))} && ` : "";
    if (r.other || r.open) say(`      the project uses ${b(r.chosen.account)}. To use it there: ${b(`${go}phd git account ${r.chosen.account}`)}`);
    if (r.key) say(`      a key stands in the address. What to do: ${b(`${go}phd git account`)}`);
  }
  if (folders.length > MOST_FOLDERS) say(dim(`    … and ${folders.length - MOST_FOLDERS} more`));
  const stock = apps.filter((a) => a.core).map((a) => a.name);
  if (stock.length) say(dim(`\n  Left out, because they are apps of Frappe itself: ${printable(stock.join(", "))}`));
  say(`\n  To choose an account for one of them, open its folder and run ${b("phd git account <login name>")}\n`);
}
