import { requireGit } from "./commands/context.mjs";
import { REMINDER } from "./documentation.mjs";
/**
 * `phd mcp` — an MCP server on stdio that is a thin PROXY to the dashboard's `POST /api/mcp`.
 *
 * >>> WHY a proxy and not a tool table: the dashboard owns the tools (cards, memory, SOP, docs…)
 * and changes them without a new release of this package. Every JSON-RPC message is forwarded
 * as it came, with this machine's token attached; `tools/list` is answered by the server. A
 * second copy of the tool list here would be wrong the day after it was written.
 *
 * What is NOT forwarded:
 *   · four LOCAL tools, appended to `tools/list` — they need this machine's disk, which the
 *     server by design never reads: `phd_index_project`, `phd_git_sync`, `phd_sync_session`,
 *     `phd_save_skill`;
 *   · `ping` — answered here, so "is the proxy alive" does not depend on the network.
 *
 * Transport: newline-delimited JSON-RPC 2.0 on stdin/stdout (the MCP stdio transport). stdout
 * carries protocol messages ONLY; anything for a human goes to stderr.
 *
 * >>> RESTRICTION: the token is read from the config per request (so a `phd login` while Claude
 * Code is open is picked up) and sent only in the Authorization header to the configured URL.
 */
import path from "node:path";
import { agentVersion, ApiError, brokeOff, explain } from "./api.mjs";
import { clientFor } from "./client.mjs";
import { loadConfig } from "./config.mjs";
import { registerDevice, isRegistered } from "./device.mjs";
import { printable } from "./log.mjs";
import { activeLink } from "./project.mjs";
import { pushGit, pushIndex } from "./push.mjs";
import { listed } from "./services.mjs";
import { isObject, saveSkill, shown } from "./skillsSave.mjs";
import { sessionById, syncSession, transcriptsForRoot } from "./sessions.mjs";
import { readState } from "./state.mjs";

const PATH_ARG = { path: { type: "string", description: "A folder inside the project (default: the folder Claude Code was started in)." } };
/**
 * What a client is told about a local tool, in the same words the dashboard uses for its own
 * (`lib/mcp/rpc.ts` there). Every hint is written out: left out, the protocol's defaults say "may
 * destroy data" and "may reach anything on the internet".
 *
 * >>> RULE: cautious where unsure. A tool that REPLACES what the dashboard held (the last index,
 * the last git state) says destructive; the transcript upload only appends, so it does not. Only
 * `phd_git_sync` can leave this machine for somewhere other than the dashboard (`git fetch`).
 */
const hints = (title, destructive, openWorld) => ({ title, readOnlyHint: false, destructiveHint: destructive, openWorldHint: openWorld });

export const LOCAL_TOOLS = [
  { name: "phd_index_project", title: "Index this checkout", annotations: hints("Index this checkout", true, false), description: "Index THIS machine's checkout of the linked project (tree, tech stack, libraries, features, dependency graph; Rust crates and Frappe apps when present) and send it to the dashboard. Run after adding or moving folders.", inputSchema: { type: "object", additionalProperties: false, properties: { ...PATH_ARG, app: { type: "string", description: "In a Frappe bench: the app to index." } } } },
  { name: "phd_git_sync", title: "Send git state", annotations: hints("Send git state", true, true), description: "Send this checkout's git state (branch, ahead/behind, changed files, recent commits) to the dashboard. Reads only; fetches from the remote only when `fetch` is true.", inputSchema: { type: "object", additionalProperties: false, properties: { ...PATH_ARG, fetch: { type: "boolean", description: "Run `git fetch` first so `behind` is current." } } } },
  { name: "phd_sync_session", title: "Upload Claude Code sessions", annotations: hints("Upload Claude Code sessions", false, false), description: "Upload this machine's Claude Code transcript(s) for the linked project to the dashboard, so the session can be read on another device. Incremental and safe to repeat.", inputSchema: { type: "object", additionalProperties: false, properties: { ...PATH_ARG, session: { type: "string", description: "One session id (default: every session of this project). It goes to the project of the folder it ran in, and is refused when that folder is not linked." } } } },
  { name: "phd_save_skill", title: "Save a skill here and send it", annotations: hints("Save a skill here and send it", true, false), description: "Create or update a skill in this computer's ~/.claude/skills/<name> and send it to the dashboard's library in one step. Use it, not phd_publish_skill, when this tool is offered. `files` are written and `remove` are taken out; every other file stays. A new skill needs a SKILL.md with `name` and `description`. Text only, at most 2 MB a file and 8 MB a call. Everything is checked before anything is written, and replaced files are copied first. The version sent waits until the owner publishes it on the Skills page. Hooks, plugin files, .mcp.json and `allowed-tools` are refused: the person adds those by hand.", inputSchema: { type: "object", additionalProperties: false, required: ["name"], properties: { name: { type: "string", description: "The skill's name: lower-case letters, digits and hyphens." }, files: { type: "array", description: "Files to create or replace, each with its whole text.", items: { type: "object", additionalProperties: false, required: ["path", "content"], properties: { path: { type: "string", description: "Relative to the skill folder, for example SKILL.md or topics/setup.md." }, content: { type: "string" } } } }, remove: { type: "array", description: "Paths that leave the skill.", items: { type: "string" } }, note: { type: "string", description: "What changed and its source, for the owner who publishes it." } } } },
];
const LOCAL = new Set(LOCAL_TOOLS.map((t) => t.name));

