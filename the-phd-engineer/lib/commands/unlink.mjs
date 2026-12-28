/**
 * `phd unlink ["<folder>" …] [--all] [--bin | --keep | --here] [--check] [--yes]`: takes out what was linked by mistake (#card1716).
 *
 * In the folder of a product it shows the linked folders with the numbers of `phd link --all`, and the person chooses. In any other linked
 * folder it is about that one. lib/unlink.mjs has the steps for one folder. This file asks, shows the plan and carries it out.
 *
 * >>> RULE: from the terminal only a project goes to the Bin that holds nothing a person wrote, and that no other folder or computer has
 * linked (`staysFor`). What phd cannot count, or does not know, counts as work. It is asked again right before the project goes.
 *
 * >>> RULE: nothing changes before the answer, on this computer or in the dashboard. A question that nobody can answer changes nothing.
 */
import { constants } from "node:os";
import path from "node:path";
import { hopeless, isGone } from "../api.mjs";
import { parseArgs } from "../args.mjs";
import { shownUrl } from "../config.mjs";
import { pagesOnlyThere } from "../documentation.mjs";
import { remoteOf, trackedBelow } from "../git.mjs";
import { fewAtATime } from "../gitAccount.mjs";
import { isBench } from "../index/frappe.mjs";
import { b, bad, err, Fail, ok, printable, say, shownWidth, warn } from "../log.mjs";
import { sameFolder } from "../masterRepo.mjs";
import { liveLine, plural } from "../progress.mjs";
import { activeLink, branchOf, detectRoot, findLink, LINK_FILE, onlyOnBranch, placeOf } from "../project.mjs";
import { findServices, linkedBench, listed, masterFolder, ownLink, plainName, shortAddress, withBenches } from "../services.mjs";
import { noteTakenOut } from "../state.mjs";
import { clearFolder, heirOf, leaveDevices, whyLocked, written } from "../unlink.mjs";
import { ask, interactive, signedIn } from "./context.mjs";
import { alone, nameOf, said, shown, table, terminalWidth, wrapped } from "./linkAll.mjs";

const HELP = `
  ${b("phd unlink")}: take out what was linked by mistake. Your files stay as they are

    phd unlink                        this folder. In the folder of a product it shows the linked folders, and you choose
    phd unlink "<folder>" …           these folders of the product
    phd unlink --all                  every linked folder of the product, and the folder of the product itself
    phd unlink --check                show what would happen, and change nothing

  ${b("What happens with the project")}: phd asks, or you say it

    --bin                             it was a mistake, so the project is deleted too. It moves to the Bin.
                                      Only one that holds no work, and that no other computer has linked
    --keep                            the project stays, and is not connected with the others any more
    --here                            nothing changes in the dashboard. Only this computer lets go of the folder
    --yes                             do it without a question. It needs one of these three
`;

/** The three answers. Their numbers stay the same when one of them is not there. */
const CHOICES = ["bin", "keep", "here"];
const LOOKED = "This was only a look. Nothing was changed.";
const NOBODY = "Nothing was changed, because nobody can answer here";

