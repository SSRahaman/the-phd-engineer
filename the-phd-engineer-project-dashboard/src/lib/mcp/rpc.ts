import { DOC_FETCH } from "../docs/rules";
import type { AddedKind } from "../store/types";
/**
 * The Model Context Protocol, server side — JSON-RPC 2.0 over one HTTP POST ("Streamable HTTP",
 * stateless form: a request in, a JSON response out; no session, no server-initiated stream).
 *
 * PURE: no I/O and no Next imports. It is handed the tools and says what to answer, so the whole
 * protocol surface is unit-tested without a server (test/mcp.test.ts).
 *
 * >>> WHY stateless: Cloud Run may answer two consecutive requests from two different instances,
 * and may stop an instance between them. Every request therefore carries everything needed to
 * answer it — the bearer token says who, the message says what.
 *
 * >>> A TOOL FAILING is not a protocol error. "No such card" comes back as a normal result with
 * `isError: true`, so the model reads the message and corrects itself. JSON-RPC errors are kept
 * for what the CLIENT got wrong: malformed JSON, an unknown method, an unknown tool.
 */

export type ToolScope = "read" | "write";

export interface McpTool {
  name: string;
  /** What a person sees in a client's tool list and permission prompt: a few plain words, no `phd_`. */
  title: string;
  description: string;
  scope: ToolScope;
  inputSchema: Record<string, unknown>;
  /** true for a tool that can replace or remove something that is then gone; false for one that only adds */
  destructive?: boolean;
  /** true for a tool that reaches a system outside the dashboard (a git forge). Everything else works on the dashboard's own data. */
  openWorld?: boolean;
  /**
   * Set on a tool that adds a thing, and would add a second one when the same call arrives twice. Such a call
   * counts once (`McpDeps.once`). `kind` is what it adds, `look` the tool that shows whether it is there.
   * >>> RULE for `look`: a list that begins with the newest, or `phd_search`. A long answer is cut at its end, and
   * there the new card of a large board was. Claude, told to send the call again if it is not there, did.
   */
  adds?: { kind: AddedKind; look: string };
  run(args: Record<string, unknown>): Promise<unknown>;
}

/** What a tool call answers: the result, and a sentence about it when there is one to say. */
export interface ToolAnswer { text: string; note?: string }

/**
 * What a client is told about a tool besides its name and its schema.
 *
 * >>> WHY every hint is written out, even when it is false: the protocol's defaults are the
 * cautious ones. A tool that says nothing is taken as one that may destroy data (`destructiveHint`
 * defaults to true) and may reach anything on the internet (`openWorldHint` defaults to true).
 * With the hints left out, "add a card" looked exactly as dangerous as "merge a pull request": a
 * client that asks before a destructive call asked before all of them, and a person who is asked
 * every time stops reading the question.
 *
 * >>> RULE: a hint may only ever be wrong in the cautious direction. `destructiveHint` is false
 * only for a tool that adds. `idempotentHint` is claimed for no tool: a repeated edit writes a second
 * history entry, and an adding call counts once for ten minutes only. It stays at the protocol's
 * default, false.
 *
 * >>> RESTRICTION: these are hints for a client's interface and nothing else. The lock is the
 * route's own permission check; nothing here grants or refuses a call.
 */
export function toolAnnotations(t: McpTool): Record<string, unknown> {
  const readOnly = t.scope === "read";
  return {
    title: t.title,
    readOnlyHint: readOnly,
    // "destructive" means something only for a tool that changes data
    ...(readOnly ? {} : { destructiveHint: t.destructive !== false }),
    openWorldHint: t.openWorld === true,
  };
}

/** One row of `tools/list`. `title` is given twice: at the top level (2025-06-18 on) and in the annotations (older clients). */
export function listedTool(t: McpTool): Record<string, unknown> {
  return { name: t.name, title: t.title, description: t.description, inputSchema: t.inputSchema, annotations: toolAnnotations(t) };
}

/** Thrown by a tool for a failure the MODEL should read (bad argument, not found, refused). `status` is the route's, when a route refused. */
export class ToolError extends Error {
  readonly status?: number;
  constructor(message: string, status?: number) { super(message); this.name = "ToolError"; this.status = status; }
}

/**
 * Newest first. The server speaks whichever of these the client asked for, else the newest.
 *
 * >>> RULE: a revision is added here only after its pages were read at modelcontextprotocol.io and
 * each thing it asks of a server like this one is either built or written down as not offered
 * (app/api/mcp/README.md, "Revisions"). The list is a promise to the client, not a wish.
 */
