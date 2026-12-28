import { frameworkIds } from "./frameworks";
import "server-only";
import { getStore } from "./store";

/*
  The standard SOP every project starts with.

  >>> RULE (user directive): a project must follow the **the-phd-engineer** discipline from the
  moment it exists. A blank SOP means the standard is only applied when someone remembers to
  paste it, which is exactly how it gets skipped. So a new project is seeded with the protocol
  below, each step carrying `skillRef: "the-phd-engineer"` so the full text is one hop away.

  >>> RESTRICTION: seeding NEVER overwrites. It runs only when a project's SOP is completely
  empty, so an SOP the user has written (or edited) is left alone forever after.

  The steps are a faithful, deliberately SHORT rendering of the skill's three phases — they are
  the reminder, not a copy of the skill. The authority stays the skill itself (its path is in
  step 1), so this list cannot drift into a stale second source of truth.
*/

export const PHD_SKILL = "the-phd-engineer";

/*
  >>> The skill is installed on each DEVICE (`phd setup` puts it in `~/.claude/skills/`), never on
  the server — so the step names the skill, not a path. A path would be true on one machine and a
  lie on every other, and the server has no disk of the user's to look at anyway.
*/
/*
  Steps that only apply to one kind of project, slotted in before the closing documentation step.
  >>> Kept SHORT and checkable: each names a command that passes or fails. "Write idiomatic Rust"
  is a wish; "`cargo clippy -- -D warnings` is clean" is a step.
*/
const FRAMEWORK_STEPS: Record<string, string[]> = {
  rust: [
    `**Rust: the toolchain is the first reviewer.** Before a card leaves *Working on it*: \`cargo fmt --all --check\`, \`cargo clippy --workspace --all-targets -- -D warnings\` and \`cargo test --workspace\` all pass — paste what you ran into the card. Fix the lint; never \`#[allow]\` it away without a comment saying why.`,

    `**Rust: errors and \`unsafe\` are part of the design.** Library crates return \`Result\` with a typed error — no \`unwrap()\`/\`expect()\` outside tests, \`main\` and provably infallible cases (say why in the message). Every \`unsafe\` block carries a \`// SAFETY:\` comment stating the invariant it relies on. A new dependency or feature flag is a decision: note it in Memory with the reason.`,
  ],
};

const STEPS = (framework: string | null): string[] => [
  `**Load the \`${PHD_SKILL}\` skill first — it is the standard this project is held to.** Its Working Protocol governs the steps below, and its page-cited books (Clean Code · The Pragmatic Programmer) settle any craft call. Never guess a "best practice" — pull the real page.`,

  `**Read before you touch code.** Follow the \`>>> WHY / RESTRICTION / RULE\` markers in the files you'll edit — they flag load-bearing intent; if a change would violate one, stop and rethink rather than delete it. Read this project's own docs and **every connected component**, not just the file you're editing.`,

  `**Consistency is not negotiable — UI and architecture alike.** Find the precedent and follow it: the house components and design tokens, the existing seams, layering and naming, and the project's own vocabulary. A second way of doing something already solved is worse than the existing way being imperfect. If a pattern is genuinely wrong, say so and propose changing it *everywhere* — never leave both.`,

  `**Put the work on the board first.** One card in *Working on it* at a time, with a real description (what · why · how you'll know it's right) — and, on a Frappe bench, the **app** it belongs to, because one board serves every app. Then → *Testing* with evidence of what you actually ran → *UAT* with a short "how to check this". Never mark it Done yourself — that is the human's call.`,

  `**Log as you go — the request and the work.** Record the user's ask in their own words (\`actor: "you"\`) *before* acting on it, then what you did and why, stamped with your session id. A prompt typed into the CLI never reaches the dashboard, so if you don't record it the log shows work with no reason for it.`,

  `**Keep memory current for the non-derivable.** A constraint, a carve-out, a *why* the code won't reveal goes into the project's Memory immediately — not at the end, because the end may not come. Derivable facts stay in the code.`,

  ...frameworkIds(framework).flatMap(id => Object.hasOwn(FRAMEWORK_STEPS, id) ? FRAMEWORK_STEPS[id] : []),

  `**Documentation is part of the deliverable.** When the work is done: folder/component \`.md\` updated, \`>>> WHY / RESTRICTION / RULE\` comments left where you created load-bearing intent, an ADR for any hard-to-reverse decision, and the project skill/memory updated when a contract changed.`,
];

/** Every step this file can seed, for any framework. Such a step in a project says nothing about what somebody wrote there. */
export const STANDARD_STEPS: ReadonlySet<string> = new Set(Object.keys(FRAMEWORK_STEPS).concat("").flatMap(STEPS));

/**
 * Seed a project's SOP with the standard — ONLY when it has none.
 * Returns how many steps were added (0 means it already had an SOP, and was left untouched).
 */
export async function seedStandardSop(projectId: string): Promise<number> {
  const store = await getStore();
  const existing = await store.listSop(projectId);
  if (existing.length > 0) return 0; // >>> never overwrite what the user already has
  const project = await store.getProjectInfo(projectId);
  let added = 0;
  for (const text of STEPS(project?.framework ?? null)) {
    await store.addSopStep({ projectId, text, skillRef: PHD_SKILL });
    added++;
  }
  return added;
}
