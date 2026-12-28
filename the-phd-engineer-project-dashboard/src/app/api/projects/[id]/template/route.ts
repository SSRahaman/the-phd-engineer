import { requestPart } from "@/lib/asked";
import { getTemplate, saveTemplate, resetTemplate, composePrompt } from "@/lib/promptTemplate";
import { wrongApp } from "@/lib/appScope";
import { getStore } from "@/lib/store";
import { isStaleDoc } from "@/lib/store/rows";
import { textWords } from "@/lib/sanitize";
import { json, fail, guard, notText, readJson, actorOf, withBody, tooLong, wrongQuery } from "@/lib/api";
import { tell } from "@/lib/live";
import { withStandingRules } from "@/lib/standingRules";
import { skillsToLoad, withSkillUpdate } from "@/lib/skills/refs";

type Ctx = { params: Promise<{ id: string }> };

/** The answer when there is no such project. Any other error is a fault of ours: its message is for the log and not for the caller (#card1567). */
function noProject(e: unknown): Response {
  if (e instanceof Error && e.message === "project not found") return fail(e.message, 404);
  throw e;
}

/**
 * The project's standing prompt template — §1 before work, §3 when work is done.
 *
 * `?requirement=…` (or `?card=#card12`) returns the COMPOSED three-part prompt with §2
 * filled in — that's what Claude should pull when it picks up a card (a task, a bug or a
 * rework request), so a terse ticket still carries the project's full standard.
 * `?format=md` returns it as plain markdown, ready to paste. Without it, the two parts come beside the prompt,
 * with what is saved of them, because an edit names the text it began from.
 */
export async function GET(req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  const url = new URL(req.url);
  const item = url.searchParams.get("card") ?? url.searchParams.get("item");   // `item` is the older name
  let requirement = url.searchParams.get("requirement") ?? "";

  try {
    // a card ref (#card12 / #task34 / #bug7) becomes §2 — what it is, its title and its description
    if (item && !requirement) {
      const store = await getStore();
      const hit = await store.resolveRef(item.replace(/^#/, ""));
      if (hit?.type === "card") {
        const c = hit.entity;
        requirement = [
          `**${c.kind === "bug" ? "Bug" : c.kind === "task" ? "Task" : "Card"} #${c.ref} — ${c.title}**`,
          c.appRef ? `\nApp: \`${c.appRef}\`` : "",
          c.tags.length ? `\nTags: ${c.tags.join(", ")}` : "",
          c.body ? `\n\n${textWords(c.body).replace(/\s+/g, " ").trim()}` : "",
        ].join("");
      }
    }

    if (requirement || url.searchParams.get("compose") === "1") {
      const t = await getTemplate(id, url.searchParams.get("app")), md = await composePrompt(id, requirement, t.app, t);
      if (url.searchParams.get("format") === "md") return new Response(md, { headers: { "content-type": "text/markdown; charset=utf-8" } });
      return json({ prompt: md, before: t.before, after: t.after, beforeSaved: t.beforeSaved, afterSaved: t.afterSaved });
    }

    const t = await getTemplate(id, url.searchParams.get("app"));
    if (url.searchParams.get("format") === "md") {
      const load = skillsToLoad(`${t.before}\n${t.after}`, t.skills);
      return new Response(`${t.before}\n${load ? `\n${load}\n` : ""}\n${requestPart("")}\n${withSkillUpdate(withStandingRules(t.after, t.project, t.app), load)}\n${t.connected}\n`, { headers: { "content-type": "text/markdown; charset=utf-8" } });
    }
    return json({ before: t.before, after: t.after, connected: t.connected, skills: t.skills, beforeGenerated: t.beforeGenerated, afterGenerated: t.afterGenerated, beforeSaved: t.beforeSaved, afterSaved: t.afterSaved, generated: t.generated, updatedAt: t.updatedAt, app: t.app, path: t.path, project: { id: t.project.id, ref: t.project.ref, name: t.project.name, rootPath: t.project.rootPath, framework: t.project.framework, frappeApp: t.project.frappeApp } });
  } catch (e) { return noProject(e); }
}

/**
 * Save the full text of §1 and/or §3. Body: { before?, after?, beforeWas?, afterWas? }. An empty section clears
 * its override and returns to the generated standard; an untouched section keeps tracking
 * the latest standard. `beforeWas` is the `beforeSaved` the edit began from: 409, and nothing saved, when
 * somebody saved another text since.
 */
export const PUT = (req: Request, ctx: Ctx) => withBody(() => save(req, ctx));
async function save(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params;
  const b = await readJson<{ before?: string; after?: string; beforeWas?: string; afterWas?: string; app?: string }>(req, { before: 1, after: 1, beforeWas: 1, afterWas: 1, app: 1 });
  const wrong = notText(b, "before", "after", "beforeWas", "afterWas", "app"); if (wrong) return wrong;
  if (b.before === undefined && b.after === undefined) return fail("nothing to save — send `before` and/or `after`");
  const long = tooLong("The part before the request", b.before, 100_000) ?? tooLong("The part after the request", b.after, 100_000) ?? await wrongApp(id, b.app); if (long) return long;
  try {
    // `app` scopes the save to ONE app in a Frappe bench; omitted, it is the project's own template.
    const t = await saveTemplate(id, { before: b.before, after: b.after }, b.app, { before: b.beforeWas, after: b.afterWas });
    tell({ by: actorOf(req), text: b.app ? `updated the standing prompt for the ${b.app} app` : "updated the project's standing prompt template", area: "projects", projectId: id });
    return json(t);
  } catch (e) {
    if (isStaleDoc(e)) return fail("This part of the prompt has changed. Keep your text and open the latest version.", 409);
    return noProject(e);
  }
}

/** Discard edits and go back to the generated draft. */
export async function DELETE(req: Request, ctx: Ctx) {
  const denied = await guard(req); if (denied) return denied;
  const { id } = await ctx.params, app = new URL(req.url).searchParams.get("app");
  // No `wrongApp` here: the words for an app that the bench has lost can go too.
  const strange = wrongQuery(req, "app"); if (strange) return strange;
  try { return json(await resetTemplate(id, app)); }
  catch (e) { return noProject(e); }
}
