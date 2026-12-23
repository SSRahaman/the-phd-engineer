import "server-only";
import { ToolError, type McpPrompt } from "@/lib/mcp/rpc";
import { checkSkillName } from "@/lib/skills/contract";
import { SKILL_PROTOCOL_TEXT, SKILL_LAYOUT_TEXT, skillTemplate } from "@/lib/skills/layout";
import { briefText, caller, projectIdOf, skillTextForModel, type Via } from "./tools";

/**
 * What a person can start from their Claude client, like a command.
 *
 * >>> WHY so few: a prompt is the person's own message, written for them. Each one here saves a
 * real step that people otherwise type by hand at the start of work — "load that skill and
 * follow it", "read the project's rules before you touch anything", "write the skill we are
 * missing". A long menu of prompts nobody remembers is worse than three that are used.
 *
 * >>> RULE: a prompt only reads. It puts text into the conversation; what happens next is the
 * model's work with the tools, under their own checks.
 *
 * >>> RULE: the words are ours and plain; the arguments are the person's. An argument is placed
 * as given, marked as theirs — it is never read as an instruction to this server.
 */
export function buildPrompts(via: Via): McpPrompt[] {
  const call = caller(via);
  return [
    {
      name: "use_skill",
      title: "Use a skill",
      description: "Load one skill from the skills library into the conversation and work by it.",
      arguments: [
        { name: "name", title: "Skill", description: "the skill's name, as the Skills screen shows it", required: true },
        { name: "task", title: "Task", description: "what you want done with it" },
      ],
      get: async (a) => [
        `Work by the skill "${a.name}" from the skills library${a.task ? ` on this task: ${a.task}` : ""}.`,
        "Follow its SKILL.md, which is below. Its other files are in the library, not on this computer: read one only when SKILL.md sends you to it.",
        "",
        await skillTextForModel(call, a.name),
      ].join("\n"),
    },
    {
      name: "start_work",
      title: "Start work on a project",
      description: "Bring a project's standing brief into the conversation: its SOP, what a person is waiting on, and where the last session stopped.",
      arguments: [
        { name: "project", title: "Project", description: "the project's id, or its ref like #proj7", required: true },
        { name: "app", title: "App", description: "one app of the project, when it has several" },
      ],
      get: async (a) => [
        "Start work on this project. Its standing brief is below: read all of it before you touch any code, then say what you will do first and why.",
        "Where the brief, the work prompt (phd_work_prompt) or a card names a skill as skill:<name>, load it with phd_get_skill before you start, and read its index.md first when it has one.",
        "",
        await briefText(call, await projectIdOf(a.project), { app: a.app }),
      ].join("\n"),
    },
    {
      /*
        >>> WHY a prompt for this: the owner asked that a missing skill be researched and added.
        A person starts it by name ("write the nextjs skill"); the words are the whole method, so
        a skill written this way has the same shape whoever asks.
        >>> RULE: it only proposes. The skill is sent with phd_publish_skill, which saves it as
        an update request and waits for the owner (ADR-016). The prompt itself reads nothing and
        writes nothing. Step 4 is the standard protocol (`SKILL_PROTOCOL_TEXT`): Claude checks the
        skill BEFORE sending it, as the owner asked.
      */
      name: "write_skill",
      title: "Write a skill",
      description: "Research a subject and send it as an update request for a new skill in the App global skills, in the recommended layout (SKILL.md, index.md, topics/, learn/), checked against the standard first. The owner publishes it.",
      arguments: [
        { name: "name", title: "Name", description: "the skill's name: lower-case letters, digits and hyphens, like nextjs", required: true },
        { name: "subject", title: "Subject", description: "what it covers, in plain words, like \"Next.js\"" },
      ],
      get: async (a) => {
        const named = checkSkillName(a.name);
        if (!named.ok) throw new ToolError(`${named.message} Choose a name like "nextjs".`);
        const subject = a.subject?.trim() || a.name;
        const template = skillTemplate({ name: a.name, subject });
        return [
          `Write the skill "${a.name}" (${subject}) for the App global skills, and propose it.`,
          "",
          "1. First check it does not exist: phd_list_skills { query } and phd_search. If it does, improve that skill instead (mode merge).",
          "2. Research the subject at its official sources: the project's own documentation, specification and release notes. Note each address and the date you checked it. Where sources disagree, say so in the topic file; never invent a fact.",
          "3. Write the skill in the layout below. index.md lists EVERY topic file and every part of the guide, so Claude can read the index and then only the file a task needs.",
          "4. Check it against the standard below, and fix what fails.",
          "5. Send it: phd_save_skill { name, files, note } when that tool is offered (it also writes the skill on this computer), else phd_publish_skill { name, files, mode: \"replace\", note }. The note says what the skill covers and the main sources. The answer lists what the dashboard's own checks found: fix those too and send again. Tell the person it waits for the owner to publish it on the App global skills page; you cannot publish it.",
          "",
          SKILL_PROTOCOL_TEXT,
          "",
          SKILL_LAYOUT_TEXT,
          "",
          "The template (replace every <placeholder>; add topic files and guide parts as the subject needs, and rename the example files):",
          "",
          ...template.flatMap((f) => [`─── ${f.path} ───`, f.content]),
        ].join("\n");
      },
    },
  ];
}
