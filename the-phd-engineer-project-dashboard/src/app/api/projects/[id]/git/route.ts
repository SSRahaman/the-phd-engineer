import { getStore } from "@/lib/store";
import { normalizeRepoUrl, withoutSecrets } from "@/lib/repoUrl";
import { forgeInfo, createPR, mergePR, repoApiOrigin } from "@/lib/forge";
import { ENV_TOKEN_NEEDS_ADMIN, mayChangePrs, tokenForProject } from "@/lib/forgeAuth";
import { listGitSnapshots, repoIn } from "@/lib/deviceData";
import { needsApp, repoOf } from "@/lib/services";
import { tell } from "@/lib/live";
import { json, fail, guard, readJson, actorOf, withBody, notOneOf, notText } from "@/lib/api";

type Ctx = { params: Promise<{ id: string }> };

/**
 * The project's git state AS REPORTED BY ITS DEVICES. `?app=` picks one app of a Frappe bench.
 *
 * Returns `{ repo, devices: [{ deviceId, deviceName, at, repo }] }` — one entry per machine that
 * has this project checked out, newest first. Nothing here is live: `at` says how old each is.
 * `needsApp`: the computers reported a bench, and nobody has chosen its project app.
 *
 * >>> WHY there is no fetch / pull / push / checkout / commit here any more: those run `git` in a
 * working tree, and the working tree is on the user's machine — this server has none. They were
 * also remote command execution on whatever host ran the app. Claude does them in the terminal it
 * already has; the device then pushes a fresh snapshot (`phd git`, and the Stop hook does it for
 * you), so the dashboard catches up within seconds.
 */
export async function GET(req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  const app = new URL(req.url).searchParams.get("app");
  const p = await (await getStore()).getProjectInfo(id);
  if (!p) return fail("project not found", 404);
  const snaps = await listGitSnapshots(id);
  const devices = snaps.map((s) => ({ deviceId: s.deviceId, deviceName: s.deviceName, at: s.at, repo: repoIn(s, app, p.frappeApp) })).filter((d) => d.repo);
  const { saved } = await repoOf(p, app, snaps);
  const declared = normalizeRepoUrl(saved);
  const choose = needsApp(p, app, snaps);
  return json({
    repo: { repoUrl: withoutSecrets(saved), host: declared.host ?? devices[0]?.repo?.host ?? null, webUrl: declared.webUrl ?? devices[0]?.repo?.webUrl ?? null },
    devices,
    needsApp: choose || undefined,
    how: devices.length ? undefined : choose ? "This bench has no project app yet. A person chooses it in the dashboard under Code → Frappe. Until then, name an app with ?app=." : "No device has reported yet. Run `phd link` in the project folder, then `phd git` (the Claude Code hooks keep it current after that).",
  });
}

/**
 * Pull-request actions on the forge (GitHub / GitLab) — the part of git that lives on the network.
 * Body: `{ action: "pr-create", title, base, head?, prBody? }` · `{ action: "pr-merge", number, method? }`.
 * `head` defaults to the branch the most recent device snapshot is on.
 * With the project's assigned credential any write caller may act; with the server's own token
 * (GITHUB_TOKEN / GITLAB_TOKEN) only an admin may (`mayChangePrs`).
 */
export const POST = (req: Request, ctx: Ctx) => withBody(() => act(req, ctx));
async function act(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  const p = await (await getStore()).getProjectInfo(id);
  if (!p) return fail("project not found", 404);
  const body = await readJson<{ action?: string; title?: string; prBody?: string; base?: string; head?: string; number?: unknown; method?: "merge" | "squash" | "rebase"; app?: string }>(req, { action: 1, title: 1, prBody: 1, base: 1, head: 1, number: 1, method: 1, app: 1 });
  const actor = actorOf(req);
  const who = actor === "ai" ? "Claude" : "You";

  const wrong = notText(body, "title", "prBody", "base", "head", "app") ?? notOneOf("method", body.method ?? undefined, ["squash", "merge", "rebase"]); if (wrong) return wrong;
  if (body.action !== "pr-create" && body.action !== "pr-merge") {
    return fail("unknown action — this endpoint opens and merges pull requests. fetch / pull / push / commit / checkout run in your terminal, on the machine that has the code.");
  }
  const app = body.app ?? null;
  // The account and its repository come together, for this app or else for the project (see `forgeRepo`).
  const { repo, branch } = await repoOf(p, app);
  if (repo.refused) return json({ ok: false, error: repo.refused }, 400);
  const info = forgeInfo(repo.host, repo.webUrl);
  if (!info.host || !info.owner || !info.repo) return json({ ok: false, error: "This project isn't linked to a GitHub or GitLab repository — set its repository URL in the project settings." }, 400);
  const admin = !(await guard(req, "admin"));
  const { auth, source, refused, refusedDetail } = await tokenForProject(repo.forgeCredentialId, info.host, repoApiOrigin(info.host, repo.webUrl));
  if (!auth) return json({ ok: false, error: (admin ? refusedDetail : undefined) ?? refused ?? "No account is chosen. Choose one for this project on the Git tab, or add one under Settings → Git credentials." }, 400);
  if (!mayChangePrs(source, admin)) return json({ ok: false, error: ENV_TOKEN_NEEDS_ADMIN, code: "forbidden" }, 403);

  if (body.action === "pr-create") {
    const head = body.head?.trim() || branch || "";
    if (!body.title?.trim() || !body.base?.trim()) return fail("title and base are required");
    if (!head) return fail("head is required — no device has reported which branch this project is on");
    const res = await createPR(info, repo.webUrl, auth, { title: body.title.trim(), body: body.prBody, base: body.base.trim(), head });
    if (res.ok) tell({ by: actor, area: "git", projectId: id, text: `${who} opened a pull request on ${p.name}: ${body.title.trim()}` });
    return json(res, res.ok ? 201 : 400);
  }
  // >>> The number becomes part of the API path: only a plain whole number may get there.
  const number = ["number", "string"].includes(typeof body.number) && /^\d{1,9}$/.test(String(body.number)) ? Number(body.number) : 0;
  if (number < 1) return fail("number is required: the pull request's number, like 12");
  const res = await mergePR(info, repo.webUrl, auth, number, body.method ?? "squash");
  if (res.ok) tell({ by: actor, area: "git", projectId: id, text: `${who} merged pull request #${number} on ${p.name}` });
  return json(res, res.ok ? 200 : 400);
}