export const PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"] as const;

/** The first revision whose `serverInfo` has a description, icons and a website. */
const SERVER_CARD_SINCE = "2025-11-25";

/** One picture of the server for a client to draw: where it is, what kind, how large. */
export interface ServerIcon { src: string; mimeType?: string; sizes?: string[] }

export interface ServerInfo {
  name: string;
  title?: string;
  version: string;
  /** these three: revision 2025-11-25 on (see serverInfoFor) */
  description?: string;
  icons?: ServerIcon[];
  websiteUrl?: string;
}

/**
 * `serverInfo` as the agreed revision defines it.
 * >>> WHY not send everything to everyone: a client that asked for an older revision validates
 * against that revision. Most ignore a field they do not know; one that does not would refuse to
 * connect, and the person would see "failed" with nothing to act on. Revisions are dates, so
 * comparing them as text is comparing them in time.
 */
export function serverInfoFor(version: string, info: ServerInfo): ServerInfo {
  if (version >= SERVER_CARD_SINCE) return info;
  return { name: info.name, ...(info.title ? { title: info.title } : {}), version: info.version };
}

/**
 * The `MCP-Protocol-Version` header of an HTTP request, held to the list above. Null when the
 * request may go on; otherwise the body of the 400 to answer with.
 *
 * >>> RULE (the transport, 2025-11-25): an invalid or unsupported value is answered 400 Bad
 * Request. No header at all is fine: an older client sends none.
 * >>> WHY `initialize` goes through whatever the header says: the header carries the revision
 * that was AGREED, and at initialize nothing is agreed yet. The revision is settled in the body,
 * and the answer names one this server speaks. A client that puts its own newest revision in the
 * header of that first request must get the negotiation, not a refusal it cannot recover from.
 * >>> RESTRICTION: the answer lists what is supported and repeats nothing the client sent.
 */
export function protocolHeaderProblem(header: string | null, payload: unknown): RpcResponse | null {
  const value = header?.trim() ?? "";
  if (!value || (PROTOCOL_VERSIONS as readonly string[]).includes(value)) return null;
  const single = payload && typeof payload === "object" && !Array.isArray(payload) ? (payload as { method?: unknown }) : null;
  if (single?.method === "initialize") return null;
  return {
    jsonrpc: "2.0",
    id: null,
    error: { code: -32600, message: "Unsupported MCP-Protocol-Version", data: { supported: [...PROTOCOL_VERSIONS] } },
  };
}

/* ── resources and prompts ────────────────────────────────────────────────────────────── */

/**
 * Three ways to reach the same data, told apart by WHO decides:
 *   · a tool     — the MODEL calls it, when it judges it needs to;
 *   · a resource — a PERSON attaches it to the conversation (a skill, a project's brief);
 *   · a prompt   — a PERSON starts it, like a command ("work by this skill").
 *
 * >>> RULE: reading a resource or getting a prompt changes nothing. A client may list and read
 * them on its own, to fill a menu or show a preview, with no person asking. Anything that changes
 * data stays a tool, where the read/write split and the route's own check apply.
 *
 * >>> RESTRICTION: text only. A file that is not text is described, never sent as bytes: a
 * model cannot use the bytes, and a context is not a disk.
 */
export interface McpResource { uri: string; name: string; title?: string; description?: string; mimeType?: string }
export interface McpResourceTemplate { uriTemplate: string; name: string; title?: string; description?: string; mimeType?: string }
export interface McpResourceText { uri: string; mimeType?: string; text: string }
export interface McpResources {
  list(): Promise<McpResource[]>;
  templates: McpResourceTemplate[];
  /** null = there is no such resource. A `ToolError` says, in words for the reader, why it could not be read. */
  read(uri: string): Promise<McpResourceText[] | null>;
}
export interface McpPromptArgument { name: string; title?: string; description: string; required?: boolean }
export interface McpPrompt {
  name: string;
  title: string;
  description: string;
  arguments: McpPromptArgument[];
  /** → the words put into the conversation as the person's own message. Only declared arguments arrive. */
  get(args: Record<string, string>): Promise<string>;
}

/** A URI or a prompt argument longer than this is refused before anything looks at it. */
export const MAX_URI_CHARS = 2000;
export const MAX_PROMPT_ARG_CHARS = 4000;
/** JSON-RPC error codes the protocol gives a meaning to (the same in every revision listed above). */
const RESOURCE_NOT_FOUND = -32002;

