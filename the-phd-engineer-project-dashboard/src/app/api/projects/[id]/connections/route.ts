import { hasFramework } from "@/lib/frameworks";
import { getStore } from "@/lib/store";
import { knownApps } from "@/lib/deviceData";
import { cleanText } from "@/lib/sanitize";
import { connectionsOf, groupApp, MAX_APP_NOTE, type AllConnections, type ConnectionsAnswer } from "@/lib/connections";
import { json, fail, guard, notText, readJson, withBody, tooLong, longApp } from "@/lib/api";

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
  const b = await readJson<{ app?: string; connectedId?: string; connectedApp?: string; role?: string; appRole?: string; note?: string }>(req);
  const wrong = notText(b, "app", "connectedId", "connectedApp", "role", "appRole", "note"); if (wrong) return wrong;

  const note = cleanText(b.note);
  const role = b.role?.trim() || null, appRole = b.appRole?.trim() || null;
  const long = tooLong("The note", note, MAX_APP_NOTE) ?? tooLong("The role", role, 80) ?? tooLong("The role of the app", appRole, 80) ?? longApp(b.app?.trim()) ?? longApp(b.connectedApp?.trim()); if (long) return long;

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

  // >>> The app must really exist in THIS bench. Otherwise a typo silently creates a connection
  // for an app that isn't there, and it would sit in the AI's context as a fact.
  /*
    >>> App names are checked against what a device REPORTED for the bench, when one has. The
    server cannot list `apps/` itself. Before any device has reported, the name is accepted on its
    format alone — refusing would make connections unusable on a project created from a phone.
  */
  const APP = /^[a-z][a-z0-9_]*$/i;
  if (!APP.test(b.app.trim())) return fail("invalid app name", 400);
  const apps = await knownApps(id);
  if (apps.length && !apps.includes(b.app.trim())) return fail(`"${b.app.trim()}" is not an app in this bench — known apps: ${apps.join(", ")}`);

  const other = await store.getProjectInfo(b.connectedId);
  if (!other) return fail("that connected project doesn't exist", 404);
  const farApp = b.connectedApp?.trim() || null;
  if (farApp) {
    if (!APP.test(farApp)) return fail("invalid connected app name", 400);
    const farApps = other.id === p.id ? apps : await knownApps(other.id);
    if (farApps.length && !farApps.includes(farApp)) return fail(`"${farApp}" is not an app in ${other.name}`);
  }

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
