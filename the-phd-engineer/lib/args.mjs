/**
 * A deliberately tiny argv parser (the package has zero dependencies, and `util.parseArgs` was
 * still experimental on Node 18).
 *
 * >>> RULE: an unknown flag is an ERROR, not something to ignore. `phd sync --al` silently doing a
 * different thing than `phd sync --all` is the kind of surprise a CLI must not have.
 *
 * >>> RULE: so is an option taken for the value of the one before it. `phd link --create --yes` made a project named "--yes" (#card1717).
 * Who means such a value writes `--create=--yes`. A text of more than one word is no option, whatever it begins with.
 */
import { Fail } from "./log.mjs";

const OPTION = /^--[^\s=]*(=|$)/;

/**
 * @param {string[]} argv            arguments after the command name
 * @param {{ string?: string[], boolean?: string[] }} spec   the flags this command accepts
 * @returns {{ _: string[] } & Record<string, string | boolean>}
 */
export function parseArgs(argv, spec = {}) {
  const strings = new Set(spec.string ?? []);
  const booleans = new Set(spec.boolean ?? []);
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--") { out._.push(...argv.slice(i + 1)); break; }
    if (!a.startsWith("--")) { out._.push(a); continue; }
    const eq = a.indexOf("=");
    const name = eq > 0 ? a.slice(2, eq) : a.slice(2);
    if (booleans.has(name)) { out[camel(name)] = eq > 0 ? a.slice(eq + 1) !== "false" : true; continue; }
    if (strings.has(name)) {
      const value = eq > 0 ? a.slice(eq + 1) : argv[++i];
      if (value === undefined || (eq < 0 && OPTION.test(value))) throw new Fail(`--${name} needs a value`);
      out[camel(name)] = value;
      continue;
    }
    throw new Fail(`unknown option --${name}`, { fix: "phd help" });
  }
  return out;
}

const camel = (s) => s.replace(/-([a-z])/g, (_m, c) => c.toUpperCase());
