/**
 * `phd git account` — which account Git uses in this folder, and how to use another one here (lib/gitAccount.mjs).
 *
 * It works without the dashboard, because the account of a folder is a setting of Git. In a linked folder of a computer that
 * is signed in, it also says which account the project uses, and the hooks know it from then on.
 *
 * >>> RESTRICTION: what was typed is repeated only once it is a login name (`isLogin`). A key that was pasted here by mistake
 * must not stand in the output too, and phd never asks for one.
 */
import path from "node:path";
import { parseArgs } from "../args.mjs";
import { clientFor } from "../client.mjs";
import { loadConfig } from "../config.mjs";
import { closedRepository, commonGitDir, repoRoot, repoState } from "../git.mjs";
import { addressFor, askAccounts, chosenFor, fewAtATime, isLogin, knownAccounts, otherAccount, ownIdentity, placeIn, readAccount, sameRepository, setAccount, spoken, whyAskedAgain } from "../gitAccount.mjs";
import { benchContext, isBench, scanBench } from "../index/frappe.mjs";
import { findOnPath } from "../install.mjs";
import { ago, b, dim, Fail, ok, printable, say, shownWidth, warn } from "../log.mjs";
import { sameFolder } from "../masterRepo.mjs";
import { liveLine, plural } from "../progress.mjs";
import { activeLink, benchScope } from "../project.mjs";
import { appLinks, few, findServices, holds, holdsServices, LEFT, masterFolder, whereToLink, wholeHome } from "../services.mjs";
import { readState } from "../state.mjs";
import { ask, interactive, notOpened } from "./context.mjs";

const ALL = "phd git account --all";
const HOW = 'phd git account <login name> --name "Your Name" --email you@example.com';
const row = (label, value) => say(`    ${label.padEnd(13)}${value}`);
const command = (login) => b(`phd git account ${login}`);

const HELP = `
  ${b("phd git account")}: which GitHub or GitLab account Git uses in this folder

    phd git account                   show it, and the one that the project uses
    phd git account <login name>      use this account here. In a terminal it asks for the name and the e-mail
                                      address on your commits, or give them: --name "Your Name" --email you@example.com
    phd git account --all             one line for every service or app in this folder

  The login name is what stands behind github.com/ in the address of your profile.
  Only this folder is changed, never the general settings of Git. phd never asks for a password or a key.
`;

export async function gitAccount(argv, ctx) {
  const args = parseArgs(argv, { string: ["name", "email"], boolean: ["all", "help"] });
  if (args.help || ["-h", "help"].includes(args._[0])) return say(HELP);      // "help" would else be taken for a login name
  const { login, name, email } = typed(args);
  if (!findOnPath("git", ctx.env)) throw new Fail("Git is not installed on this computer", { fix: "install it from https://git-scm.com/downloads, then run the command again" });
  if (args.all) {
    if (login || name || email) throw new Fail("--all only shows the accounts. Each folder gets its own", { fix: `Open the folder of one service or app, then: ${HOW}` });
    return showAll(ctx);
  }
  const root = await repoRoot(ctx.cwd), inside = root && await placeIn(ctx.cwd);
  if (!root && closedRepository(ctx.cwd)) throw notOpened();
  if (inside === null) throw await noRepository(ctx);
  if (login || name || email) await set(ctx, root, inside, { login, name, email }); else await show(ctx, root);
}

/**
 * What to say in a folder without a repository of its own.
 * >>> RULE: `git init` is only for the folder of a service or an app. The rest of a bench holds code of others and the passwords of its sites.
 */