const rpcError = (id, code, message) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });
const text = (value, isError = false) => ({ content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value, null, 2) }], ...(isError ? { isError: true } : {}) });

/** POST one JSON-RPC message to the dashboard. → the parsed answer, or null for 202 (a notification). `repeat`: it only reads. */
async function forward(cfg, env, payload, repeat) {
  const res = await clientFor(cfg, env, { timeoutMs: 120_000 }).request("POST", "/api/mcp", { body: payload, raw: "text", repeat, headers: { accept: "application/json, text/event-stream" } });
  const body = (res.body ?? "").trim();
  if (res.status === 401) throw new ApiError("unauthorized", { status: 401 });
  if (!res.ok && !body.startsWith("{") && !body.startsWith("[")) throw new ApiError(`POST /api/mcp → ${res.status}`, { status: res.status });
  if (res.status === 202) return null;
  try {
    if (!(res.headers.get("content-type") ?? "").includes("text/event-stream")) return JSON.parse(body);
    const data = body.split(/\r?\n/).filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).filter(Boolean);
    return JSON.parse(data.at(-1) ?? "");
  } catch (e) { throw brokeOff(e, "POST /api/mcp"); }
}

/**
 * What Claude reads when a tool call got no answer. `hints` is what the dashboard's own list says about the tool.
 *
 * >>> RULE: never "it failed". The dashboard may have carried the call out, and a second one of the same kind was a
 * second card (#card1408). "It counts once" holds for a call that adds: the dashboard keeps its first answer for
 * 10 minutes. A move or an edit is not kept: what the card says by then may be a person's.
 */
function unanswered(e, name, hints) {
  if (e.neverLeft) return `This call never left the computer, so nothing was changed on the dashboard: ${explain(e)}.`;
  if (hints?.readOnlyHint) return `The dashboard's answer did not arrive (${e.message}). This call only reads, so send it again.`;
  const may = `The dashboard may have carried this out, but its answer did not arrive (${e.message}).`;
  return hints?.destructiveHint === false && !name.includes("_move_")
    ? `${may} Send the same call again within 10 minutes: it counts once.`
    : `${may} First read the card, or whatever else this call changes. Send the call again only if the change is not there.`;
}

/**
 * What is wrong with the arguments of a project's local tool, or null. It reads the tool's own schema, so the two cannot differ.
 *
 * >>> RULE: a misspelled argument is said back, and never passed over: `Fetch: true` was, and Claude believed that it had
 * fetched (#card1797). null is an argument left out: some clients name them all.
 */
function wrongArguments(name, args) {
  const takes = LOCAL_TOOLS.find((t) => t.name === name).inputSchema.properties, names = listed(Object.keys(takes));
  if (!isObject(args)) return `The arguments must be an object with ${names}`;
  for (const [key, value] of Object.entries(args)) {
    if (!Object.hasOwn(takes, key)) return `Unknown argument ${shown(key)}. This tool takes ${names}`;
    if (value !== null && typeof value !== takes[key].type) return `${key} must be ${takes[key].type === "boolean" ? "true or false" : "text"}`;
  }
  return null;
}

