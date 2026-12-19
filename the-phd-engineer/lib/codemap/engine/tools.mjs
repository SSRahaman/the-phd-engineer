/**
 * The six code-map MCP tools, defined once (§11.1).
 *
 * The dashboard's `tools.ts` imports `TOOLS` from its copy of this file and adds a `run` to each;
 * `phd mcp` lists the same objects when the dashboard cannot be reached. One definition means the
 * two servers cannot drift.
 * >>> RULE: names, argument names, types, bounds and descriptions are frozen (§19.3 item 3). The
 * descriptions are exact texts from the design. A change here changes what every client sees.
 * >>> RESTRICTION: pure; the dashboard runs a copy.
 */
import { CODE_KINDS } from "./contract.mjs";

/** The text `tools.ts` already uses for every project argument. */
export const PROJECT_DESCRIPTION = 'the project — its id, or its ref like "#proj7" (from phd_list_projects)';

/** `kind` on find_symbol, find_refs and code_search: every code kind, plus `style` and `any`. */
export const KIND_ENUM = Object.freeze(["any", "style", ...CODE_KINDS]);

const NAME_PATH = "A symbol name, or a name path: Parent/name (a member), /name (top level only), or path:line (the definition at that line).";
const ALSO_IN = "Also search the projects in this project's group and its connected apps.";
const UNDER_PATH = "Only definitions under this path prefix.";

const projectId = { type: "string", description: PROJECT_DESCRIPTION };
const common = {
  app: { type: "string", maxLength: 64, description: "A Frappe app or sub-project key; default: the whole project." },
  branch: { type: "string", maxLength: 200, description: "Git branch whose map to use; default: the most recently mapped one." },
  commit: { type: "string", pattern: "^[0-9a-f]{7,40}$", description: "A commit (7–40 hex); default: the newest mapped commit of the branch." },
};
const kind = { type: "string", enum: KIND_ENUM, default: "any" };
const intRange = (minimum, maximum, dflt) => ({ type: "integer", minimum, maximum, default: dflt });

/** projectId first, the tool's own properties, then app / branch / commit (§11.1 assembled form). */
const schema = (own, required = []) => ({
  type: "object",
  additionalProperties: false,
  properties: { projectId, ...own, ...common },
  ...(required.length ? { required } : {}),
});

const ALWAYS_LOAD = Object.freeze({ "anthropic/alwaysLoad": true });

const deepFreeze = (o) => {
  for (const v of Object.values(o)) if (v && typeof v === "object") deepFreeze(v);
  return Object.freeze(o);
};

export const TOOLS = deepFreeze([
  {
    name: "phd_code_map",
    description: "Ranked outline of the project's code: the files and definitions most connected to focus, as path:first-last line ranges. Call it before reading code, then Read only the ranges you need.",
    inputSchema: schema({
      focus: { type: "array", maxItems: 20, items: { type: "string", maxLength: 200 }, description: 'Paths, symbol names or words to rank around, e.g. ["src/lib/api.ts", "withBody"]. Empty: the most central code.' },
      budget: { ...intRange(256, 7500, 1500), description: "Answer size in tokens." },
    }),
    meta: ALWAYS_LOAD,
  },
  {
    name: "phd_find_symbol",
    description: "Find where a function, class, component, route, type or other symbol is defined: path:first-last lines, signature, first doc line and the component doc that explains it. Exact names first; Parent/name for members.",
    inputSchema: schema({
      name: { type: "string", minLength: 1, maxLength: 300, description: NAME_PATH },
      kind,
      path: { type: "string", maxLength: 512, description: UNDER_PATH },
      max: intRange(1, 50, 10),
      alsoIn: { type: "string", enum: ["connected"], description: ALSO_IN },
    }, ["name"]),
    meta: ALWAYS_LOAD,
  },
  {
    name: "phd_find_refs",
    description: "List the places that use a symbol, grouped by file with the enclosing function. Matched by imports and names, not types: read a line to confirm before acting on it.",
    inputSchema: schema({
      symbol: { type: "string", minLength: 1, maxLength: 300, description: NAME_PATH },
      path: { type: "string", maxLength: 512, description: "The file that defines it, when several do." },
      kind,
      max: intRange(1, 200, 30),
    }, ["symbol"]),
    meta: null,
  },
  {
    name: "phd_file_outline",
    description: "Outline of one file: its definitions with line ranges and signatures, its imports, the files that use it, tests that reach it and the doc that explains it.",
    inputSchema: schema({
      path: { type: "string", maxLength: 512 },
      depth: intRange(1, 3, 2),
    }, ["path"]),
    meta: null,
  },
  {
    name: "phd_related_files",
    description: "Files connected to a file: what it uses, what uses it, tests that reach it, same-name siblings and its docs.",
    inputSchema: schema({
      path: { type: "string", maxLength: 512 },
      direction: { type: "string", enum: ["uses", "usedBy", "both"], default: "both" },
      max: intRange(1, 50, 15),
    }, ["path"]),
    meta: null,
  },
  {
    name: "phd_code_search",
    description: "Search the code map by words or partial names (names, signatures, doc lines, paths) when you do not know the exact symbol name.",
    inputSchema: schema({
      query: { type: "string", minLength: 1, maxLength: 200 },
      kind,
      path: { type: "string", maxLength: 512, description: UNDER_PATH },
      max: intRange(1, 50, 20),
      alsoIn: { type: "string", enum: ["connected"], description: ALSO_IN },
    }, ["query"]),
    meta: null,
  },
]);