export interface McpDeps {
  tools: McpTool[];
  /** does the caller hold the write permission? */
  canWrite: boolean;
  serverInfo: ServerInfo;
  /** told to the model once, at initialize: how to use this server */
  instructions: string;
  /** what a person can attach; left out = this server offers none and says so at initialize */
  resources?: McpResources;
  /** what a person can start; left out or empty = none */
  prompts?: McpPrompt[];
  /**
   * Carries out a call to a tool that adds (`McpTool.adds`) once, however often it arrives (once.ts).
   * It is handed in, because only a database can say which copy came first. Left out, every call runs.
   */
  once?(tool: McpTool, args: Record<string, unknown>): Promise<ToolAnswer>;
}

interface RpcRequest { jsonrpc?: unknown; id?: unknown; method?: unknown; params?: unknown }
type RpcId = string | number | null;
export interface RpcResponse { jsonrpc: "2.0"; id: RpcId; result?: unknown; error?: { code: number; message: string; data?: unknown } }

const ok = (id: RpcId, result: unknown): RpcResponse => ({ jsonrpc: "2.0", id, result });
const err = (id: RpcId, code: number, message: string): RpcResponse => ({ jsonrpc: "2.0", id, error: { code, message } });

/**
 * One refusal for a whole request: the caller may not come in at all.
 * >>> RULE: it carries the id of the call. `phd mcp` hands it to Claude Code as it is, and there an answer
 * without the id belongs to no call: Claude waits for it until the time runs out. A batch has no one id.
 */
export function refused(payload: unknown, message: string): RpcResponse {
  const id = (payload as RpcRequest | null)?.id;
  return err(typeof id === "string" || typeof id === "number" ? id : null, -32000, message);
}

/** One tool result is one message the model reads; a board with 300 cards must not flood its context. */
export const MAX_RESULT_CHARS = 60_000;

export function toolText(value: unknown): string {
  const text = typeof value === "string" ? value : JSON.stringify(value, null, 1) ?? "null";
  if (text.length <= MAX_RESULT_CHARS) return text;
  return `${text.slice(0, MAX_RESULT_CHARS)}\n… (cut: ${text.length - MAX_RESULT_CHARS} more characters. Ask for less — a narrower tool, a filter, or a limit.)`;
}

/**
 * What to say when a tool broke in the middle.
 * >>> RULE: never "nothing was changed" of a tool that writes. It can break after it stored something,
 * and Claude, told that nothing was stored, sent it again (#card1408).
 */
function brokeOff(t: McpTool): string {
  if (t.scope === "read") return `${t.name} failed on the server. Nothing was changed.`;
  return `${t.name} broke off on the server. It may have been carried out or not. Look${t.adds ? ` with ${t.adds.look}` : ""} before you send it again.`;
}

function visibleTools(deps: McpDeps): McpTool[] {
  // A read-only caller is not shown tools it cannot use: a model does not try what it cannot see.
  return deps.canWrite ? deps.tools : deps.tools.filter((t) => t.scope === "read");
}

