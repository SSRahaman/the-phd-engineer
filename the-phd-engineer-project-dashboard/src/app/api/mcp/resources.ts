import "server-only";
import type { McpResource, McpResources, McpResourceTemplate } from "@/lib/mcp/rpc";
import { BRIEF_URI_TEMPLATE, SKILL_FILE_URI_TEMPLATE, SKILL_URI_TEMPLATE, briefUri, guideUri, parseResourceUri, skillUri } from "@/lib/mcp/uris";
import { GET as guide } from "@/app/api/guide/route";
import { GET as listProjects } from "@/app/api/projects/route";
import { GET as listSkills } from "@/app/api/skills/route";
import type { SkillsList } from "@/lib/skills/contract";
import { briefText, caller, skillFileForModel, skillTextForModel, type Via } from "./tools";

/**
 * What a person can attach to a conversation with Claude: the guide, each project's standing
 * brief, each published skill, and any file of a published skill.
 *
 * >>> WHY resources as well as tools: a tool is the MODEL's to call, when it thinks of it. A
 * resource is the PERSON's: "work with this skill" is said by attaching it, with no hoping the
 * model looks. Both go through the same route handlers (see `tools.ts`), so there is still one
 * implementation, one permission check and one answer.
 *
 * >>> RULE: only what is published. A skill version that waits for the owner's review is never
 * listed and never read here, for any caller: every call asks the route for `published` only.
 *
 * >>> RULE: a read records nothing. A brief is asked for without a session id, so "which
 * feedback has this session been shown" is not touched: a client that previews resources on its
 * own must not use up the feedback a real session start is owed.
 *
 * >>> RESTRICTION: the list is bounded and in a fixed order (the guide, projects by name, skills
 * by name). A client shows it in a menu; a menu that reorders itself between two looks, or that
 * never ends, is no use to anyone.
 */

/** A menu, not an index: past this many of a kind, the rest are reached by typing the address. */
export const RESOURCES_PER_KIND = 200;

const TEMPLATES: McpResourceTemplate[] = [
  { uriTemplate: SKILL_URI_TEMPLATE, name: "skill", title: "A skill from the library", description: "A published skill: what it is for, the list of its files, and its SKILL.md.", mimeType: "text/markdown" },
  { uriTemplate: SKILL_FILE_URI_TEMPLATE, name: "skill-file", title: "A file of a skill", description: "One file of a published skill, by its path inside the skill. A long file comes in parts; a file that is not text is described, not sent.", mimeType: "text/plain" },
  { uriTemplate: BRIEF_URI_TEMPLATE, name: "project-brief", title: "A project's standing brief", description: "The SOP in full, what a person is waiting on, the cards in progress, and where the last session stopped.", mimeType: "text/plain" },
];

const byName = <T extends { name: string }>(a: T, b: T): number => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
const mimeOf = (path: string): string => (/\.(md|markdown)$/i.test(path) ? "text/markdown" : "text/plain");
const oneLine = (s: string, max = 300): string => { const t = s.replace(/\s+/g, " ").trim(); return t.length > max ? `${t.slice(0, max - 1)}…` : t; };

export function buildResources(via: Via): McpResources {
  const call = caller(via);
  return {
    templates: TEMPLATES,

    async list() {
      const out: McpResource[] = [
        { uri: guideUri(), name: "guide", title: "Guide to this dashboard", description: "How work is tracked here, the working loop, and what every tool is for.", mimeType: "text/markdown" },
      ];
      // Each kind on its own: a bucket that cannot be reached must not hide the briefs, and the
      // other way round. What could not be listed is in the server log, not in the menu.
      try {
        const projects = (await call(listProjects, "GET", "/api/projects")) as { id: string; ref: string; name: string; description: string | null }[];
        for (const p of [...projects].sort(byName).slice(0, RESOURCES_PER_KIND)) {
          out.push({ uri: briefUri(p.id), name: `brief-${p.ref}`, title: `Brief: ${p.name}`, description: oneLine(`The standing brief for ${p.name} (#${p.ref}): its SOP, what a person is waiting on, and where the last session stopped.`), mimeType: "text/plain" });
        }
      } catch (e) { console.error("[mcp] resources: projects could not be listed:", e); }
      try {
        const skills = (await call(listSkills, "GET", "/api/skills", { query: { state: "published", published: true } })) as SkillsList;
        for (const sk of [...skills.skills].sort(byName).slice(0, RESOURCES_PER_KIND)) {
          out.push({ uri: skillUri(sk.name), name: `skill-${sk.name}`, title: `Skill: ${sk.title || sk.name}`, description: oneLine(sk.description), mimeType: "text/markdown" });
        }
      } catch (e) { console.error("[mcp] resources: skills could not be listed:", e); }
      return out;
    },

    async read(uri) {
      const ref = parseResourceUri(uri);
      if (!ref) return null;
      switch (ref.kind) {
        case "guide":
          return [{ uri, mimeType: "text/markdown", text: String(await call(guide, "GET", "/api/guide", { query: { format: "md" } })) }];
        case "brief":
          return [{ uri, mimeType: "text/plain", text: await briefText(call, ref.projectId) }];
        case "skill":
          return [{ uri, mimeType: "text/markdown", text: await skillTextForModel(call, ref.name) }];
        case "skillFile":
          // the most one read may bring; the answer ends with the call that reads on
          return [{ uri, mimeType: mimeOf(ref.path), text: await skillFileForModel(call, ref.name, ref.path, { lines: 2000 }) }];
      }
    },
  };
}