export const TOOL_NAMES = Object.freeze(TOOLS.map((t) => t.name));

/**
 * One `tools/list` row as both servers emit it: read-only, `_meta` only where the tool has one
 * (`rpc.ts` never writes a `destructiveHint` key for a read tool, so neither does this).
 */
export function toolListEntry(tool) {
  return {
    name: tool.name,
    description: tool.description,
    inputSchema: tool.inputSchema,
    annotations: { readOnlyHint: true },
    ...(tool.meta ? { _meta: tool.meta } : {}),
  };
}

/**
 * Check and complete a tool's arguments against its schema: unknown keys, wrong types, out-of-range
 * numbers, enums and patterns are refused with a sentence the model can act on; defaults are filled
 * in. Returns `{ ok: true, args }` or `{ ok: false, error }`.
 * >>> WHY here: the hosted and local servers must refuse the same calls in the same words, or a
 * call that works on one fails on the other.
 */
export function checkArgs(name, raw) {
  const tool = TOOLS.find((t) => t.name === name);
  if (!tool) return { ok: false, error: `unknown tool ${JSON.stringify(String(name)).slice(0, 80)}` };
  const args = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const { properties, required = [] } = tool.inputSchema;
  const out = {};
  for (const key of Object.keys(args)) {
    if (!Object.hasOwn(properties, key)) return { ok: false, error: `"${String(key).slice(0, 40)}" is not an argument of ${name}` };
  }
  for (const [key, prop] of Object.entries(properties)) {
    let v = args[key];
    if (v === undefined || v === null) {
      if (required.includes(key)) return { ok: false, error: `"${key}" is required` };
      if (prop.default !== undefined) out[key] = prop.default;
      continue;
    }
    const bad = invalid(v, prop);
    if (bad) return { ok: false, error: `"${key}" ${bad}` };
    out[key] = Array.isArray(v) ? [...v] : v;
  }
  return { ok: true, args: out };
}

function invalid(v, p) {
  switch (p.type) {
    case "string":
      if (typeof v !== "string") return "must be a string";
      if (p.minLength && v.length < p.minLength) return `must be at least ${p.minLength} character${p.minLength > 1 ? "s" : ""}`;
      if (p.maxLength !== undefined && v.length > p.maxLength) return `must be at most ${p.maxLength} characters`;
      if (p.enum && !p.enum.includes(v)) return `must be one of: ${p.enum.join(", ")}`;
      if (p.pattern && !new RegExp(p.pattern).test(v)) return `must match ${p.pattern}`;
      return null;
    case "integer":
      if (!Number.isSafeInteger(v)) return "must be a whole number";
      if (p.minimum !== undefined && v < p.minimum) return `must be at least ${p.minimum}`;
      if (p.maximum !== undefined && v > p.maximum) return `must be at most ${p.maximum}`;
      return null;
    case "array":
      if (!Array.isArray(v)) return "must be a list";
      if (p.maxItems !== undefined && v.length > p.maxItems) return `must have at most ${p.maxItems} items`;
      for (const item of v) {
        const bad = invalid(item, p.items);
        if (bad) return `items ${bad.replace(/^must/, "must each")}`;
      }
      return null;
    default:
      return null;
  }
}
