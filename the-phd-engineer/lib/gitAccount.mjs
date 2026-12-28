/**
 * Which account does Git use in a folder, and is it the one of the project? `phd git account`, the line in the
 * brief of a session, the word before a push, `phd status` and the Git snapshot all ask here (#card1612).
 *
 * >>> RESTRICTION (keys): phd reads, shows, sets and sends the NAME of an account and nothing else. An address can hold
 * a key (`https://ghp_…@github.com/…`, as `bench get-app` may leave it). Such an address is not printed, not changed, not
 * kept and not sent, and what Git says about it is dropped. What stands before the @ and is not plainly a login name
 * counts as a key.
 *
 * >>> RULE: only this repository. Nothing here writes the person's general settings of Git, and nothing asks a remote.
 *
 * >>> RULE: unknown is never a warning. An SSH key decides the account by itself, and without a name in the settings the
 * Mac's Keychain or a question does. Then nothing is said. Neither is it for another repository than the project's: a
 * fork is pushed with an account of its own.
 *
 * lib/git.mjs only reads. What writes is here: `setAccount`.
 */
import { execFile } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import path from "node:path";
import { isGone } from "./api.mjs";
import { loadConfig } from "./config.mjs";
import { gitEnv, SAFE_CONFIG } from "./git.mjs";
import { isAppName } from "./index/frappe.mjs";
import { Fail, printable } from "./log.mjs";
import { home } from "./paths.mjs";
import { activeLink, benchScope } from "./project.mjs";
import { pushesIn } from "./pushCommand.mjs";
import { KEY, withoutAlias } from "./remoteUrl.mjs";
import { projectState, readState, updateState } from "./state.mjs";

const DAY = 24 * 60 * 60_000;
const GOOD_FOR = 7 * DAY;        // a session can stay open for days. After a week without an answer nobody knows
/** `work` for each of `list`, four at a time: Git and the dashboard are asked for up to 30 folders. → the answers, in order */
export async function fewAtATime(list, work) {
  const out = [];
  for (let n = 0; n < list.length; n += 4) out.push(...await Promise.all(list.slice(n, n + 4).map(work)));
  return out;
}

/* ── names and addresses ──────────────────────────────────────────────────────────────── */

/** Names that tools write in front of a key, or in its place. GitHub goes by the key alone then, so they say nothing about the account. */
const NOBODY = /^(?:git|token|oauth2|private-token|x-(?:access-token|token-auth|oauth-basic))$/i;
/** A login name as GitHub, GitLab and Bitbucket have them. >>> Whatever looks like a key is none: it would be shown and sent. */
export const isLogin = (s) => typeof s === "string" && /^[A-Za-z0-9_](?:[A-Za-z0-9._-]{0,37}[A-Za-z0-9_-])?$/.test(s) && !KEY.test(s) && !NOBODY.test(s);
/** No login name, and no key either. With a `:` in it there is a password behind the name. */
const saysNobody = (s) => NOBODY.test(s) || (/^[^\s:@]+@[^\s:@]+\.[^\s:@]+$/.test(s) && !KEY.test(s));

/**
 * The parts of a remote's address. → `{ kind, login, named, protocol, host, path }`, where `kind` is
 * "https" (or http: Git asks for a login name and a key), "key" (one stands in the address), "ssh" or "other" (a folder).
 * `named`: a name stands in front of the host. Git goes by it whatever the settings say, also where it is no login name.
 * >>> RULE: an `@` behind the host means that the address was put together wrongly. A key can stand anywhere in it, so nothing of it is told.
 */