export async function unlink(argv, ctx) {
  const args = parseArgs(argv, { boolean: ["all", ...CHOICES, "check", "yes", "help"] });
  if (args.help) return say(HELP);
  const given = CHOICES.filter((c) => args[c]);
  if (given.length > 1) throw new Fail(`--${given[0]} and --${given[1]} are two answers to one question. Use one of them`, { fix: "phd unlink --help" });
  if (args.check && args.yes) throw new Fail("--check changes nothing, and --yes does everything. Use one of them");
  const seen = await look(ctx, signedIn(ctx)), { product, linked } = seen;

  let chosen = args._.length ? named(seen, args._, ctx.cwd) : args.all || !product ? linked : null;
  const [only] = chosen ?? [];
  if (chosen?.length === 1) say(`\n  ${only.name} ${isLinkedTo(only, seen.env)}${only.group ? `, in the group ${only.group}` : ""}.`);
  if (!chosen) {
    showList(seen);
    if (args.check) return say(`  ${LOOKED} To choose one: phd unlink\n`);
    if (args.yes || !interactive()) throw new Fail("Nothing was changed, because phd does not know which folders you mean", { fix: `name them, such as ${commandFor(seen, [linked.find((f) => f.rel) ?? linked[0]])}` });
    chosen = await askWhich(seen);
    if (!chosen) return nothing();
  }
  const [there] = chosen.filter((f) => onlyOnBranch(f.own));
  if (there) throw new Fail(`${there.rel ? `${there.name}: ` : ""}${whyLocked(there.dir, seen.env)}. Nothing was changed`);
  const command = commandFor(seen, chosen), { offers, why } = await answersFor(seen, chosen, given[0]);
  for (const line of why) text(line);

  let choice = given[0] ?? (chosen.some((f) => f.project) ? null : "here");      // without a project in this dashboard only the folder is left
  if (choice === "bin" && why.length) throw new Fail("Nothing was changed. The Bin is not for a project with work in it, or one that is linked somewhere else", { fix: offers.filter((c) => c !== "bin").map((c) => `${command} --${c}`).join("\n         ") });
  const asks = !choice, words = args.check || !interactive();
  if (asks && (words || offers.length > 1)) showAnswers(chosen, offers, words, offers.includes("bin") ? await binDays(seen.api) : null);
  if (asks && !args.check) {
    if (words || args.yes) throw new Fail(args.yes ? "Nothing was changed. Say what happens with the project" : NOBODY, { fix: offers.map((c) => `${command} --yes --${c}`).join("\n         ") });
    choice = offers.length > 1 ? await askWhat(offers, why) : offers[0];
    if (!choice) return nothing();
  }
  await showPlan(seen, chosen, choice);
  if (args.check) return say(`  ${LOOKED} To do it: ${command}\n`);
  if (!args.yes) {
    if (!interactive()) throw new Fail(NOBODY, { fix: `${command} --yes --${choice}` });
    for (;;) {
      const answer = await ask("  Go on? y for yes, n for no: ");
      if (/^y(es)?$/i.test(answer)) break;
      if (!answer || /^no?$/i.test(answer)) return nothing();
      say("  Type y or n.");
    }
  }
  await alone(ctx.env, () => carryOut(seen, chosen, choice), "phd unlink");
}

const nothing = () => say("\n  Nothing was changed.\n");
const text = (line) => say(`\n  ${wrapped(line, terminalWidth() - 3).join("\n  ")}`);
const nameIn = (f) => (f.rel ? f.name : "this folder");
const namesIn = (folders) => listed(folders.map(nameIn));
/** The same folders again, for a terminal. */
const commandFor = ({ product, linked }, chosen) => (!product ? "phd unlink" : chosen.length > 1 && chosen.length === linked.length ? "phd unlink --all" : `phd unlink ${chosen.map((f) => (f.rel ? `"${printable(f.rel)}"` : ".")).join(" ")}`);
const isLinkedTo = (f, env) => (f.project ? `is linked to ${shown(f.project)}` : f.own.other ? otherLink(findLink(f.dir, env)) : "is linked to a project that is not in the dashboard any more") + (onlyOnBranch(f.own) ? `, by ${branchOf(f.own)}` : "");
const otherLink = ({ url }) => (url ? `is linked to another dashboard, ${shownUrl(url)}` : "has a link of its own");      // Git did not say in time what it names

/* ── which folders ────────────────────────────────────────────────────────────────────────────── */

/**
 * The folders that the command can be about. `product`: a list to choose from, where a folder has the number (`no`) of `phd link --all`.
 * Of a folder that is not linked only the number is needed. Only reads.
 */
async function look({ env, cwd }, { cfg, api }) {
  const line = liveLine();
  try {
    line.show("  Looking through this folder…");
    const root = await detectRoot(cwd), own = ownLink(root, cfg, env), services = await servicesOf(root, env, !!own), product = services.some((s) => ownLink(s.dir, cfg, env));
    if (!own && !product) throw await notLinked(root, cfg, env);
    if (own?.project && !product) await notACopy({ cfg, env, root, projectId: own.project });
    const found = [{ rel: "", dir: root, address: await remoteOf(root) }, ...services];
    line.show("  Asking the dashboard for its projects…");
    const [projects, groups] = await Promise.all([api.get("/api/projects"), api.get("/api/groups")]);
    const folders = await Promise.all(found.map(async (f, no) => {
      const link = ownLink(f.dir, cfg, env), project = projects.find((p) => p.id === link?.project) ?? null, group = groups.find((g) => g.id === project?.groupId);
      return { ...f, no, own: link, project, group: group ? plainName(group.name) : null, bench: await isBench(f.dir), name: product || f.rel ? nameOf(f) : printable(path.basename(root)) };
    }));
    return { api, cfg, env, projects, product, title: plainName(path.basename(root)), folders, linked: folders.filter((f) => f.own) };
  } finally { line.clear(); }
}

