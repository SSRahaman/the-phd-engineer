import { DOC_RULE } from "./docs/rules";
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
const appOf = (p: RuledProject): string | null =>
  p.frappeApp && /^[a-z][a-z0-9_]{0,99}$/i.test(p.frappeApp) ? p.frappeApp : null;

/**
 * Where Claude keeps what it learns on a Frappe bench. Null for any other project.
 *
 * >>> WHY Claude creates the folder and `phd` does not: an app is its own Git repository.
 * `bench update` stops on any uncommitted file in it, and a starter written on two computers makes
 * `git pull` fail on the second. Claude writes real notes and commits them.
 *
 * >>> The agent quotes the opening words, "Memory on this bench", when it reports what is missing
 * on a computer (the-phd-engineer/lib/benchMemory.mjs). Change both together.
 */
export function benchRule(p: RuledProject): string | null {
  if (!hasFramework(p.framework, "frappe")) return null;
  const app = appOf(p);
  return [
    "Memory on this bench. Each app of your own keeps in-depth memory in `apps/<app>/.claude`, at the root of that app's repository.",
    "The bench's own `.claude` holds what all apps share, such as how the apps depend on each other, sites, commands and conventions.",
    app ? `The project app is \`${app}\`, so its memory is in \`apps/${app}/.claude\`.` : "",
    "Before working on an app, read `.claude/memory/MEMORY.md` in both places, then the notes the task needs.",
    "If either is missing, create it before your first change. In an app, run `git fetch` first and pull it if another computer already pushed it.",
    "Write `.claude/CLAUDE.md` with the line `@memory/MEMORY.md`, and `.claude/memory/` with one fact per file and one line for each in `MEMORY.md`. Leave files that exist as they are.",
    "Cover, from the code, what the app is for, its doctypes and their links, hooks and scheduled jobs, workflows and permissions, integrations, decisions and traps.",
    "Keep it current and commit it in the app's repository, because `bench update` stops on uncommitted files. Other computers get it after a push, so tell the person when one is still needed.",
    "Never write in a stock Frappe app. Never store secrets or personal details.",
  ].filter(Boolean).join(" ");
}

/** The same rule in one short line: the digest that comes with every prompt holds 900 characters. */
export function benchReminder(p: RuledProject): string | null {
  if (!hasFramework(p.framework, "frappe")) return null;
  return `Keep app memory in \`apps/${appOf(p) ?? "<app>"}/.claude\` (create it if missing).`;
}

export const standingRules = (p: RuledProject): string[] =>
  [DOC_RULE, SKILL_RULE, benchRule(p)].filter((rule): rule is string => rule !== null);

/** `text` with each standing rule it does not already carry added at the end. */
export const withStandingRules = (text: string, p: RuledProject): string =>
  standingRules(p).reduce((all, rule) => (all.includes(rule) ? all : `${all}\n\n${rule}`), text);
