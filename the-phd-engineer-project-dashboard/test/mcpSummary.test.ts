import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { AGENT_LOCAL_TOOLS, summarizeTools, effectOf } from "../src/lib/mcp/summary";
import { toolAnnotations, type McpTool } from "../src/lib/mcp/rpc";
import { buildTools } from "../src/app/api/mcp/tools";
import { buildResources } from "../src/app/api/mcp/resources";
import { buildPrompts } from "../src/app/api/mcp/prompts";

/*
  The Connect screen tells a person what Claude can do here. It is only worth showing if it
  cannot drift from what the endpoint really serves, so these tests hold the screen's numbers
  to the endpoint's own tables.
*/
const via = { origin: "https://phd.test", headers: {} };

function fake(name: string, scope: "read" | "write", extra: Partial<McpTool> = {}): McpTool {
  return { name, title: `T ${name}`, description: "d", scope, inputSchema: { type: "object", properties: {} }, run: async () => "x", ...extra } as McpTool;
}

test("summary: a tool is counted by the hint a client is told, in read, add, replace order", () => {
  const s = summarizeTools([
    fake("c_replace", "write", { destructive: true }),
    fake("a_read", "read"),
    fake("b_add", "write", { destructive: false }),
    fake("d_read_out", "read", { openWorld: true }),
  ]);
  assert.deepEqual([s.total, s.reads, s.adds, s.replaces, s.outside], [4, 2, 1, 1, 1]);
  // grouped by effect; inside a group the table's own order is kept (a_read came before d_read_out)
  assert.deepEqual(s.rows.map((r) => r.name), ["a_read", "d_read_out", "b_add", "c_replace"]);
  assert.deepEqual(s.rows.map((r) => r.effect), ["reads", "reads", "adds", "replaces"]);
  assert.deepEqual(s.rows.map((r) => r.outside), [false, true, false, false]);
  assert.equal(s.rows[0].title, "T a_read");
});

test("summary: a write tool that does not say is counted as one that can replace or remove", () => {
  // the protocol's own default for a missing hint is "may destroy"; the screen must not be kinder than the protocol
  const silent = fake("silent", "write");
  assert.equal(effectOf(silent), "replaces");
  assert.equal(summarizeTools([silent]).replaces, 1);
});

test("summary: the real endpoint's tools add up, and every row has a title a person can read", () => {
  const tools = buildTools(via);
  const s = summarizeTools(tools);
  assert.equal(s.total, tools.length);
  assert.equal(s.reads + s.adds + s.replaces, s.total);
  assert.deepEqual([s.total, s.reads, s.adds, s.replaces, s.outside], [65, 34, 17, 14, 3]);
  // the screen's "a read token gets the N that read" is true only if reads == tools with read scope
  assert.equal(s.reads, tools.filter((t) => t.scope === "read").length);
  for (const r of s.rows) {
    assert.ok(r.title.trim().length > 2, r.name);
    assert.notEqual(r.title, r.name);
  }
  // each row agrees with what tools/list tells a client about the same tool
  for (const t of tools) {
    const row = s.rows.find((r) => r.name === t.name)!;
    const h = toolAnnotations(t);
    assert.equal(row.effect === "reads", h.readOnlyHint === true, t.name);
    assert.equal(row.effect === "replaces", h.readOnlyHint !== true && h.destructiveHint !== false, t.name);
    assert.equal(row.outside, h.openWorldHint === true, t.name);
  }
  assert.deepEqual(s.rows.filter((r) => r.outside).map((r) => r.name).sort(), ["phd_git_create_pr", "phd_git_merge_pr", "phd_git_prs"]);
});

test("summary: what the Connect screen lists to attach and to start can be described without calling anything", () => {
  // the page builds these tables with no identity (headers: {}) and only reads their descriptions
  const templates = buildResources(via).templates;
  assert.deepEqual(templates.map((t) => t.uriTemplate).sort(), ["phd://projects/{id}/brief", "phd://skills/{name}", "phd://skills/{name}/{+path}"]);
  for (const t of templates) assert.ok((t.description ?? t.title ?? "").length > 10, t.uriTemplate);
  const prompts = buildPrompts(via);
  assert.deepEqual(prompts.map((p) => p.name).sort(), ["start_work", "use_skill", "write_skill"]);
  for (const p of prompts) {
    assert.ok((p.description ?? "").length > 10, p.name);
    assert.ok(p.arguments.some((a) => a.required), p.name);
  }
});

// The agent is a separate package in the same repository. Where it is checked out beside the
// dashboard, hold the screen's "adds N of its own" to the agent's real list.
const agentMcp = path.join(import.meta.dirname, "..", "..", "the-phd-engineer", "lib", "mcp.mjs");

test("summary: the number of tools the agent adds matches the agent's own list", { skip: !existsSync(agentMcp) }, () => {
  const src = readFileSync(agentMcp, "utf8");
  const start = src.indexOf("const LOCAL_TOOLS");
  assert.ok(start >= 0, "LOCAL_TOOLS not found in the agent");
  const end = src.indexOf("\n];", start);
  assert.ok(end > start);
  const names = [...src.slice(start, end).matchAll(/name:\s*"(phd_[a-z_]+)"/g)].map((m) => m[1]);
  assert.equal(new Set(names).size, names.length);
  assert.equal(names.length, AGENT_LOCAL_TOOLS, names.join(", "));
});