/** Answer one JSON-RPC message. null = a notification: nothing to send back. */
export async function handleMessage(msg: unknown, deps: McpDeps): Promise<RpcResponse | null> {
  if (!msg || typeof msg !== "object" || Array.isArray(msg)) return err(null, -32600, "Invalid Request");
  const m = msg as RpcRequest;
  const isNotification = m.id === undefined;
  const id: RpcId = typeof m.id === "string" || typeof m.id === "number" ? m.id : null;
  if (m.jsonrpc !== "2.0" || typeof m.method !== "string") return isNotification ? null : err(id, -32600, "Invalid Request");
  if (isNotification) return null; // notifications/initialized, notifications/cancelled, …
  const params = (m.params && typeof m.params === "object" ? m.params : {}) as Record<string, unknown>;

  switch (m.method) {
    case "initialize": {
      const asked = typeof params.protocolVersion === "string" ? params.protocolVersion : "";
      const version = (PROTOCOL_VERSIONS as readonly string[]).includes(asked) ? asked : PROTOCOL_VERSIONS[0];
      return ok(id, {
        protocolVersion: version,
        // Only what this server really has. A capability named here is a promise: a client that
        // sees `resources` will call resources/list and show the person what came back.
        capabilities: {
          tools: { listChanged: false },
          ...(deps.resources ? { resources: { subscribe: false, listChanged: false } } : {}),
          ...(deps.prompts?.length ? { prompts: { listChanged: false } } : {}),
        },
        serverInfo: serverInfoFor(version, deps.serverInfo),
        instructions: deps.instructions,
      });
    }
    case "ping":
      return ok(id, {});
    case "tools/list":
      return ok(id, {
        tools: visibleTools(deps).map(listedTool),
      });
    case "tools/call": {
      const name = typeof params.name === "string" ? params.name : "";
      const tool = deps.tools.find((t) => t.name === name);
      if (!tool) return err(id, -32602, `Unknown tool: ${name || "(none)"}`);
      const fail = (text: string) => ok(id, { content: [{ type: "text", text }], isError: true });
      if (tool.scope === "write" && !deps.canWrite) return fail(`${name} changes data, and this connection is read-only. Reconnect with a token that has the write permission.`);
      const given = (params.arguments && typeof params.arguments === "object" && !Array.isArray(params.arguments) ? params.arguments : {}) as Record<string, unknown>;
      try {
        const args = argumentsOf(tool, given);
        const answer: ToolAnswer = tool.adds && deps.once ? await deps.once(tool, args) : { text: toolText(await tool.run(args)) };
        const content = [{ type: "text", text: answer.text }];
        // Beside the result and not in it: what reads the result as JSON still can.
        if (answer.note) content.push({ type: "text", text: answer.note });
        if (tool.scope === "read" && name.startsWith("phd_")) content.push({ type: "text", text: DOC_FETCH });
        return ok(id, { content });
      } catch (e) {
        if (e instanceof ToolError) return fail(e.message);
        // An unexpected failure: say that it failed, not how — internals stay in the server log.
        console.error(`[mcp] ${name} failed:`, e);
        return fail(brokeOff(tool));
      }
    }
    // Asked for by some clients at start-up even when the capability was not offered: an empty
    // list is a friendlier answer than an error that aborts their connection.
    case "resources/list": {
      if (!deps.resources) return ok(id, { resources: [] });
      try {
        return ok(id, { resources: await deps.resources.list() });
      } catch (e) {
        console.error("[mcp] resources/list failed:", e);
        return err(id, -32603, "The list of resources could not be read on the server.");
      }
    }
    case "resources/templates/list": return ok(id, { resourceTemplates: deps.resources?.templates ?? [] });
    case "resources/read": {
      const uri = typeof params.uri === "string" ? params.uri : "";
      if (!uri) return err(id, -32602, "resources/read needs a `uri`.");
      if (uri.length > MAX_URI_CHARS) return err(id, -32602, "That `uri` is too long to be one of this server's resources.");
      const notFound = (message: string): RpcResponse => ({ jsonrpc: "2.0", id, error: { code: RESOURCE_NOT_FOUND, message, data: { uri } } });
      try {
        const contents = deps.resources ? await deps.resources.read(uri) : null;
        if (!contents) return notFound("Resource not found. resources/list and resources/templates/list say what there is.");
        return ok(id, { contents: contents.map((c) => ({ ...c, text: toolText(c.text) })) });
      } catch (e) {
        if (e instanceof ToolError) return notFound(e.message);
        console.error("[mcp] resources/read failed:", e);
        return err(id, -32603, "That resource could not be read on the server.");
      }
    }
    case "prompts/list":
      // `get` is how this server answers; a client is sent only what describes the prompt
      return ok(id, { prompts: (deps.prompts ?? []).map((p) => ({ name: p.name, title: p.title, description: p.description, arguments: p.arguments })) });
    case "prompts/get": {
      const name = typeof params.name === "string" ? params.name : "";
      const prompt = (deps.prompts ?? []).find((p) => p.name === name);
      if (!prompt) return err(id, -32602, `Unknown prompt: ${name || "(none)"}`);
      const given = (params.arguments && typeof params.arguments === "object" && !Array.isArray(params.arguments) ? params.arguments : {}) as Record<string, unknown>;
      const args: Record<string, string> = {};
      // Only the arguments the prompt declares are read: a stray key cannot reach `get`.
      for (const a of prompt.arguments) {
        const v = given[a.name];
        if (v === undefined || v === null || (typeof v === "string" && !v.trim())) {
          if (a.required) return err(id, -32602, `The prompt "${name}" needs \`${a.name}\`: ${a.description}.`);
          continue;
        }
        if (typeof v !== "string") return err(id, -32602, `\`${a.name}\` must be text.`);
        if (v.length > MAX_PROMPT_ARG_CHARS) return err(id, -32602, `\`${a.name}\` is too long (at most ${MAX_PROMPT_ARG_CHARS} characters).`);
        args[a.name] = v.trim();
      }
      try {
        const text = await prompt.get(args);
        return ok(id, { description: prompt.description, messages: [{ role: "user", content: { type: "text", text: toolText(text) } }] });
      } catch (e) {
        // a wrong argument ("no such skill") is the person's to fix: say it; anything else stays in the log
        if (e instanceof ToolError) return err(id, -32602, e.message);
        console.error(`[mcp] prompt ${name} failed:`, e);
        return err(id, -32603, `The prompt "${name}" could not be prepared on the server.`);
      }
    }
    default:
      return err(id, -32601, `Method not found: ${m.method}`);
  }
}

