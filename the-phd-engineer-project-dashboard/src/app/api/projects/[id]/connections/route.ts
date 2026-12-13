import { getStore } from "@/lib/store";
import { listBenchApps } from "@/lib/benchApps";
import { benchRoot } from "@/lib/projectPaths";
import { sanitizeHtml } from "@/lib/sanitize";
import { json, fail, guard, readJson } from "@/lib/api";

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
 */
export async function GET(req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  const app = new URL(req.url).searchParams.get("app");
  if (app && !/^[a-z][a-z0-9_]*$/i.test(app)) return fail("invalid app name", 400);
  const store = await getStore();
  const p = await store.getProject(id);
  if (!p) return fail("project not found", 404);
  return json({
    frappe: p.framework === "frappe",
    connections: await store.listAppConnections(id, app),
  });
}

export async function POST(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  const store = await getStore();
  const b = await readJson<{ app?: string; connectedId?: string; connectedApp?: string; role?: string; note?: string }>(req);

  const p = await store.getProject(id);
  if (!p) return fail("project not found", 404);
  if (p.framework !== "frappe") return fail("app-wise connections are for Frappe bench projects — use project groups instead", 400);
  if (!b.app?.trim()) return fail("app is required — which app of this bench is connecting");
  if (!b.connectedId?.trim()) return fail("connectedId is required — the project this app works with");
  /*
    >>> Connecting to THIS bench is allowed and useful — a bench's apps depend on each other
    constantly. Only an app pointing at ITSELF is meaningless, so that is the single case refused.
  */
  if (b.connectedId === id && (b.connectedApp?.trim() || null) === b.app.trim()) return fail("an app cannot connect to itself");

  // >>> The app must really exist in THIS bench. Otherwise a typo silently creates a connection
  // for an app that isn't there, and it would sit in the AI's context as a fact.
  const bench = benchRoot(p);
  if (!bench) return fail("this project has no bench folder set");
  const apps = (await listBenchApps(bench)).map((a) => a.name);
  if (!apps.includes(b.app.trim())) return fail(`"${b.app.trim()}" is not an app in this bench`);

  const other = await store.getProject(b.connectedId);
  if (!other) return fail("that connected project doesn't exist", 404);
  // If the far end is a bench, the named app must exist there too. (Same bench → same list.)
  const farApp = b.connectedApp?.trim() || null;
  if (farApp) {
    const farBench = benchRoot(other);
    const farApps = farBench ? (other.id === p.id ? apps : (await listBenchApps(farBench)).map((a) => a.name)) : [];
    if (!farApps.includes(farApp)) return fail(`"${farApp}" is not an app in ${other.name}`);
  }

  try {
    const c = await store.addAppConnection({
      projectId: id, appRef: b.app.trim().slice(0, 80), connectedId: b.connectedId,
      connectedApp: farApp, role: b.role?.trim().slice(0, 80) || null,
      note: b.note ? sanitizeHtml(b.note).slice(0, 4000) : null,
    });
    return json(c, 201);
  } catch {
    return fail("that connection already exists", 409);
  }
}
