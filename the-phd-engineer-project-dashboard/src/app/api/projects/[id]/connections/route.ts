import { hasFramework } from "@/lib/frameworks";
import { getStore } from "@/lib/store";
import { wrongApp } from "@/lib/appScope";
import { cleanText } from "@/lib/sanitize";
import { connectionsOf, groupApp, MAX_APP_NOTE, type AllConnections, type ConnectionsAnswer } from "@/lib/connections";
import { json, fail, guard, notText, readJson, withBody, tooLong } from "@/lib/api";

type Ctx = { params: Promise<{ id: string }> };

/**
 * APP-WISE CONNECTED PROJECTS — a Frappe bench only.
 *
 *   GET  ?app=<app>  → what this bench's apps work with, plus who works with this project.
 *   POST             → connect one app of this bench to another project.
 *
 * >>> WHY Frappe only (user directive): a bench is a container of independent apps, so a
 * connection belongs to the APP. A single-codebase project has no apps to hang these off — for it,
 * project GROUPS already say the same thing, and a second mechanism would just be a duplicate.
 *
 * >>> The read is SYMMETRIC: any project — Frappe or not — sees the bench apps pointing at it, so
 * the far end is never in the dark about a connection it takes part in.
 *
 * >>> WHY `?all=1` is asked for: `phd link --all` connects whole projects, so Claude and the page of an app heard that nothing is
 * connected (#card1718). Overview has the group in its table, and would read each of its projects once more for nothing.
 */
export async function GET(req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  const query = new URL(req.url).searchParams, app = query.get("app");
  if (app && !/^[a-z][a-z0-9_]*$/i.test(app)) return fail("invalid app name", 400);
  const store = await getStore();
  const p = await store.getProjectInfo(id);
  if (!p) return fail("project not found", 404);
  const answer: ConnectionsAnswer = { frappe: hasFramework(p.framework, "frappe"), connections: await store.listAppConnections(id, app) };
  if (!query.has("all")) return json(answer);
  const { refs, shared, group } = await connectionsOf(p, app, undefined, answer.connections);
  return json({ ...answer, connected: refs, shared, group: group === null ? null : { name: group, app: groupApp(p) } } satisfies AllConnections);
}

export const POST = (req: Request, ctx: Ctx) => withBody(() => add(req, ctx));
async function add(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  const store = await getStore();
  // `role` is what the other project is to this app, `appRole` what this app is to that one.
  const b = await readJson<{ app?: string; connectedId?: string; connectedApp?: string; role?: string; appRole?: string; note?: string }>(req, { app: 1, connectedId: 1, connectedApp: 1, role: 1, appRole: 1, note: 1 });
  const wrong = notText(b, "app", "connectedId", "connectedApp", "role", "appRole", "note"); if (wrong) return wrong;

  const note = cleanText(b.note);
  const role = b.role?.trim() || null, appRole = b.appRole?.trim() || null;
  const long = tooLong("The note", note, MAX_APP_NOTE) ?? tooLong("The role", role, 200) ?? tooLong("The role of the app", appRole, 200); if (long) return long;

  const p = await store.getProjectInfo(id);
  if (!p) return fail("project not found", 404);
  if (!hasFramework(p.framework, "frappe")) return fail("app-wise connections are for Frappe bench projects — use project groups instead", 400);
  if (!b.app?.trim()) return fail("app is required — which app of this bench is connecting");
  if (!b.connectedId?.trim()) return fail("connectedId is required — the project this app works with");
  /*
    >>> Connecting to THIS bench is allowed and useful — a bench's apps depend on each other
    constantly. Only an app pointing at ITSELF is meaningless, so that is the single case refused.
  */
  if (b.connectedId === id && (b.connectedApp?.trim() || null) === b.app.trim()) return fail("an app cannot connect to itself");

  const near = await wrongApp(id, b.app); if (near) return near;
  const other = await store.getProjectInfo(b.connectedId);
  if (!other) return fail("that connected project doesn't exist", 404);
  const farApp = b.connectedApp?.trim() || null;
  const far = await wrongApp(other.id, farApp, other.id === id ? undefined : other.name); if (far) return far;

  try {
    const c = await store.addAppConnection({
      projectId: id, appRef: b.app.trim(), connectedId: b.connectedId,
      connectedApp: farApp, role, appRole, note: note || null,
    });
    return json(c, 201);
  } catch (e) {
    // Only this fault. When the database broke, nobody knows whether the connection is there (#card1408).
    if (/UNIQUE|constraint/i.test((e as Error).message || "")) return fail("These two are connected already.", 409);
    throw e;
  }
}