/**
 * Answer an HTTP body: one message, or a batch.
 * `body: null` with 202 = it was only notifications; nothing is sent back (per the transport spec).
 */
export async function handlePayload(payload: unknown, deps: McpDeps): Promise<{ status: number; body: RpcResponse | RpcResponse[] | null }> {
  if (Array.isArray(payload)) {
    if (!payload.length || payload.length > 50) return { status: 400, body: err(null, -32600, "Invalid Request") };
    const out: RpcResponse[] = [];
    // In order, not in parallel: "create the card, then move it" in one batch must happen in that order.
    for (const m of payload) {
      const r = await handleMessage(m, deps);
      if (r) out.push(r);
    }
    return out.length ? { status: 200, body: out } : { status: 202, body: null };
  }
  const r = await handleMessage(payload, deps);
  return r ? { status: 200, body: r } : { status: 202, body: null };
}

/* ── small schema helpers, so a tool table stays readable ─────────────────────────────── */

type Prop = Record<string, unknown>;
export const s = {
  str: (description: string, extra: Prop = {}): Prop => ({ type: "string", description, ...extra }),
  /** A text, and how many characters it can have. The route refuses a longer one; `test/mcpArguments.test.ts` holds both numbers together. */
  text: (description: string, maxLength: number): Prop => ({ type: "string", description, maxLength }),
  num: (description: string): Prop => ({ type: "number", description }),
  bool: (description: string): Prop => ({ type: "boolean", description }),
  list: (description: string, items: Prop = { type: "string" }, maxItems?: number): Prop => ({ type: "array", description, items, ...(maxItems ? { maxItems } : {}) }),
  oneOf: (description: string, values: readonly string[]): Prop => ({ type: "string", description, enum: values }),
};

export function schema(properties: Record<string, Prop> = {}, required: string[] = []): Record<string, unknown> {
  return { type: "object", properties, ...(required.length ? { required } : {}), additionalProperties: false };
}

/** What a list holds, for the sentence that asks for one: `{ name, color }`, or two texts. */
const listOf = ({ properties }: { properties?: object }) => (properties ? ` of { ${Object.keys(properties).join(", ")} }` : ', like ["one", "two"]');

/**
 * A value as the schema says it, or a sentence that says what is wrong with it. `at` names its place: "files[2].kind".
 * A model writes 19 for the version "19" and "20" for a limit, and both can only mean one thing. A list is no text, and neither is a
 * number with a point: 3.10 reaches us as 3.1. A known word may have blanks around it.
 *
 * >>> WHY all of it is said back: each was dropped without a word, and the answer was "ok". `tags: "logo"` took all tags off a picture
 * (#card1720), `priority: "critical"` cleared the one that was there, and a card with `description` came without its text (#card1797).
 * >>> WHY one text with commas passes where the schema names the words (`kinds` of phd_search): it says the same there, and works.
 */
