import { DOC_RULE } from "./docs/rules";
import { isCoreApp } from "./frappeApps";
import { hasFramework } from "./frameworks";

/**
 * The rules every project follows without anyone writing them into its SOP. One list, read by all
 * the ways an instruction reaches Claude: the session brief, the per-prompt digest, `.phd/SOP.md`,
 * the standing prompt and the project context.
 *
 * >>> WHY these are not SOP steps: seeding never overwrites an SOP (lib/sopSeed), so a new step
 * would reach new projects only. A rule here reaches every project and every computer at its next
 * session, and an edited SOP or prompt cannot lose it.
 */
export interface RuledProject { framework: string | null; frappeApp: string | null }

/**
 * What Claude does on a computer that has the project but not the skill its SOP names.
 * >>> WHY it is here: `.phd/SOP.md` travels with the repository, so on a new laptop it is the only
 * thing Claude reads before anything is installed. Claude cannot fetch the skill itself, because
 * the download pass is shown only to a person signed in to Connect.
 */
export const SKILL_RULE = "If Claude Code on this computer does not have the `the-phd-engineer` skill, follow this SOP as written and tell the person once how to add it. They open **Connect** in the dashboard named in `.phd.json`, run the download command, then `phd login` and `phd setup`. Connect also offers the skill alone. Do not install it yourself.";

/* The name goes into a path Claude is told to write to, so it must look like an app and nothing else. */
const named = (app: string | null | undefined): string | null => (app && /^[a-z][a-z0-9_]{0,99}$/i.test(app) ? app : null);
/**
 * The app whose memory a rule names.
 * >>> RULE (#card1658): in an app it is that app, and the project app counts in the bench folder only. Told of the project app,
 * a session in another app wrote its notes there. In a stock app no app is named: Claude never writes in one.
 */
const memoryApp = (p: RuledProject, app?: string | null): string | null =>
  (app?.trim() ? (isCoreApp(app) ? null : named(app)) : named(p.frappeApp));

/**
 * Where Claude keeps what it learns on a Frappe bench. Null for any other project. `inApp`: the app somebody works in, when
 * that is known. `.phd/SOP.md` is one file for all apps, so it only says which one is the project app.
 *
 * >>> WHY Claude creates the folder and `phd` does not: an app is its own Git repository.
 * `bench update` stops on any uncommitted file in it, and a starter written on two computers makes
 * `git pull` fail on the second. Claude writes real notes and commits them.
 *
 * >>> The agent quotes the opening words, "Memory on this bench", when it reports what is missing
 * on a computer (the-phd-engineer/lib/benchMemory.mjs). Change both together.
 */
export function benchRule(p: RuledProject, inApp?: string | null): string | null {
  if (!hasFramework(p.framework, "frappe")) return null;
  const app = memoryApp(p, inApp);
  return [
    "Memory on this bench. Each app of your own keeps in-depth memory in `apps/<app>/.claude`, at the root of that app's repository.",
    "The bench's own `.claude` holds what all apps share, such as how the apps depend on each other, sites, commands and conventions.",
    app ? `${inApp?.trim() ? "You are working on" : "The project app is"} \`${app}\`, so its memory is in \`apps/${app}/.claude\`.` : "",
    "Before working on an app, read `.claude/memory/MEMORY.md` in both places, then the notes the task needs.",
    "If either is missing, create it before your first change. In an app, run `git fetch` first and pull it if another computer already pushed it.",
    "Write `.claude/CLAUDE.md` with the line `@memory/MEMORY.md`, and `.claude/memory/` with one fact per file and one line for each in `MEMORY.md`. Leave files that exist as they are.",
    "Cover, from the code, what the app is for, its doctypes and their links, hooks and scheduled jobs, workflows and permissions, integrations, decisions and traps.",
    "Keep it current and commit it in the app's repository, because `bench update` stops on uncommitted files. Other computers get it after a push, so tell the person when one is still needed.",
    "Never write in a stock Frappe app. Never store secrets or personal details.",
  ].filter(Boolean).join(" ");
}

/**
 * The same rule in one short line: the digest that comes with every prompt holds 900 characters.
 * `inApp`: null in the bench folder itself. Left out, nobody knows where the session is, and no app is named.
 * >>> WHY "of the bench": a session can run in the folder of the app, also when the app is the whole project. Read from there,
 * the path alone named a folder inside the app (#card1658).
 * >>> RULE: no longer than this. The reminder gives way to the steps, so more letters take it away from a project with nine of them.
 * How to create the folder is in the full rule.
 */
export function benchReminder(p: RuledProject, inApp?: string | null): string | null {
  if (!hasFramework(p.framework, "frappe")) return null;
  const app = inApp === undefined ? null : memoryApp(p, inApp);
  return `Keep app memory in \`apps/${app ?? "<app>"}/.claude\` of the bench.`;
}

export const standingRules = (p: RuledProject, inApp?: string | null): string[] =>
  [DOC_RULE, SKILL_RULE, benchRule(p, inApp)].filter((rule): rule is string => rule !== null);

/** `text` with each standing rule it does not already carry added at the end. */
export const withStandingRules = (text: string, p: RuledProject, inApp?: string | null): string =>
  standingRules(p, inApp).reduce((all, rule) => (all.includes(rule) ? all : `${all}\n\n${rule}`), text);
