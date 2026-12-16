import "server-only";
import type { McpPrompt } from "@/lib/mcp/rpc";
import { briefText, caller, projectIdOf, skillTextForModel, type Via } from "./tools";

/**
 * What a person can start from their Claude client, like a command.
 *
 * >>> WHY so few: a prompt is the person's own message, written for them. Each one here saves a
 * real step that people otherwise type by hand at the start of work — "load that skill and
 * follow it", "read the project's rules before you touch anything". A long menu of prompts
 * nobody remembers is worse than two that are used.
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
        "",
        await briefText(call, await projectIdOf(a.project), { app: a.app }),
      ].join("\n"),
    },
  ];
}