export function addressParts(url) {
  const s = withoutAlias(String(url ?? "").trim()), nowhere = { kind: "other", login: null, protocol: null, host: null, path: null };
  const web = /^(https?):\/\/((?:[^/?#\s]*@)?[\p{L}\p{N}._:[\]-]+)(\/[^?#\s]*)?$/iu.exec(s);
  if (web) {
    if (web[3]?.includes("@")) return nowhere;
    const at = web[2].lastIndexOf("@"), before = web[2].slice(0, Math.max(at, 0));
    let name = before;
    try { name = decodeURIComponent(before); } catch { /* then it is no login name */ }
    return { kind: at > 0 && !isLogin(name) && !saysNobody(name) ? "key" : "https", login: isLogin(name) ? name : null, named: at > 0, protocol: web[1].toLowerCase(), host: web[2].slice(at + 1).toLowerCase(), path: web[3] ?? "" };
  }
  const ssh = /^(?:ssh|git\+ssh|ssh\+git):\/\/(?:[^@/\s]*@)?([^/:\s]+)(?::\d+)?\/(\S+)$/i.exec(s) ?? /^(?:[^@/:\s]+@)?([A-Za-z0-9._-]{2,}):(?!\/\/)(\S+)$/.exec(s);
  if (ssh && !ssh[2].includes("@")) return { kind: "ssh", login: null, protocol: "ssh", host: ssh[1].toLowerCase(), path: `/${ssh[2].replace(/^\/+/, "")}` };
  return nowhere;
}

/** `github.com/demo-work/backend`: how the dashboard names a repository, and all that is shown of an address. */
const repositoryOf = ({ host, path: at }) => (host ? printable(`${host}${at.replace(/\/+$/, "").replace(/\.git$/i, "")}`) : null);
const same = (a, b) => !!a && !!b && a.toLowerCase() === b.toLowerCase();
/**
 * A name, a folder or an address in a command that a person or Claude may copy: in quotes when it has to be.
 * >>> RESTRICTION: it can come from a repository that somebody else wrote. In single quotes a shell starts nothing.
 */
export const spoken = (s) => (/^[\p{L}\p{N}\p{M}._/:@+-][\p{L}\p{N}\p{M}._/~:@+-]*$/u.test(s) ? s : /["$`\\!]/.test(s) ? `'${s.replaceAll("'", "'\\''")}'` : `"${s}"`);
/** The address with this login name in front of the host. */
export const addressFor = (login, a) => `${a.protocol === "http" ? "http" : "https"}://${login}@${a.host}${a.path}`;

/* ── what Git does in a folder ────────────────────────────────────────────────────────── */

/** Run Git. → what it printed, or null when it failed. Its complaint is dropped: it can quote an address with a key. */
function git(cwd, args, { input = "", emptyOn = [] } = {}) {
  return new Promise((resolve) => {
    const child = execFile("git", [...SAFE_CONFIG, ...args], { cwd, env: gitEnv(), timeout: 5000, maxBuffer: 8 << 20, windowsHide: true },
      (error, stdout) => resolve(!error ? String(stdout) : emptyOn.includes(error.code) ? "" : null));
    child.stdin?.on("error", () => {});
    child.stdin?.end(input);
  });
}

const SETTINGS = "^(remote\\.pushdefault|remote\\..*\\.(url|pushurl)|branch\\..*\\.(remote|pushremote)|url\\..*\\.(insteadof|pushinsteadof)|credential\\.(.*\\.)?username|user\\.(name|email))$";
/** `git config` as Git itself reads it, every file and what they include. → [[key, value]], in Git's order */
const settings = (dir, ...scope) => rowsOf(dir, SETTINGS, ...scope);
async function rowsOf(dir, keys, ...scope) {
  const out = await git(dir, ["config", ...scope, "-z", "--get-regexp", keys], { emptyOn: [1] });
  return out === null ? null : out.split("\0").filter(Boolean).map((f) => { const n = f.indexOf("\n"); return n < 0 ? [f, ""] : [f.slice(0, n), f.slice(n + 1)]; });
}
const last = (conf, key) => conf.findLast(([k]) => k === key)?.[1] || null;
const values = (conf, key) => conf.filter(([k]) => k === key).map(([, v]) => v);

/**
 * Where `git push` goes when no remote is named, in Git's own order, and the setting that says so.
 * >>> WHY it can be `guessed`: `bench get-app` calls the address `upstream`, and with a second one beside it Git takes none and
 * stops. A person still asks which account the folder has. Then it is the one that `phd git` reports, `rawRemote` in lib/git.mjs:
 * `origin`, `upstream`, the first. The same when Git would go to a folder on this disk and another address leads to the web.
 */
function usualRemote(conf, branch) {
  const names = [...new Set(conf.map(([k]) => /^remote\.([^]*)\.(?:url|pushurl)$/.exec(k)?.[1]).filter(Boolean))].sort();
  const said = [branch && `branch.${branch}.pushremote`, "remote.pushdefault", branch && `branch.${branch}.remote`].find((key) => key && last(conf, key)) ?? null;
  const usual = said ? last(conf, said) : names.length === 1 ? names[0] : "origin";
  const rewritten = (url) => conf.some(([k, v]) => k.startsWith("url.") && v && url.startsWith(v));
  const leadsOut = (name) => (names.includes(name) ? writtenFor(conf, name) : [name]).some((url) => addressParts(url).kind !== "other" || rewritten(url));
  const to = [usual, "origin", "upstream", ...names].find(leadsOut) ?? usual;
  return { to, said: to === usual ? said : null, remotes: names, guessed: to !== usual };
}

/** The addresses of a remote for a push, as they are written. */
const writtenFor = (conf, remote) => { const own = values(conf, `remote.${remote}.pushurl`); return own.length ? own : values(conf, `remote.${remote}.url`); };

/** The addresses a push to `remote` goes to. `remote` can be an address itself. */
async function pushAddresses(dir, conf, remote) {
  const written = writtenFor(conf, remote);
  if (!conf.some(([k]) => k.startsWith("url."))) return written.length ? written : [remote];
  // `insteadOf` writes an address anew: Git says what comes out. For one that was typed it does not say what `pushInsteadOf` does
  if (!written.length && addressParts(remote).kind === "key") return [remote];        // never on a command line of ours
  if (!written.length && conf.some(([k, v]) => k.endsWith(".pushinsteadof") && remote.startsWith(v))) return [];
  const out = await git(dir, written.length ? ["remote", "get-url", "--push", "--all", remote] : ["ls-remote", "--get-url", "--", remote]);
  return out?.split("\n").filter(Boolean) ?? [];
}

/**
 * The login name Git asks for at an address, or null: nobody in particular.
 * >>> WHY Git is asked and the settings are not read here: the last one that fits wins, and one can name a path, a port or
 * `*.example.com`. The first empty helper switches off every helper of the person, so none hands out a key. The second
 * stands in for the password, or Git would ask a person for it.
 */
async function loginAt(dir, conf, a) {
  if (a.kind !== "https" || a.named) return a.login;
  if (!conf.some(([k]) => /^credential\.(?:[^]*\.)?username$/.test(k))) return null;
  const out = await git(dir, ["-c", "credential.helper=", "-c", "credential.helper=!echo password=none", "credential", "fill"], { input: `url=${a.protocol}://${a.host}${a.path}\n\n` });
  const name = /^username=(.*)$/m.exec(out ?? "")?.[1];
  return isLogin(name) ? name : null;
}

/**
 * Where `dir` lies in its repository: "" in the top folder, null when the repository leaves this folder out.
 * >>> WHY that is asked: a bench and a master folder can have a repository for a few files of their own. An app in it without one
 * of its own would put its account, and then its address, into the repository of the bench.
 */
export async function placeIn(dir) {
  const inside = (await git(dir, ["rev-parse", "--show-prefix"]))?.trim().replace(/\/$/, "") ?? "";
  return inside && await git(dir, ["check-ignore", "-q", "."]) !== null ? null : inside;
}

/** What `gh auth login` writes. This program of GitHub answers for the account that is active in it, and lets a password that somebody typed fall (its source: `store` does nothing). */
const GH = /\bgh(?:\.exe)?['"]? auth git-credential$/;
/** Is `credential.<url>.helper` one for this address? As Git reads it: `*` stands for one part of the name of a host, and the path begins with the one that is given. */
function fits(url, { protocol, host, path: at }) {
  const m = /^(?:([a-z][a-z0-9+.-]*):\/\/)?(?:[^/@]*@)?([^/]*)(\/.*)?$/i.exec(url);
  const names = m?.[2].toLowerCase().replace(protocol === "https" ? /:443$/ : /:80$/, "").split("."), parts = host.split(".");
  return !!m && (!m[1] || m[1].toLowerCase() === protocol) && names.length === parts.length && names.every((n, i) => n === "*" || n === parts[i])
    && `${at}/`.startsWith(`${(m[3] ?? "").replace(/\/+$/, "")}/`);
}
/**
 * Why would Git ask for the password at this address again at every push? null: a program keeps it, on a Mac that is Keychain, or
 * Git did not say. "none": there is no such program, as often on Linux. "gh": nobody answers here but the program of GitHub.
 * Git asks all that fit, in the order in which they are written, and an empty one takes away those before it. So one that the
 * person adds in this folder counts beside gh. Only the names of the programs are read, and none is started.
 */
export async function whyAskedAgain(dir, address) {
  const rows = await rowsOf(dir, "^credential\\.(.*\\.)?helper$");
  if (!rows) return null;
  let programs = [];
  for (const [key, program] of rows) if (key === "credential.helper" || fits(key.slice("credential.".length, -".helper".length), address)) programs = program ? [...programs, program] : [];
  return !programs.length ? "none" : programs.every((p) => GH.test(p.trim())) ? "gh" : null;
}

/**
 * The account of a push from `dir`.
 * @param {string | null} [remote]   a remote's name or an address; null for the one `git push` takes by itself
 * @returns {Promise<null | { remote: string | null, remotes: string[], guessed: boolean, setting: string | null, pushUrl: boolean, byRule: boolean, addresses: { kind: string, login: string | null, named: boolean, host: string | null,
 *   path: string | null, protocol: string | null, repository: string | null }[], login: string | null, name: string | null, email: string | null }>}
 *   null: `dir` is in no repository. `login` is the one of the first address. `remote` is a name: where an address stands in its
 *   place, as after `git push -u https://…`, it is null and `setting` says where that stands. `remotes` are the names of all, and
 *   `guessed`: Git itself does not go to this one unless it is named. `byRule`: a key is written nowhere
 *   in the address, and an `insteadOf` rule puts it there
 */
export async function readAccount(dir, { remote = null } = {}) {
  const [conf, head] = await Promise.all([settings(dir), git(dir, ["symbolic-ref", "--short", "-q", "HEAD"], { emptyOn: [1] })]);
  if (!conf || head === null) return null;
  const { to, said, remotes, guessed } = remote ? { to: remote, said: null, remotes: [], guessed: false } : usualRemote(conf, head.trim());
  const written = writtenFor(conf, to), named = written.length > 0 || addressParts(to).kind === "other";
  const parts = (await pushAddresses(dir, conf, to)).map(addressParts);
  const addresses = await Promise.all(parts.map(async (a) => ({ ...a, named: a.kind === "https" && a.named, login: await loginAt(dir, conf, a), repository: repositoryOf(a) })));
  return { remote: named ? to : null, remotes, guessed, setting: named ? null : said, pushUrl: values(conf, `remote.${to}.pushurl`).length > 0, byRule: ![to, ...written].some((url) => addressParts(url).kind === "key"), addresses, login: addresses[0]?.login ?? null, name: last(conf, "user.name"), email: last(conf, "user.email") };
}

/**
 * The login name for the Git snapshot, or null. The snapshot names one repository, so an account for another one is not told:
 * who fetches from the project and pushes to a fork would look as if they used the wrong account for the project.
 */
export async function reportedLogin({ root, webUrl }) {
  const read = await readAccount(root);
  return read?.addresses.find((a) => same(a.repository, webUrl?.replace(/^https?:\/\//, "")))?.login ?? null;
}

/* ── setting it ───────────────────────────────────────────────────────────────────────── */

/**
 * Which file of the repository a setting goes to. All working copies of a repository (`git worktree`) share one, and with
 * `extensions.worktreeConfig` each can have another beside it, which wins. So a setting that this copy has for itself is
 * changed there, and every other in the shared file: one repository, one account.
 */
async function fileFor(root) {
  const on = await git(root, ["config", "--local", "--bool", "--get", "extensions.worktreeConfig"], { emptyOn: [1] });
  const own = new Set((on?.trim() === "true" ? await settings(root, "--worktree") : [])?.map(([k]) => k));
  return (key) => (own.has(key) ? "--worktree" : "--local");
}

/** The name and the address on commits that this repository sets itself, without the general settings of the person. */
export async function ownIdentity(root) {
  const file = await fileFor(root), own = {};
  for (const what of ["name", "email"]) own[what] = (await git(root, ["config", file(`user.${what}`), "--includes", "--get", `user.${what}`], { emptyOn: [1] }))?.trim() || null;
  return own;
}

/**
 * Set the account, the name and the e-mail address of this repository. What is not given stays.
 * @returns {Promise<{ now: object, set: boolean }>}   how it is afterwards, as Git answers. `set`: the login was, too
 */
export async function setAccount(root, { login = null, name = null, email = null }) {
  const before = await readAccount(root), file = await fileFor(root);
  const put = async (key, value, old = null) => {
    // the value to replace is a pattern for Git, and an address is full of dots
    if (await git(root, ["config", file(key), "--replace-all", key, value, ...(old === null ? [] : [`^${old.replace(/[.[\]\\*+?(){}|^$]/g, "\\$&")}$`])]) === null)
      throw new Fail("Git could not write the settings of this folder. Another program may be using them, or this folder is read-only", { fix: "close what works in this folder, then run the command again" });
  };
  const main = before.addresses[0], set = !!login && main?.kind === "https";
  if (set) {
    const conf = await settings(root), key = (what) => `remote.${before.remote}.${what}`;
    const pushed = before.setting ?? (before.pushUrl ? key("pushurl") : key("url")), written = values(conf, pushed);
    for (const [n, a] of before.addresses.entries()) if (a.host === main.host && a.named && written[n]) await put(pushed, addressFor(login, a), written[n]);
    // fetching asks for a name as well: an old one there would bring the other account back
    if (before.pushUrl) for (const old of values(conf, key("url"))) { const a = addressParts(old); if (a.host === main.host && a.kind === "https" && a.named) await put(key("url"), addressFor(login, a), old); }
    if (before.addresses.some((a) => a.host === main.host && !a.named)) await put(`credential.${main.protocol}://${main.host}.username`, login);
  }
  if (name) await put("user.name", name);
  if (email) await put("user.email", email);
  const now = await readAccount(root);
  if (set && !same(now?.login, login)) throw new Fail(`Git still uses ${now?.login ?? "another account"} here: another setting of this folder comes after the new one`, { fix: "git config --local --get-regexp \"credential.*username\"     shows them. Take the other one out, then run the command again" });
  return { now, set };
}

/* ── the account of the project ───────────────────────────────────────────────────────── */

const pair = (v) => {
  if (!isLogin(v?.account)) return null;
  const a = typeof v.repository === "string" ? addressParts(/^\w+:\/\//.test(v.repository) ? v.repository : `https://${v.repository}`) : null;
  return { account: v.account, repository: a?.kind === "https" && !a.login ? repositoryOf(a) : null };
};

/**
 * Ask the dashboard which accounts were chosen, and keep the answer for the hooks, which ask nobody. Nothing in it is secret.
 * @returns {Promise<{ at: string, project: object | null, apps: object, answered: boolean, gone: boolean }>}   `answered` false: a
 *   dashboard before this release does not know the question (404), or the project is not there any more (`gone`). Every other
 *   failure is thrown, and the last answer stays
 */
export async function askAccounts({ api, env, projectId }) {
  let r = null, gone = false;
  try { r = await api.get("/api/agent/accounts", { query: { project: projectId } }); }
  catch (e) { if (e?.status !== 404) throw e; gone = isGone(e); }
  const apps = Object.entries(r?.apps && typeof r.apps === "object" ? r.apps : {}).filter(([name]) => isAppName(name)).slice(0, 80).map(([name, v]) => [name, pair(v)]);
  const accounts = { at: new Date().toISOString(), project: pair(r?.project), apps: Object.fromEntries(apps), answered: !!r };
  updateState((s) => {
    const kept = projectState(s, projectId);
    kept.gitAccounts = accounts;
    // From the folder of a product no state of Git of its bench goes up, whose answer names the project app (`heardApp` in push.mjs). This does, once a day.
    if (r && "frappeApp" in r) kept.frappeApp = r.frappeApp ?? null;
  }, env);
  return { ...accounts, gone };
}

/** The last answer, or null: there was none, or it is too old to act on. */
export function knownAccounts(state, projectId, within = GOOD_FOR) {
  const kept = state.projects?.[projectId]?.gitAccounts, age = Date.now() - Date.parse(kept?.at ?? "");
  return age >= 0 && age < within ? kept : null;
}

/**
 * The account chosen for the project, or for one app of a bench. → `{ account, repository }` or null
 * >>> RULE: once the dashboard knows apps of the bench, one that is not among them is new and nothing is chosen for it. The
 * project's repository is the one of another app. `phd git account` would tell a person to push the new app there.
 */
export function chosenFor(accounts, app = null) {
  const apps = accounts?.apps ?? {};
  return (app && Object.keys(apps).length ? Object.hasOwn(apps, app) && apps[app] : accounts?.project) || null;
}

/**
 * Where Git would use another account than the chosen one: that address, or null. Null also when one of the two is not known.
 * >>> The repository has to be the same. The dashboard's choice belongs to one repository, never to a fork or a second remote.
 */
export const otherAccount = (read, chosen) => read?.addresses.find((a) => a.login && sameRepository(a, chosen) && !same(a.login, chosen.account)) ?? null;
export const sameRepository = (a, chosen) => same(a?.repository, chosen?.repository);
/**
 * Whose accounts are to be asked for at the start of a session: this project's and those of the services below its folder,
 * each once a day. `project` is what the brief says: when that is not what was kept, the choice has changed since.
 */
export function accountsDue(state, { root, projectId, links, project = null, app = null }) {
  const below = root.endsWith(path.sep) ? root : root + path.sep;
  const due = new Set([projectId, ...links.filter((l) => l.root.startsWith(below)).map((l) => l.projectId)].filter((id) => !knownAccounts(state, id, DAY)));
  const kept = chosenFor(state.projects?.[projectId]?.gitAccounts, app), said = pair({ account: project?.gitAccount, repository: project?.gitRepository });
  // of an app without a choice of its own the brief says nothing, although the project's may hold for it
  if (project && (said || !app) && (kept?.account !== said?.account || (said?.repository && kept.repository !== said.repository))) due.add(projectId);
  return [...due];
}

/**
 * For `phd status` and `phd doctor`, one small question for both things they say of a folder. `gone`: its project is in the Bin or was
 * removed for good. `uses` and `chosen`: this folder and its project have different accounts. `api` null: from the last answer only.
 */
export async function askHere({ api, env, cwd, link }) {
  const accounts = (api && await askAccounts({ api, env, projectId: link.project }).catch(() => null)) ?? knownAccounts(readState(env), link.project);
  const { app } = await benchScope(link.root, cwd), chosen = chosenFor(accounts, app), other = chosen && otherAccount(await readAccount(cwd), chosen);
  return { gone: !!accounts?.gone, ...(other && { uses: other.login, chosen: chosen.account }) };
}

/* ── the words ────────────────────────────────────────────────────────────────────────── */

/**
 * For Claude, in the brief of a session: "" when both accounts are the same or one is not known. `project` is the brief's.
 * The dashboard is asked only when this folder uses another account and the brief does not say for which repository it was chosen.
 * @param {string | null} [app]   the app of the bench at `root`. Without one, the app that is the project, when `root` holds it
 */
export async function accountNote({ api, env, root, app = null, projectId, project }) {
  const said = pair({ account: project?.gitAccount, repository: project?.gitRepository });
  if (!said || (app && !isAppName(app))) return "";
  if (!app && isAppName(project.frappeApp ?? "") && existsSync(path.join(root, "apps", project.frappeApp))) app = project.frappeApp;
  const read = await readAccount(app ? path.join(root, "apps", app) : root);
  if (!read?.addresses.some((a) => a.login && !same(a.login, said.account))) return "";
  const chosen = said.repository ? said : chosenFor(await askAccounts({ api, env, projectId }), app), other = otherAccount(read, chosen);
  if (!other) return "";
  return `Git account: a push from ${app ? `apps/${app}` : "this folder"} to ${other.repository} goes out as ${other.login}, but ${app ?? "this project"} uses ${chosen.account}. Tell the person before you push. With their yes, set it right${app ? ` in apps/${app}` : ""}: phd git account ${chosen.account}`;
}

/**
 * For the person, before Claude runs `git push`: what the `PreToolUse` hook prints, or "".
 * >>> RULE: it answers from what is on this computer. No network, and nothing at all when something is not known.
 */
export async function wordBeforePush(input, env = process.env) {
  const command = input?.tool_input?.command, cwd = input?.cwd;
  if (typeof command !== "string" || typeof cwd !== "string" || !cwd) return "";
  const isDir = (dir) => { try { return statSync(dir).isDirectory(); } catch { return false; } };
  const pushes = pushesIn(command, { cwd, home: home(env), isDir });
  if (!pushes.length) return "";
  const cfg = loadConfig({ env });
  if (!cfg.url || !cfg.token) return "";
  const state = readState(env);
  const words = await Promise.all(pushes.map(async ({ dir, remote }) => {
    const { link } = activeLink(dir, cfg);
    const accounts = link && knownAccounts(state, link.project);
    if (!accounts) return null;
    const { app } = await benchScope(link.root, dir), chosen = chosenFor(accounts, app);
    const read = chosen && await readAccount(dir, { remote }), other = read && !read.guessed && otherAccount(read, chosen);      // for a guess Git itself stops
    if (!other) return null;
    const own = app && chosen === accounts.apps[app], away = path.relative(cwd, dir), where = away.startsWith("..") ? dir : away;
    const who = own ? app : printable(state.projects[link.project].name ?? "").slice(0, 60) || "this project";
    return `This push would go out as ${other.login}, but ${who} uses ${chosen.account}. To set it right, say no and tell Claude: ${where ? `in ${spoken(printable(where))}, ` : ""}run phd git account ${chosen.account}, then push again. If ${other.login} is right, say yes.`;
  }));
  const text = [...new Set(words.filter(Boolean))].join("\n");
  return text && JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "ask", permissionDecisionReason: text } });
}