function fitted(prop: Prop, value: unknown, at: string): unknown {
  const no = (must: string) => new ToolError(`\`${at}\` must be ${must}. Nothing was done.`);
  if (prop.type === "string") {
    if (typeof value !== "string" && !Number.isSafeInteger(value)) throw no("a text, in quotes");
    const text = String(value), known = prop.enum as string[] | undefined;
    if (known && text && !known.includes(text.trim())) throw no(`one of: ${known.join(", ")}`);
    return known ? text.trim() : text;
  }
  if (prop.type === "number" || prop.type === "boolean") {
    if (typeof value === "string" && !value.trim()) return undefined;
    const said = typeof value === "string" ? { true: true, false: false }[value] ?? Number(value) : value;
    if (typeof said !== prop.type || Number.isNaN(said)) throw no(prop.type === "number" ? "a whole number" : "true or false");
    return said;
  }
  if (prop.type === "array") {
    const items = prop.items as Prop;
    if (items.enum && typeof value === "string") return value;
    if (!Array.isArray(value) || value.some((v) => v == null)) throw no(`a list${listOf(items)}`);
    return value.map((v, i) => fitted(items, v, `${at}[${i}]`));
  }
  if (typeof value !== "object" || Array.isArray(value)) throw no(`an object${prop.properties ? ` with ${Object.keys(prop.properties).join(", ")}` : ""}`);
  const missing = ((prop.required ?? []) as string[]).filter((key) => (value as Record<string, unknown>)[key] == null);
  if (missing.length) throw new ToolError(`\`${at}\` needs ${missing.map((key) => `\`${key}\``).join(" and ")}. Nothing was done.`);
  return fields(prop, value as Record<string, unknown>, `\`${at}\``, `${at}.`);
}

/** What was sent as an id, a ref or a title, for a sentence that repeats it. A whole text can stand in its place. */
export const short = (value: string): string => (value.length > 60 ? `${value.slice(0, 60)}…` : value);
/** The name of a field that was sent, for a sentence. A text in its place is not repeated. */
const nameOf = (key: string): string | undefined => (/^[\w.-]+$/.test(key) ? short(key) : undefined);

/**
 * The fields of an object, each as the schema says it. `whose` takes them, and `before` stands before their names.
 * >>> RULE: null counts as left out, at every depth. A route may read it as "take this away", and `purpose: null` beside new use cases
 * took the purpose of a feature with it (#card1797).
 */
function fields({ properties, additionalProperties }: Prop, given: Record<string, unknown>, whose: string, before = ""): Record<string, unknown> {
  const named = (properties ?? {}) as Record<string, Prop>, others = additionalProperties as Prop | undefined;
  const sent = Object.entries(given).filter(([, value]) => value != null), strange = others ? [] : sent.filter(([key]) => !Object.hasOwn(named, key));
  const names = strange.flatMap(([key]) => nameOf(key) ?? []).slice(0, 3).map((name) => `\`${name}\``).join(", ");
  if (strange.length) throw new ToolError(`${whose} does not know ${names || "one of the names"}. It takes ${Object.keys(named).join(", ")}. Nothing was done.`);
  // `hasOwn`, because a feature can be called "constructor".
  return Object.fromEntries(sent.map(([key, value]) => (Object.hasOwn(named, key) ? [key, fitted(named[key], value, before + key)] : [key, fitted(others ?? {}, value, before + (nameOf(key) ?? "…"))])));
}

/** What a tool is called with. One that takes nothing is not asked: some clients send it a field of their own. */
const argumentsOf = ({ name, inputSchema }: McpTool, given: Record<string, unknown>): Record<string, unknown> =>
  (Object.keys(inputSchema.properties ?? {}).length ? fields(inputSchema, given, name) : {});

/** Read a required string argument, or fail in words the model can act on. */
export function need(args: Record<string, unknown>, key: string): string {
  const v = args[key];
  if (typeof v !== "string" || !v.trim()) throw new ToolError(`"${key}" is required. Nothing was done.`);
  return v.trim();
}
export function opt(args: Record<string, unknown>, key: string): string | undefined {
  const v = args[key];
  return typeof v === "string" && v.trim() ? v.trim() : undefined;
}
/**
 * The same two for a text that is kept, and not for a name or an id.
 * >>> RULE: as it was sent. Four blanks at the beginning make the first line of Markdown code, and it was stored without them (#card1797).
 */
export const needText = (args: Record<string, unknown>, key: string): string => { need(args, key); return args[key] as string; };
export const optText = (args: Record<string, unknown>, key: string): string | undefined => (opt(args, key) ? (args[key] as string) : undefined);
/** A number that counts something, so it is whole and not below zero. */
export function whole(args: Record<string, unknown>, key: string): number | undefined {
  const v = args[key];
  if (v == null) return undefined;
  if (!Number.isSafeInteger(v) || (v as number) < 0) throw new ToolError(`\`${key}\` must be a whole number. Nothing was done.`);
  return v as number;
}