/** The services in the order of `phd link --all`, linked or not. None in a bench, in an app of one, and in a folder which that command is not for. */
async function servicesOf(root, env, isLinked) {
  try {
    const master = await masterFolder(root, env, "phd unlink");
    return master.bench ? [] : withBenches(await findServices(master), master.root);
  } catch (e) { if (isLinked) return []; throw e; }
}

/** A folder can have its project from the folder around it, and then there is nothing in it to take out. */
async function notLinked(root, cfg, env) {
  const bench = await linkedBench(root, cfg, env), around = bench ?? activeLink(root, cfg, env).link, name = printable(path.basename(root));
  if (!around) return new Fail(`${name} is not linked, so there is nothing to take out`, { fix: "run phd unlink in the folder that was linked. phd status says to which project a folder belongs" });
  return new Fail(`${name} has no link of its own. It is in ${bench ? "the bench " : ""}${printable(around.root)}, which is linked. Nothing was changed`, { fix: `to unlink that one, run phd unlink there` });
}

/** In a second working copy (`git worktree`) the link came with the branch, and the project belongs to the repository's own folder (`placeOf`). */
async function notACopy(where) {
  const place = await placeOf(where);
  if (sameFolder(place, where.root)) return;
  throw new Fail(`This folder is a second working copy (git worktree) of ${printable(place)}, and has its link from there. Nothing was changed`, { fix: `run phd unlink in that folder` });
}

function showList({ env, title, linked }) {
  const where = (f) => shortAddress(f.address) ?? (f.rel ? "no address on GitHub yet" : null), last = linked.filter((f) => !f.rel);
  say(`\n  ${b(title)} has ${plural(linked.length, "linked folder")}\n`);
  table([...linked.filter((f) => f.rel), ...last].map((f) => ({ no: f.no, name: f.name, text: isLinkedTo(f, env), where: where(f), gap: !f.rel && linked.length > 1 })));
  say("");
}

/**
 * The folders that a person named: as in the list, as a way from here, or by the short name of the project. One that is not linked is said and
 * left out, so the same words finish a run that was cut off.
 */
