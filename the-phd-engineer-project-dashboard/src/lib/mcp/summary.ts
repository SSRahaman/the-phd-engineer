import { toolAnnotations, type McpTool } from "./rpc";

/**
 * What Claude's tools do, counted for a person (the Connect screen).
 *
 * >>> WHY it reads the hints and not the table: the screen must say what a Claude client is
 * actually TOLD about each tool. Counting from `toolAnnotations` — the same function that
 * writes `tools/list` — means the screen and the protocol cannot disagree about which tools
 * can replace or remove something.
 */
export type ToolEffect = "reads" | "adds" | "replaces";

export interface ToolRow { name: string; title: string; effect: ToolEffect; outside: boolean }
export interface ToolSummary { total: number; reads: number; adds: number; replaces: number; outside: number; rows: ToolRow[] }

export function effectOf(tool: McpTool): ToolEffect {
  const hints = toolAnnotations(tool);
  if (hints.readOnlyHint === true) return "reads";
  // >>> RULE: anything but an explicit `false` counts as "can replace or remove" — the protocol's own
  // cautious default. (`toolAnnotations` always writes the hint for a write tool; this keeps the screen
  // no kinder than the protocol if that ever changes.)
  return hints.destructiveHint === false ? "adds" : "replaces";
}

const ORDER: Record<ToolEffect, number> = { reads: 0, adds: 1, replaces: 2 };

/** Rows grouped reads → adds → replaces; inside a group, the table's own order (related tools sit together). */
export function summarizeTools(tools: readonly McpTool[]): ToolSummary {
  const rows = tools
    .map((t, i) => ({ i, row: { name: t.name, title: t.title, effect: effectOf(t), outside: toolAnnotations(t).openWorldHint === true } }))
    .sort((a, b) => ORDER[a.row.effect] - ORDER[b.row.effect] || a.i - b.i)
    .map((x) => x.row);
  const count = (e: ToolEffect) => rows.filter((r) => r.effect === e).length;
  return { total: rows.length, reads: count("reads"), adds: count("adds"), replaces: count("replaces"), outside: rows.filter((r) => r.outside).length, rows };
}

/**
 * How many tools the agent on a computer adds to the list (`the-phd-engineer/lib/mcp.mjs`,
 * LOCAL_TOOLS: index this checkout, send git state, upload sessions, save a skill).
 *
 * >>> WHY a number here: the agent is a separate package the dashboard cannot import.
 * `test/mcpSummary.test.ts` reads the agent's file and fails when this number is wrong.
 */
export const AGENT_LOCAL_TOOLS = 4;