async function noRepository({ cwd, env }) {
  const around = (await benchContext(cwd))?.app ? null : await masterFolder(cwd, env, ALL).catch(() => null);
  if (around?.bench) return new Fail(`Each app in the bench ${printable(path.basename(around.root))} has an account of its own, and this folder is not one of them`, { fix: `Open the folder of one app, then: phd git account\n       ${ALL}     shows every one of them` });
  return new Fail(`${cwd} has no Git repository of its own`, { fix: `Open the folder of one service or app, then: phd git account\n       A new service or app needs a repository first. In its own top folder: git init\n       ${ALL}     shows every one of them, from the folder that holds them` });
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
 * The account chosen for the project of this folder. → `{ app, own, around, name, chosen, old }`, or null when there is nothing to
 * compare: not signed in, not linked, or a dashboard that does not know the question. `old` says how old a kept answer is.
 * `own`: the choice was made for this very folder. >>> RULE: a repository inside a linked folder (`around`) is a new service, and one in a
 * bench a new app, until the dashboard knows it. Taken for the project around it, it was told to go into the repository of that project.
 * A `.phd.json` with the project of the folder around it changes nothing: `phd link` up to 0.3.6 wrote one into a new service or app.
 * @param {{ answers: Map<string, Promise<object | null>>, silent?: boolean }} asked   one question for each project, also when
 *   it has many apps, and none after the first without an answer: thirty services would wait thirty times
 */
async function ofProject({ env, cwd }, dir, asked = { answers: new Map() }) {
  const cfg = loadConfig({ env, cwd }), { link } = activeLink(dir, cfg);
  if (!cfg.url || !cfg.token || !link) return null;
  const id = link.project;
  const kept = () => { asked.silent = true; const last = knownAccounts(readState(env), id); return last && { ...last, old: ago(last.at) }; };
  if (!asked.answers.has(id)) asked.answers.set(id, asked.silent ? kept() : askAccounts({ api: clientFor(cfg, env, { timeoutMs: 8000 }), env, projectId: id }).catch(kept));
  const line = liveLine();
  line.show("  asking the dashboard…");
  const accounts = await asked.answers.get(id), { bench, app: at } = await benchScope(link.root, dir);
  line.clear();
  if (!accounts?.answered) return null;
  const app = at && sameFolder(path.join(bench, "apps", at), dir) ? at : null, above = activeLink(path.dirname(link.root), cfg).link;
  // a second working copy inside the project has the same link rightly
  const astray = !app && above?.project === id && await commonGitDir(link.root) !== await commonGitDir(above.root), linked = !astray && sameFolder(link.root, dir);
  const apart = !app && bench && bench !== link.root && holds(link.root, bench) ? await whereToLink(link.root, bench, env) : null;      // a bench in a master folder that is not linked yet
  const own = app ? Object.hasOwn(accounts.apps, app) : linked, name = app ?? (linked ? readState(env).projects[id]?.name : null) ?? null;
  return { app, own, around: app || linked ? null : apart ?? (astray ? above.root : link.root), apart: !!apart, name, chosen: app && !own ? null : chosenFor(accounts, app), old: accounts.old ?? null };
}

/* ── phd git account ──────────────────────────────────────────────────────────────────── */

const keyWords = (read) => (read.byRule ? "A rule in the settings of Git puts a key into the address of this repository" : "A key stands in the address of this repository, and everybody who can read this folder can use it");
/** The command that puts the address without the key in its place. */
const replaceKey = (read, login) => `git ${read.remote ? `remote set-url ${read.pushUrl ? "--push " : ""}${spoken(printable(read.remote))}` : `config ${spoken(printable(read.setting))}`} ${spoken(printable(addressFor(login, read.addresses[0])))}`;

function accountWords(a) {
  if (a?.kind === "key") return warn("not shown, because a key stands in the address");
  if (a?.kind === "ssh") return "the SSH key on this computer decides it";
  if (a?.kind !== "https") return "none yet, because this folder has no address on GitHub or GitLab";
  if (a.named && !a.login) return "not known, because something else stands in the address where the login name belongs";
  return a.login ? b(a.login) : `not set, so Git takes the one this computer has kept for ${a.host}, or asks`;
}

/** With several addresses: the one that was taken. */
const which = (read) => (read.remotes.length > 1 && read.remote ? dim(`  (the address called ${printable(read.remote)}, one of ${read.remotes.length})`) : "");
/** Is this a bench or a master folder? An app lies in a bench too, and holds no other one. */
const holdsOthers = async (root, env) => !(await benchContext(root))?.app && await holdsServices(root, env);
const OTHERS = `The services or apps in this folder have accounts of their own: ${b(ALL)}`;

/** What Git does in this folder. A busy computer or a network disk can take longer than phd waits. */
async function readHere(root) {
  const read = await readAccount(root);
  if (!read) throw new Fail("Git did not answer in time. Nothing was changed", { fix: "run the command again. When it happens again, try git status in this folder" });
  return read;
}

async function show(ctx, root) {
  const read = await readHere(root), project = await ofProject(ctx, root), a = read.addresses[0], chosen = project?.chosen;
  say(`\n  ${b(printable(project?.name ?? path.basename(root)))}  ${dim(root)}\n`);
  if (a?.repository) row("repository", `${a.repository}${which(read)}`);
  row("account", accountWords(a));
  const here = sameRepository(a, chosen), other = otherAccount(read, chosen), alone = !!project?.around && !here;
  if (alone) row("project", "none of its own yet");
  else if (project) row("project", !chosen ? "no account is chosen in the dashboard" : `${b(chosen.account)}${other ? warn(", another account than this folder uses") : here && a.login ? ", the same" : here ? "" : ` for ${chosen.repository ?? "its repository"}`}${project.old ? dim(`  (from ${project.old}, because the dashboard did not answer)`) : ""}`);
  row("name", read.name ? printable(read.name) : "not set");
  row("e-mail", read.email ? printable(read.email) : "not set");
  say("");
  if (a?.kind === "other" && !wholeHome(root, ctx.env)) say(`  ${await holdsOthers(root, ctx.env) ? OTHERS : `To put it on GitHub: ${command((!alone && chosen?.account) || "<login name>")}. It says each step.`}\n`);
  if (read.guessed) say(`  A push goes to this address only when you name it: ${b(pushThere(read))}\n`);
  if (a?.kind === "key") say(`  ${warn("!")} ${keyWords(read)}.\n    Put the address without it in its place: ${b(replaceKey(read, chosen?.account ?? "<login name>"))}\n    Then delete that key on ${a.host}.\n`);
  else if (chosen && here && a.kind === "https" && (other || !a.login)) say(`  To use ${chosen.account} in this folder: ${command(chosen.account)}\n`);
}

/* ── phd git account <login> ──────────────────────────────────────────────────────────── */

/** `inside`: the folder of the repository that the person is in, "" in its top folder. What is changed is the repository, so it is named then. */
async function set(ctx, root, inside, { login, name, email }) {
  const read = await readHere(root), a = read.addresses[0];
  // The settings files of a person can be on GitHub, so an address there keeps its account. Without one, the next words would lead everything there.
  const house = a?.kind === "other" && wholeHome(root, ctx.env);
  if (login && house) throw new Fail(`This is ${house}, with everything that you have on this computer. Nothing was changed`, { fix: `open the folder of one service or app, then: ${HOW}` });
  if (login && a?.kind === "key") throw new Fail(`${keyWords(read)}. phd did not change anything`, { fix: `${replaceKey(read, login)}\n       Then delete that key on ${a.host}, and run the command again` });
  if (login && interactive()) ({ name, email } = await missing(root, read, { name, email }));
  const { now, set: done } = await setAccount(root, { login, name, email });
  const own = await ownIdentity(root), general = dim("  (from the general settings of Git on this computer)");

  const where = inside ? printable(path.basename(root)) : "this folder";
  if (done) say(`\n  ${ok("✓")} Git now uses ${b(now.login)} in ${where}  ${dim(now.addresses[0].repository)}${which(now)}`);
  else if (name || email) say(`\n  ${ok("✓")} Saved for the commits of ${where}`);
  say("");
  row("name", now.name ? `${printable(now.name)}${own.name ? "" : general}` : 'not set. Git needs one before the first commit: phd git account --name "Your Name"');
  row("e-mail", now.email ? `${printable(now.email)}${own.email ? "" : general}` : "not set. Git needs one before the first commit: phd git account --email you@example.com");
  say(done || name || email ? `\n  Only ${where} was changed.${inside ? ` ${printable(inside)} has no Git repository of its own and belongs to it.` : ""}` : "\n  Nothing was changed.");
  if (login && !done) return await notSet(ctx, root, login, read);
  if (!done) return say("");
  // An app that came with its account in the address, as on a second computer, has nobody who keeps the password either
  const asks = AGAIN[await whyAskedAgain(root, now.addresses[0])];
  if (now.login !== read.login) say(`  Do the first push with this account yourself, in a terminal${now.guessed ? `: ${b(pushThere(now))}` : "."}\n${await aboutPassword(root, now.login, now.addresses[0])}`);
  else if (asks) say(`\n${asks}`);
  const project = await ofProject(ctx, root);      // asked after the change, so that the hooks know it before the next push
  if (otherAccount(now, project?.chosen)) say(`\n  ${warn("!")} The dashboard has ${b(project.chosen.account)} for ${printable(project.name ?? "this project")}. If ${now.login} is right, an owner\n    chooses it there, under ${project.app ? "Code, Frappe" : "Overview, Edit"}.`);
  say("");
}

const pushThere = (read) => `git push ${spoken(printable(read.remote))}`;
/**
 * What to do when Git asks for a password at this address.
 * >>> RULE: say as whom to sign in. GitHub goes by the token and not by the name in front of it, so a token made while the
 * browser is signed in as somebody else sends the push out as the wrong account again. The new kind of token reaches what a person
 * or a company of theirs owns. For a repository that another person shares, GitHub offers only the old kind.
 * >>> RULE: never say who keeps it without a look, see `whyAskedAgain`. The line that is shown helps for this repository only.
 */
async function aboutPassword(root, login, a) {
  const owner = printable(a.path.split("/")[1] ?? ""), own = !owner || owner.toLowerCase() === login.toLowerCase();
  const which = own ? "Choose this repository there, and Contents: Read and write."
    : `Choose ${owner} under Resource owner, then this repository, and Contents: Read and write.\n  If ${owner} is not in that list, open https://github.com/settings/tokens/new instead, and tick repo.`;
  const asks = AGAIN[await whyAskedAgain(root, a)];
  return `  When Git asks for a password, put in a personal access token of ${login}, not the password of the website.\n`
    + (a.host === "github.com" ? `  To make one, sign in to GitHub as ${login} and open https://github.com/settings/personal-access-tokens\n  ${which}\n` : "")
    + "  phd and Claude never see it."
    + (asks ? `\n\n${asks}` : "");
}
const IN_MEMORY = ['"cache --timeout=36000"', "With this line Git keeps it for up to ten hours, in memory only."];
/** The program that comes with Git and keeps a password on this computer. */
const KEEPER = { darwin: ["osxkeychain", "With this line Keychain keeps it."], win32: ["manager", "With this line Windows keeps it."] }[process.platform] ?? IN_MEMORY;
const again = (why, [program, result]) => `  ${warn("!")} ${why}\n    ${result} Run it in this folder before the push:\n      ${b(`git config credential.helper ${program}`)}`;
const AGAIN = {
  none: again("Git on this computer keeps no password, so it asks at every push, and Claude cannot push.", IN_MEMORY),
  gh: again("The GitHub program gh answers Git on this computer, but only for the account that is active in it.\n    It keeps no token of another one. Git then asks at every push, and Claude cannot push.", KEEPER),
};

/** The login name could not be set: why, and each step to where it can. */
async function notSet(ctx, root, login, read) {
  process.exitCode = 1;
  const a = read.addresses[0], why = (what) => `\n  ${warn("!")} The account was not set, because this folder has ${what}`;
  if (a?.kind === "ssh") {
    // `git@github-work:…` is a name from ~/.ssh/config. The dashboard may know the repository, else the name itself tells the service
    const service = /git(?:hub|lab)/i.exec(a.host)?.[0].toLowerCase(), chosen = (await ofProject(ctx, root))?.chosen?.repository;
    const place = (address) => address.slice(address.indexOf("/")).replace(/\.git$/i, "").toLowerCase(), known = chosen && place(chosen) === place(a.path) ? chosen : null;
    const to = a.host.includes(".") ? `${a.host}${a.path}` : known ?? (service ? `${service}.com${a.path}` : "github.com/<owner>/<repository>.git");
    say(`${why("an address with an SSH key, and that key decides it")}.\n    With an address like this one, the login name decides:\n      ${b(`git remote ${read.remote ? `set-url ${spoken(printable(read.remote))}` : "add origin"} ${spoken(printable(`https://${login}@${to}`))}`)}\n`);
    return say(`${await aboutPassword(root, login, { protocol: "https", host: to.split("/")[0], path: to.includes("<") ? "" : to.slice(to.indexOf("/")) })}\n`);
  }
  // >>> RULE: a bench gets no steps. The repository that the dashboard has for it is the one of its project app, and the whole bench would go there.
  if ((await benchContext(root))?.app === null) return say(`${why("no address on GitHub or GitLab")}.\n    It is a bench, and each app in it has an account of its own.\n    Open the folder of one app, then: ${command(login)}\n    ${b(ALL)} shows every one of them.\n`);
  const project = await ofProject(ctx, root), known = project?.own ? project.chosen?.repository : null, own = known ?? `github.com/${login}/${nameOnline(root)}`;
  const host = own.split("/")[0], at = own.slice(host.length + 1), site = host === "github.com" ? "GitHub" : host;
  const { branch, lastCommit } = await repoState(root);
  // >>> RULE: the name of the branch is read, never assumed. An app from `bench new-app` can be on `version-16`
  const remote = ["origin", host.replace(/\.[^.]*$/, ""), "online"].find((n) => !read.remotes.includes(n)) ?? "online";
  say(`${why("no address on GitHub or GitLab yet")}.\n    To put it on ${site} as ${login}:\n`);
  say(`    1. In the browser, signed in as ${login}, ${known ? `make the repository ${b(at)}, if it is not there yet.\n      ` : `open https://github.com/new\n       Make a repository with the name ${b(nameOnline(root))}.`} Leave it empty: no README and no other file.`);
  say("       Choose Private, unless everybody may read the code.");
  say(`    2. In this folder: ${b(`git remote add ${remote} ${spoken(printable(`https://${login}@${own}.git`))}`)}`);
  say(`    3. ${lastCommit ? "Then" : "After the first commit"}, in a terminal: ${b(`git push -u ${remote} ${branch ? spoken(printable(branch)) : "<branch>"}`)}`);
  say(`\n${await aboutPassword(root, login, { protocol: "https", host, path: `/${at}.git` })}`);
  if (project) say(`\n  Afterwards run ${project.around ? `${b("phd link --all")} in the folder ${printable(path.basename(project.around))}. It makes ${project.apart ? "one project for the bench with all its apps" : "a project for this one"}.` : `${b("phd git")} here. Then the dashboard knows the address, and you can choose the account there.`}`);
  if (await holdsOthers(root, ctx.env)) say(`\n  ${OTHERS}`);
  say("");
}
/** A name for the repository as GitHub takes it. It writes a dash for everything else. */
const nameOnline = (root) => path.basename(root).replace(/[^\w.-]+/g, "-").replace(/^[.-]+|[.-]+$/g, "") || "my-repository";

const STOPPED = Symbol("Ctrl+D or Ctrl+C");
/** The name and the address on commits, when they were not typed and this repository has none of its own. Return keeps what Git uses now. */
async function missing(root, read, { name, email }) {
  const own = await ownIdentity(root);
  if ((name || own.name) && (email || own.email)) return { name, email };
  say("\n  Every commit from this folder carries a name and an e-mail address. Return keeps what stands in brackets.\n");
  const question = async (what, now, good, again) => {
    for (;;) {
      const answer = await ask(`  ${what}${now ? ` [${printable(now)}]` : ""}: `, { ended: STOPPED });
      if (answer === STOPPED) throw new Fail("Nothing was changed");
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

/**
 * The folders whose account is shown: this one when it is a repository, then its services. Of a bench they are its own apps, wherever it lies.
 * >>> RULE: they are found as `phd link --all` finds them (lib/services.mjs). A person links them first and looks here next.
 */
async function foldersOf(ctx) {
  const master = await masterFolder(ctx.cwd, ctx.env, ALL), found = master.bench ? { services: [{ rel: "" }], left: [] } : await findServices(master);
  const rels = master.repository ? [""] : [], left = [], stock = new Set();
  let benches = 0;
  for (const f of [...found.services, ...found.left]) {
    // One that Git does not open has an account too. Its line says what to do.
    if (f.why && !["bench", "closed"].includes(f.why)) { left.push(f); continue; }
    if (!await isBench(path.join(master.root, f.rel))) { rels.push(f.rel); continue; }
    // The repository of a bench is made for the files of phd, so there is nothing to choose for it before it has an address
    if (f.address) rels.push(f.rel);
    const apps = (await scanBench(path.join(master.root, f.rel))).apps, own = apps.filter((a) => !a.core), at = (rel) => path.posix.join(f.rel, rel);
    rels.push(...own.map((a) => at(`apps/${a.name}`)));
    left.push(...(await appLinks(path.join(master.root, f.rel))).map((l) => ({ why: "link", rel: at(l.rel) })), ...(own.length || master.bench ? [] : [{ rel: f.rel, why: "bench" }]));
    for (const a of apps) if (a.core) stock.add(a.name);
    benches++;
  }
  return { ...master, benches, folders: rels.map((rel) => ({ rel, dir: path.join(master.root, rel) })), left, stock: [...stock] };
}

/** What is left out, and why. */
function sayLeft(left) {
  if (left.length) say(`\n  ${b("Left out")}`);
  for (const l of few(left)) say(`    ${l.more ? `${plural(l.more, "more folder")}: for the same reason` : `${printable(l.rel)}: ${l.why === "copy" ? `another copy of ${l.of ? printable(l.of) : "this folder"}, with the same account` : LEFT[l.why]}`}`);
}

async function showAll(ctx) {
  const { root: top, bench, benches, folders, left, stock } = await foldersOf(ctx), below = folders.filter((f) => f.rel).length;
  if (!folders.length) sayLeft(left);
  if (!folders.length) throw new Fail(`${printable(top)} holds no ${bench ? "app of your own" : "folder with a Git repository of its own"}`, { fix: `Open the folder that holds the services or apps, then: ${ALL}` });

  const asked = { answers: new Map() };
  const rows = await fewAtATime(folders, async ({ rel, dir }) => {
    const read = await readAccount(dir), project = await ofProject(ctx, dir, asked), a = read?.addresses[0], chosen = project?.chosen;
    const short = !read ? "Git gave no answer" : a?.kind === "key" ? "a key" : a?.kind === "ssh" ? "SSH key" : a?.kind === "https" ? a.login ?? (a.named ? "not known" : "not set") : "no address";
    return { dir, folder: printable(rel) || "this folder", short, repository: a?.repository ? `${a.repository}${read.remotes.length > 1 && read.remote ? ` (${printable(read.remote)})` : ""}` : "", chosen, other: read && otherAccount(read, chosen), same: sameRepository(a, chosen) && !!a.login, open: sameRepository(a, chosen) && a.kind === "https" && !a.login, key: a?.kind === "key", silent: !read };
  });
  const wide = (what) => Math.max(...rows.map((r) => shownWidth(r[what]))) + 3, column = (r, what) => r[what] + " ".repeat(wide(what) - shownWidth(r[what]));
  say(`\n  ${b(printable(path.basename(top)))} ${bench ? `holds ${plural(below, "app")} of your own` : below ? `holds ${benches ? plural(below, "app", "services and apps") : plural(below, "service")} with a Git repository` : "is one Git repository for everything"}\n`);
  for (const r of rows) {
    say(`  ${r.other || r.key || r.silent ? warn("!") : r.same ? ok("✓") : dim("–")} ${column(r, "folder")}${column(r, "short")}${dim(r.repository)}`);
    const there = path.relative(ctx.cwd, r.dir).replace(/^-/, "./-"), go = there ? `cd ${spoken(printable(there))} && ` : "";
    if (r.other || r.open) say(`      the project uses ${b(r.chosen.account)}. To use it there: ${b(`${go}phd git account ${r.chosen.account}`)}`);
    if (r.key || r.silent) say(`      ${r.key ? "a key stands in the address. " : ""}What to do: ${b(`${go}phd git account`)}`);
  }
  sayLeft(left);
  if (stock.length) say(dim(`\n  Left out, because they are apps of Frappe itself: ${printable(stock.join(", "))}`));
  say(`\n  To choose an account for one of them, open its folder and run ${b("phd git account <login name>")}\n`);
}