async function callLocal(name, args, { env, cwd }) {
  const cfg = loadConfig({ env, cwd });
  // before the checks below: a skill belongs to the person, not to a project, and is written signed out too
  if (name === "phd_save_skill") {
    try { const r = await saveSkill({ env, cfg, args }); return text(r.text, !r.ok); }
    catch (e) { return text(explain(e), true); }
  }
  const wrong = wrongArguments(name, args);
  if (wrong) return text(`${wrong}. Nothing was sent.`, true);
  if (!cfg.url || !cfg.token) return text("This machine is not signed in to the dashboard. In a terminal run: phd login", true);
  const dir = path.resolve(args.path || env.CLAUDE_PROJECT_DIR || cwd);
  const { link, reason } = activeLink(dir, cfg, env);
  if (!link) return text(reason === "other-dashboard" ? `${dir} is linked to a different dashboard than the one this machine is signed in to.` : `${dir} is not linked to a dashboard project. In a terminal run: phd link`, true);
  const api = clientFor(cfg, env);
  try {
    await requireGit(link.root);
    if (!isRegistered(readState(env), cfg, env)) await registerDevice(api, env);
    const live = loadConfig({ env, cwd });
    if (name === "phd_index_project") {
      const r = await pushIndex({ api, cfg: live, env, root: link.root, projectId: link.project, app: args.app || null });
      return text({ ok: true, indexed: r.target, sent: r.sent, files: r.index.fileCount, features: r.index.features.length, libraries: r.index.libraries.length, crates: r.rust?.crates.length ?? 0, ...(r.leftOut.length ? { leftOut: r.leftOut } : {}), ...(r.apis.length ? { offers: r.apis } : {}) });
    }
    if (name === "phd_git_sync") {
      const r = await pushGit({ api, cfg: live, env, root: link.root, projectId: link.project, fetch: args.fetch === true });
      return text({ ok: true, ...(args.fetch ? {documentation:REMINDER}:{}), at: r.at, ...(r.kept ? { kept: r.kept } : {}), ...(r.leftOut.length ? { leftOut: r.leftOut } : {}), repos: r.repos.map((g) => g.elsewhere ? { app: g.app, elsewhere: true } : ({ app: g.app, branch: g.branch, detached: g.detached, ahead: g.ahead, behind: g.behind, changed: g.changedCount, fetchedAt: g.fetchedAt, ...(g.fetchError ? { fetchError: g.fetchError } : {}) })) });
    }
    const one = args.session ? sessionById(env, live, args.session, link.root) : null;
    if (args.session && !one) return text(`Session ${shown(args.session)} is not on this computer, so nothing was sent. Leave session out to send every session of this project. A session of another computer is sent from there.`, true);
    if (one?.root) await requireGit(one.root);
    const list = one ? [one] : transcriptsForRoot(env, link.root).map((t) => ({ ...t, projectId: link.project }));
    const out = [];
    for (const t of list) {
      const r = await syncSession({ api, env, deviceId: live.deviceId, sessionId: t.sessionId, file: t.file, cwd: t.cwd, projectId: t.projectId, lockWaitMs: 5000 });
      out.push({ session: t.sessionId, status: r.status, sentBytes: r.sent, ...(t.projectId === link.project ? {} : { from: printable(t.cwd) }), ...(r.reason ? { reason: r.reason } : {}) });
    }
    return text({ ok: true, sessions: out });
  } catch (e) { return text(explain(e), true); }
}

/**
 * Answer one JSON-RPC message (not a batch). → the response object, or null for a notification.
 * `ctx.hints` is filled here: tool name → the annotations of the dashboard's last list.
 */