function named({ product, folders, linked }, words, cwd) {
  const found = [...new Set(words.map((word) => {
    if (word.startsWith("-")) throw new Fail(`phd unlink does not know "${printable(word)}"`, { fix: "phd unlink --help" });
    const at = word === "." ? folders[0].dir : path.resolve(cwd, word), ref = word.replace(/^#/, "").toLowerCase();
    const one = folders.find((f) => f.rel === word || f.name === word || sameFolder(at, f.dir)) ?? folders.find((f) => f.project?.ref === ref);
    if (!one) throw new Fail(`No linked folder here is called "${printable(word)}". Nothing was changed`, { fix: product ? `one of these: ${listed(linked.filter((f) => f.rel).map((f) => `"${printable(f.rel)}"`), 9)}` : "phd unlink" });
    return one;
  }))];
  const free = found.filter((f) => !f.own), are = `${listed(free.map((f) => f.name))} ${free.length > 1 ? "are" : "is"} not linked`;
  if (free.length === found.length) throw new Fail(`${are}. Nothing was changed`, { fix: "phd unlink without a name shows what is linked here" });
  if (free.length) text(`${are}, so there is nothing to take out.`);
  return found.filter((f) => f.own);
}

async function askWhich({ folders, linked }) {
  say("  Which folders do you want to unlink? Return changes nothing.");
  for (;;) {
    const answer = await ask("  A number, several such as 2 3, or all: ");
    if (!answer || /^no?$/i.test(answer)) return null;
    if (/^all$/i.test(answer)) return linked;
    const typed = answer.split(/[\s,]+/).filter(Boolean), found = typed.map((w) => (/^\d+$/.test(w) && folders[Number(w)]?.own ? folders[Number(w)] : null));
    if (!found.includes(null)) return [...new Set(found)];
    say(`  ${printable(typed[found.indexOf(null)])} is not a number in this list.`);
  }
}

/* ── what happens with the project ────────────────────────────────────────────────────────────── */

/** What a person writes, or Claude for them. One of it, and the project stays. */
const WORK = {
  cards: ["card"], notes: ["note"], steps: ["step of the SOP that is not a standard one", "steps of the SOP that are not standard ones"], memory: ["entry in Memory", "entries in Memory"],
  roadmap: ["entry in the Roadmap", "entries in the Roadmap"], files: ["file"], texts: ["text such as its description", "texts such as its description"],
  other: ["thing that somebody set up, such as a board or an icon", "things that somebody set up, such as a board or an icon"],
};
const ELSE = ["thing that phd does not know", "things that phd does not know"];
/** Counted, and compared with the folder in place of the number (`pagesOnlyThere`). */
const PAGES = ["pages", "ownPages"];

/**
 * May this project go to the Bin? → `{ stays, pages, log, conversations }`: why it stays (null: it may go), and how much there is that is no work.
 * >>> RULE: every doubt keeps the project. A number that phd does not know is work, a computer that it does not know is another one, and an
 * answer without the numbers says nothing.
 */
async function staysFor({ api, cfg, env }, f, leaving) {
  const { id } = f.project, name = shown(f.project), where = { api, cfg, env, root: f.dir, projectId: id }, stays = (why) => ({ stays: why });
  let holds = null;
  try { holds = await api.get(`/api/projects/${encodeURIComponent(id)}/contents`); }
  catch (e) {
    if (isGone(e)) return stays(null);      // somebody deleted it since the list
    if (e.status !== 404) throw e;
  }
  if (!Array.isArray(holds?.folders) || ![...Object.keys(WORK), "pages", "log", "conversations"].every((k) => Number.isInteger(holds[k]))) return stays(`This dashboard cannot say what is in ${name}.`);
  const { folders, log, conversations, ...counts } = holds;
  const work = Object.entries(counts).filter(([k, n]) => !PAGES.includes(k) && n).map(([k, n]) => (WORK[k] ? plural(n, ...WORK[k]) : Number.isInteger(n) ? plural(n, ...ELSE) : ELSE[1]));
  if (work.length) return stays(`${name} holds ${listed(work)}.`);
  const others = folders.filter((at) => !cfg.deviceId || at?.deviceId !== cfg.deviceId);
  if (others.length) return stays(`${name} is linked on ${listed([...new Set(others.map((at) => printable(at?.computer) || "another computer"))])} too.`);
  const heir = await heirOf(where, leaving);
  if (heir) return stays(`${name} is linked to ${printable(heir)} on this computer too.`);
  const only = await pagesOnlyThere(where, holds.pages);      // pictures too, which the dashboard does not count
  if (only) return stays(`${name} holds ${plural(only, "page or picture", "pages or pictures")} that this folder does not have.`);
  return { stays: null, pages: holds.pages, log, conversations };
}
/**
 * What happens with that. Activity holds every request to Claude in the folder, so it is no reason to keep the project, but it goes along and is named.
 * Nothing deletes a conversation: it is still in the dashboard when its project is in the Bin.
 */
function andWith({ pages, log, conversations }) {
  const along = [pages && `${plural(pages, "page")} that this folder has too`, log && plural(log, "entry in Activity", "entries in Activity")].filter(Boolean);
  return (along.length ? `, with ${listed(along)}` : "") + (conversations ? `. Its ${plural(conversations, "conversation with Claude stays", "conversations with Claude stay")} in the dashboard` : "");
}

/** Which of the three answers there are for these folders, and why the Bin is not one of them. The numbers are asked only where the Bin can be the answer. */
async function answersFor(seen, chosen, given) {
  const here = chosen.filter((f) => f.project), why = [], leaving = chosen.map((f) => f.dir);
  if (here.length && (!given || given === "bin")) {
    await fewAtATime(here, async (f) => { Object.assign(f, await staysFor(seen, f, leaving)); });
    const stay = here.filter((f) => f.stays), go = here.length - stay.length;
    why.push(...stay.map((f) => `${f.stays} It stays. To delete it, open Projects in the dashboard.`));
    if (stay.length && go) why.push(`To move the ${go > 1 ? "others" : "other one"} to the Bin, start again without ${namesIn(stay)}.`);
  }
  return { why, offers: CHOICES.filter((c) => (c === "bin" ? here.length && !why.length : c === "keep" ? here.some((f) => f.group) : true)) };
}

/** How long the Bin keeps a project: the owner chooses it, and 0 is for ever. Without an answer the question names no days. */
const binDays = (api) => api.get("/api/files/settings").then((x) => x?.settings?.binRetentionDays, () => null);

function showAnswers(chosen, offers, words, days) {
  const all = chosen.filter((f) => f.project), one = all.length === 1, groups = [...new Set(all.map((f) => f.group).filter(Boolean))];
  const line = {
    bin: `It was a mistake: delete the ${one ? "project too. It moves" : "projects too. They move"} to the Bin${days ? ` for ${plural(days, "day")}` : ""}${one ? andWith(all[0]) : ""}`,
    keep: `Keep the ${one ? "project" : "projects"}, and take ${one ? "it" : "them"} out of ${listed(groups)}`,
    here: `Change nothing in the dashboard. Only this computer lets go of the ${chosen.length === 1 ? "folder" : "folders"}`,
  };
  text(`What happens with ${one ? shown(all[0].project) : `the ${all.length} projects`}?`);
  say("");
  for (const c of offers) say(`    ${CHOICES.indexOf(c) + 1}  ${wrapped(`${line[c]}${words ? `  (--${c})` : ""}`, terminalWidth() - 8).join("\n       ")}`);
  if (words) return;
  say("");
}

async function askWhat(offers, why) {
  for (;;) {
    const answer = await ask("  A number, or Return to change nothing: ");
    if (!answer || /^no?$/i.test(answer)) return null;
    const choice = CHOICES[Number(answer) - 1];
    if (offers.includes(choice)) return choice;
    say(`  ${choice === "bin" ? why[0] : `Type ${listed(offers.map((c) => CHOICES.indexOf(c) + 1)).replace(" and ", " or ")}.`}`);
  }
}

/* ── the plan ─────────────────────────────────────────────────────────────────────────────────── */

/** What happens with the project of one folder, and for whom. */
function becomes(f, choice) {
  if (!f.project) return f.own.other ? "nothing changes in the other dashboard" : "its project is not in the dashboard any more";
  if (choice === "bin") return `${shown(f.project)} moves to the Bin, for everybody${andWith(f)}`;
  if (choice === "keep" && f.group) return `${shown(f.project)} leaves the group ${f.group}, for everybody, and stays in Projects`;
  return `${shown(f.project)} stays as it is in the dashboard`;
}

/** One line for each folder, then what goes from the disk. `choice` null: a look without the answer, so only the disk. */
async function showPlan({ cfg, env, projects, linked }, chosen, choice) {
  if (choice) { say(""); table(chosen.map((f) => ({ no: linked.length > 1 ? f.no : undefined, name: f.name, text: becomes(f, choice) }))); }
  const same = new Map();
  for (const f of chosen) { const goes = listed(written(f.dir), 9); same.set(goes, [...(same.get(goes) ?? []), f]); }
  for (const [goes, folders] of same) text(`phd removes what it made in ${namesIn(folders)}: ${goes}. Your files stay as they are.`);
  if (chosen.some((f) => f.bench)) text("The .gitignore of the bench stays too. It keeps the passwords of its databases out of Git.");
  const committed = await inGit(chosen);
  if (committed.length) text(`${LINK_FILE} is in the Git repository of ${namesIn(committed)}. Until you commit that it is gone, the link comes back with the next checkout.`);
  const stay = linked.filter((f) => f.rel && !chosen.includes(f));
  if (chosen.some((f) => !f.rel) && stay.length) text(`${namesIn(stay)} ${stay.length > 1 ? "stay" : "stays"} linked${stay.filter((f) => f.group).length > 1 ? " and connected" : ""}.`);
  for (const [around, folders] of await under(cfg, env, projects, chosen)) text(`Claude in ${namesIn(folders)} then works with the rules of ${around}, the project of the folder around ${folders.length > 1 ? "them" : "it"}.`);
  say("");
}
const inGit = async (folders) => { const yes = await Promise.all(folders.map(async (f) => (await trackedBelow(f.dir, [LINK_FILE])).length > 0)); return folders.filter((_, i) => yes[i]); };

/** A folder without a link of its own belongs to the linked folder around it. → the name of that project, and the folders that go to it */
async function under(cfg, env, projects, chosen) {
  const to = new Map();
  for (const f of chosen) {
    const above = activeLink(path.dirname(f.dir), cfg, env).link, project = projects.find((p) => p.id === above?.project);
    if (project && project.id !== f.project?.id && !chosen.some((x) => sameFolder(x.dir, above.root))) to.set(shown(project), [...(to.get(shown(project)) ?? []), f]);
  }
  return to;
}

/* ── carrying it out ──────────────────────────────────────────────────────────────────────────── */

async function carryOut(seen, chosen, choice) {
  const { api, cfg, env } = seen, line = liveLine(), leaving = chosen.map((f) => f.dir), committed = await inGit(chosen);
  const stay = seen.linked.filter((f) => f.rel && !chosen.includes(f)), order = [...chosen.filter((f) => f.rel), ...chosen.filter((f) => !f.rel)], wide = Math.max(...order.map((f) => shownWidth(f.name)));
  const column = (f) => f.name + " ".repeat(wide - shownWidth(f.name)), done = [];
  const stop = () => {
    line.clear();
    err(`\n  ${warn("○")} Stopped after ${done.length} of ${plural(order.length, "folder")}. Run phd unlink again to go on from there.\n`);
    process.exit(128 + constants.signals.SIGINT);
  };
  process.once("SIGINT", stop);
  say("");
  try {
    for (const f of order) {
      line.show(`  ${f.name}: taking it out…`);
      try { await oneFolder(f); done.push(f); line.clear(); say(`  ${ok("✓")} ${column(f)}   ${isNow(f, choice)}`); }
      catch (e) {
        line.clear();
        say(`  ${bad("✗")} ${column(f)}   ${said(e)}. The folder is still linked`);
        if (hopeless(e)) break;
      }
    }
  } finally { line.clear(); process.off("SIGINT", stop); }

  async function oneFolder(f) {
    const locked = whyLocked(f.dir, env), projectId = f.own.project ?? findLink(f.dir, env)?.project;
    if (locked) throw new Fail(locked);
    const where = { api, cfg, env, root: f.dir, projectId }, heir = f.own.other ? null : await heirOf(where, leaving);
    if (f.project && choice === "bin") {
      const { stays } = await staysFor(seen, f, leaving);      // a card can have been written while the person read the question
      if (stays) throw new Fail(`${stays} So the project stays`);
    }
    if (f.project?.groupId && choice === "keep") {
      try { await api.patch(`/api/projects/${encodeURIComponent(projectId)}`, { groupId: "", groupRole: "", groupAppRef: "", was: { groupId: f.project.groupId } }, { repeat: true }); }
      catch (e) { if (e?.code !== "changed" && !isGone(e)) throw e; }      // somebody was faster: it is not in this group any more
    }
    if (!f.own.other) await leaveDevices({ ...where, heir });
    if (f.project && choice === "bin") await api.del(`/api/projects/${encodeURIComponent(projectId)}`, { repeat: true });
    // `phd link --all` leaves it out from now on, and no session calls it new
    const product = f.rel ? seen.folders[0].dir : activeLink(path.dirname(f.dir), cfg, env).link?.root;
    if (product && !(heir && sameFolder(heir, product))) noteTakenOut(env, product, path.relative(product, f.dir).split(path.sep).join("/"), projectId);
    if (!f.rel && stay.length) noteTakenOut(env, f.dir, "", projectId);
    await clearFolder({ ...where, heir });
  }

  if (done.length < order.length) throw new Fail(order.length === 1 ? `${order[0].name} is not unlinked` : `${done.length} of ${order.length} folders ${done.length === 1 ? "is" : "are"} done`, { fix: "run phd unlink again. It goes on from here, and what is done stays as it is" });
  const refs = done.filter((f) => f.project).map((f) => printable(f.project.ref)), next = [];
  if (committed.length) next.push(["Commit", `that ${LINK_FILE} is gone, in ${namesIn(committed)}`]);
  // In a product `phd link --all` connects the project again as well. In a bench it has no number for an app.
  const [first] = done, above = activeLink(path.dirname(first.dir), cfg, env).link, around = seen.product ? "here" : above && !await isBench(above.root) && `in ${printable(above.root)}`, anew = seen.product && done.length === seen.linked.length;
  const again = around ? `run phd link --all ${around}${anew ? "" : " and type its number"}` : `run phd link --project ${refs[0]} in the folder`;
  if (refs.length) next.push(["The wrong one?", ...(choice === "bin" ? ["open Bin in the dashboard and press Restore", `then ${again}`] : [again])]);
  const column2 = Math.max(0, ...next.map(([what]) => what.length));
  if (next.length) say(`\n  ${b("Next")}`);
  for (const [what, ...steps] of next) steps.forEach((step, i) => say(`    ${(i ? "" : what).padEnd(column2)}   ${step}`));
  say("");
}
const isNow = (f, choice) => (!f.project ? "unlinked" : choice === "bin" ? `unlinked, and ${shown(f.project)} is in the Bin` : choice === "keep" && f.group ? `unlinked, and ${shown(f.project)} is not in the group ${f.group} any more` : `unlinked. ${shown(f.project)} stays in the dashboard`);
