import { getTemplate, saveTemplate, resetTemplate, composePrompt } from "@/lib/promptTemplate";
import { getStore } from "@/lib/store";
import { json, fail, guard, readJson } from "@/lib/api";
import { recordActivity } from "@/lib/activity";

type Ctx = { params: Promise<{ id: string }> };

/**
 * The project's standing prompt template — §1 before work, §3 when work is done.
 *
 * `?requirement=…` (or `?item=#task34`) returns the COMPOSED three-part prompt with §2
 * filled in — that's what Claude should pull when it picks up a pending task, bug or
 * rework request, so a terse ticket still carries the project's full standard.
 * `?format=md` returns it as plain markdown, ready to paste.
 */
export async function GET(req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  const url = new URL(req.url);
  const item = url.searchParams.get("item");
  let requirement = url.searchParams.get("requirement") ?? "";

  try {
    // an item ref (#task34 / #bug7) becomes §2 — title, body and where it lives
    if (item && !requirement) {
      const store = await getStore();
      const hit = await store.resolveRef(item.replace(/^#/, ""));
      if (hit && hit.type !== "project") {
        const it = hit.entity as { ref: string; kind: string; title: string; body: string | null; dirRef: string | null };
        requirement = [
          `**${it.kind === "issue" ? "Bug" : "Task"} #${it.ref} — ${it.title}**`,
          it.dirRef ? `\nModule: \`${it.dirRef}\`` : "",
          it.body ? `\n\n${it.body.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim()}` : "",
        ].join("");
      }
    }

    if (requirement || url.searchParams.get("compose") === "1") {
      const md = await composePrompt(id, requirement, url.searchParams.get("app"));
      if (url.searchParams.get("format") === "md") return new Response(md, { headers: { "content-type": "text/markdown; charset=utf-8" } });
      return json({ prompt: md });
    }

    const t = await getTemplate(id, url.searchParams.get("app"));
    if (url.searchParams.get("format") === "md") {
      return new Response(`${t.before}\n\n_____\n## 2 — Requirements / Query / Fix\n\n\n_____\n${t.after}\n${t.connected}\n`, { headers: { "content-type": "text/markdown; charset=utf-8" } });
    }
    return json({ before: t.before, after: t.after, connected: t.connected, beforeGenerated: t.beforeGenerated, afterGenerated: t.afterGenerated, generated: t.generated, updatedAt: t.updatedAt, app: t.app, path: t.path, project: { id: t.project.id, ref: t.project.ref, name: t.project.name, rootPath: t.project.rootPath } });
  } catch (e) { return fail((e as Error).message, 404); }
}

/**
 * Save the full text of §1 and/or §3. Body: { before?, after? }. An empty section clears
 * its override and returns to the generated standard; an untouched section keeps tracking
 * the latest standard.
 */
export async function PUT(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  const b = await readJson<{ before?: string; after?: string; app?: string }>(req);
  if (b.before === undefined && b.after === undefined) return fail("nothing to save — send `before` and/or `after`");
  try {
    // `app` scopes the save to ONE app in a Frappe bench; omitted, it is the project's own template.
    const t = await saveTemplate(id, {
      before: b.before?.slice(0, 100_000),
      after: b.after?.slice(0, 100_000),
    }, b.app);
    recordActivity({ actor: req.headers.get("authorization") ? "ai" : "you", action: b.app ? `updated the standing prompt for the ${b.app} app` : "updated the project's standing prompt template", kind: "project", projectId: id });
    return json(t);
  } catch (e) { return fail((e as Error).message, 404); }
}

/** Discard edits and go back to the generated draft. */
export async function DELETE(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  try { return json(await resetTemplate(id, new URL(req.url).searchParams.get("app"))); }
  catch (e) { return fail((e as Error).message, 404); }
}