export async function handleMessage(msg, ctx) {
  const isRequest = msg && typeof msg === "object" && msg.id !== undefined && msg.id !== null;
  if (!msg || typeof msg !== "object" || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") return rpcError(msg?.id, -32600, "invalid request");
  if (msg.method === "ping") return isRequest ? { jsonrpc: "2.0", id: msg.id, result: {} } : null;
  if (msg.method === "tools/call" && LOCAL.has(msg.params?.name)) return { jsonrpc: "2.0", id: msg.id, result: await callLocal(msg.params.name, msg.params.arguments ?? {}, ctx) };

  const cfg = loadConfig({ env: ctx.env, cwd: ctx.cwd });
  const signedIn = !!(cfg.url && cfg.token);
  const tool = msg.method === "tools/call" ? String(msg.params?.name ?? "") : null, hints = ctx.hints?.get(tool);
  let answer = null, problem = null;
  if (signedIn) {
    try { answer = await forward(cfg, ctx.env, msg, tool === null || hints?.readOnlyHint === true); }
    catch (e) {
      if (isRequest && tool !== null && (e.status === 0 || e.status >= 500)) return { jsonrpc: "2.0", id: msg.id, result: text(unanswered(e, tool, hints), true) };
      problem = e instanceof ApiError && e.status === 401 ? "the dashboard did not accept this machine's token — in a terminal run: phd login" : explain(e);
    }
  } else problem = "this machine is not signed in to the dashboard — in a terminal run: phd login";
  if (!isRequest) return null;
  // it answered, and said no: a computer that is marked offline, a call that is too large
  if (answer?.error) problem = printable(answer.error.message ?? String(answer.error)).slice(0, 300);

  if (msg.method === "tools/list") {
    // local tools are always offered — they are the ones that still work with the dashboard unreachable
    const remote = Array.isArray(answer?.result?.tools) ? answer.result.tools.filter((t) => !LOCAL.has(t?.name)) : [];
    if (remote.length) ctx.hints = new Map(remote.map((t) => [t.name, t.annotations]));
    if (answer?.result) return { ...answer, result: { ...answer.result, tools: [...remote, ...LOCAL_TOOLS] } };
    if (problem) process.stderr.write(`[phd mcp] ${problem}\n`);
    return { jsonrpc: "2.0", id: msg.id, result: { tools: LOCAL_TOOLS } };
  }
  if (msg.method === "initialize" && !answer?.result) {
    // Starting must not fail because the network is down: come up with the local tools and say why.
    return { jsonrpc: "2.0", id: msg.id, result: { protocolVersion: msg.params?.protocolVersion ?? "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "phd", version: agentVersion() }, instructions: `The PhD Engineer dashboard is not reachable right now (${problem || "no answer"}). Only the local tools are available.` } };
  }
  // >>> RULE: always under the id of the call. A refusal of the dashboard can come without it, and Claude would wait for ever.
  if (answer?.result || answer?.error?.code) return { ...answer, id: msg.id };
  return rpcError(msg.id, -32001, problem || "the dashboard returned no answer");
}

/** Serve MCP on stdio until stdin closes. */
export function serveMcp({ env = process.env, cwd = process.cwd(), input = process.stdin, output = process.stdout } = {}) {
  const ctx = { env, cwd };
  const write = (obj) => { if (obj) output.write(JSON.stringify(obj) + "\n"); };
  let buffer = "", pending = 0, ended = false;
  return new Promise((resolve) => {
    const settle = () => { if (ended && pending === 0) resolve(); };
    const handleLine = async (line) => {
      let msg;
      try { msg = JSON.parse(line); } catch { return write(rpcError(null, -32700, "parse error")); }
      if (Array.isArray(msg)) {
        const out = (await Promise.all(msg.map((m) => handleMessage(m, ctx).catch((e) => rpcError(m?.id, -32603, String(e?.message ?? e)))))).filter(Boolean);
        return out.length ? write(out) : undefined;
      }
      write(await handleMessage(msg, ctx).catch((e) => rpcError(msg?.id, -32603, String(e?.message ?? e))));
    };
    input.setEncoding("utf8");
    input.on("data", (d) => {
      buffer += d;
      let nl;
      while ((nl = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (!line) continue;
        pending++;
        handleLine(line).finally(() => { pending--; settle(); });
      }
    });
    input.on("end", () => { ended = true; settle(); });
  });
}
