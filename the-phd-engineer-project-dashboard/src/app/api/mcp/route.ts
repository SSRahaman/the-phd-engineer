import { BodyError, caller, readText } from "@/lib/api";
import { hasScope, PRINCIPAL_HEADER, signInKey, signPrincipal } from "@/lib/auth/principal";
import { onceFor } from "@/lib/mcp/once";
import { handlePayload, protocolHeaderProblem, refused } from "@/lib/mcp/rpc";
import { authRequired, publicOrigin } from "@/lib/runtime";
import { buildTools, MCP_INSTRUCTIONS, serverCard, type Via } from "./tools";
import { buildResources } from "./resources";
import { buildPrompts } from "./prompts";

/**
 * The dashboard as an MCP server — `POST /api/mcp`, JSON-RPC over HTTP (see README.md here and
 * lib/mcp/rpc.ts for the protocol).
 *
 * Connect Claude Code to it with:
 *   claude mcp add --transport http phd https://<your-dashboard>/api/mcp
 * Claude signs in through the dashboard's own OAuth server (discovered from the 401 below), or
 * sends an access token created under Access.
 *
 * >>> WHY one stateless POST: Cloud Run may answer two requests from two instances. There is no
 * session to lose, so there is nothing to pin, resume or clean up.
 */

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "authorization, content-type, mcp-protocol-version, mcp-session-id",
  "access-control-allow-methods": "POST, OPTIONS",
  "access-control-max-age": "600",
};

/** The largest JSON-RPC message taken, counted on the bytes read (the proxy's 8 MB is the outer bound). */
const MAX_RPC_BODY = 4_000_000;

/** >>> WHY: a text that was cut can end in half an emoji. A client in Python fails as soon as it writes that on, and the whole answer is lost. */
const wholeSigns = (_name: string, value: unknown) => (typeof value === "string" ? value.toWellFormed() : value);
const reply = (body: unknown, status = 200, extra: Record<string, string> = {}) =>
  new Response(body === null ? null : JSON.stringify(body, wholeSigns), {
    status,
    headers: { ...(body === null ? {} : { "content-type": "application/json" }), "cache-control": "no-store", ...CORS, ...extra },
  });

/** How the tools reach the route handlers as this caller (see `Via` in tools.ts). */
function viaFor(req: Request, signed: string | null): Via {
  const headers: Record<string, string> = {};
  if (signed) headers[PRINCIPAL_HEADER] = signed;
  else {
    // Open local dashboard: the handlers authorise from the same two headers the request came with.
    const auth = req.headers.get("authorization");
    const site = req.headers.get("sec-fetch-site");
    if (auth) headers.authorization = auth;
    if (site) headers["sec-fetch-site"] = site;
  }
  return { origin: publicOrigin(req), headers };
}

export async function POST(req: Request) {
  const who = await caller(req, "read");
  if (who instanceof Response && who.status === 401) {
    // >>> The `WWW-Authenticate` pointer is how an MCP client finds the OAuth server to sign in
    // with (RFC 9728). Without it Claude Code reports "unauthorized" and stops.
    const meta = `${publicOrigin(req)}/.well-known/oauth-protected-resource`;
    const headers = new Headers(who.headers);
    for (const [k, v] of Object.entries(CORS)) headers.set(k, v);
    headers.set("www-authenticate", `Bearer resource_metadata="${meta}"`);
    return new Response(who.body, { status: who.status, headers });
  }

  // Not `readJson`: JSON-RPC takes a list of messages too, and has its own words for what cannot be read.
  let payload: unknown;
  try { payload = JSON.parse(await readText(req, MAX_RPC_BODY)); } catch (e) {
    if (e instanceof BodyError && e.status === 413) {
      return reply({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Request too large" } }, 413);
    }
    return reply({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, 400);
  }

  // Known, but it may not: a computer that is marked offline in Devices (#card1433).
  // >>> RULE: no `WWW-Authenticate` here. Signing in again would change nothing.
  if (who instanceof Response) return reply(refused(payload, ((await who.json()) as { error: string }).error), who.status);

  // >>> RULE (the transport): a revision this server does not speak, named in the header, is a
  // 400. `initialize` is the one request let through; protocolHeaderProblem says why.
  const unsupported = protocolHeaderProblem(req.headers.get("mcp-protocol-version"), payload);
  if (unsupported) return reply(unsupported, 400);

  const via = viaFor(req, authRequired() ? signPrincipal(who) : null);
  const { status, body } = await handlePayload(payload, {
    tools: buildTools(via),
    // what a person attaches and starts; both only read, through the same routes as the tools
    resources: buildResources(via),
    prompts: buildPrompts(via),
    canWrite: hasScope(who, "write"),
    once: onceFor(signInKey(who)),
    serverInfo: serverCard(via.origin),
    instructions: MCP_INSTRUCTIONS,
  });
  return reply(body, status);
}

/** A stateless server has no stream to open and no session to end. */
export function GET() {
  return reply({ jsonrpc: "2.0", id: null, error: { code: -32000, message: "This server answers POST only." } }, 405, { allow: "POST, OPTIONS" });
}

export function DELETE() {
  return reply(null, 405, { allow: "POST, OPTIONS" });
}

export function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS });
}
