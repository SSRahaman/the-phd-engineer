<!-- Managed by the PhD Engineer dashboard (phd). Edit the SOP there, not here — this file is rewritten. -->
# Standing operating procedure — THE PHD ENGNEER (#proj3)

Follow every step for every change in this project. This is the owner's standing instruction;
it does not need to be repeated in a prompt to apply.

1. **Load the `the-phd-engineer` skill first — it is the standard this project is held to.** Its Working Protocol governs the steps below, and its page-cited books (Clean Code · The Pragmatic Programmer) settle any craft call. Never guess a "best practice" — pull the real page. [skill: the-phd-engineer]
2. **Read before you touch code.** Follow the `>>> WHY / RESTRICTION / RULE` markers in the files you'll edit — they flag load-bearing intent; if a change would violate one, stop and rethink rather than delete it. Read this project's own docs and **every connected component**, not just the file you're editing. [skill: the-phd-engineer]
3. **Consistency is not negotiable — UI and architecture alike.** Find the precedent and follow it: the house components and design tokens, the existing seams, layering and naming, and the project's own vocabulary. A second way of doing something already solved is worse than the existing way being imperfect. If a pattern is genuinely wrong, say so and propose changing it *everywhere* — never leave both. [skill: the-phd-engineer]
4. **Put the work on the board first.** One card in *Working on it* at a time, with a real description (what · why · how you'll know it's right) — and, on a Frappe bench, the **app** it belongs to, because one board serves every app. Then → *Testing* with evidence of what you actually ran → *UAT* with a short "how to check this". Never mark it Done yourself — that is the human's call. [skill: the-phd-engineer]
5. **Log as you go — the request and the work.** Record the user's ask in their own words (`actor: "you"`) *before* acting on it, then what you did and why, stamped with your session id. A prompt typed into the CLI never reaches the dashboard, so if you don't record it the log shows work with no reason for it. [skill: the-phd-engineer]
6. **Keep memory current for the non-derivable.** A constraint, a carve-out, a *why* the code won't reveal goes into the project's Memory immediately — not at the end, because the end may not come. Derivable facts stay in the code. [skill: the-phd-engineer]
7. **Documentation is part of the deliverable.** When the work is done: folder/component `.md` updated, `>>> WHY / RESTRICTION / RULE` comments left where you created load-bearing intent, an ADR for any hard-to-reverse decision, and the project skill/memory updated when a contract changed. [skill: the-phd-engineer]
8. **Finish every PhD Engineer update with a verified Git commit.** Check that open dashboards detect a new release on reconnect and protect unsaved work. When the agent changes, bump its version, package it with the dashboard and verify that Devices offers older installations a manual update through Connect. Never install updates remotely or turn on background sync as part of a release. For an authorized deployment, test the candidate before moving traffic and verify the live release afterward. Commit only the reviewed changes and record the commit ID, test results and deployed revision in the project log.
9. **Every guide has screenshots, and every feature change updates them.** Each section of the built-in **Guide** (`src/lib/guide.ts`) and each page of `phd documentation/user documentation` shows the screens it speaks of. When a feature is added, changed, replaced or removed, the same commit updates the text and takes the pictures again, or removes them. Write for somebody who is no developer: say where to click, one action for each step, with the exact words on the button, and what they see afterwards. Take the pictures with made-up names only, never with real projects, people or addresses. Before the release, follow the steps yourself on the finished page. (in the-phd-engineer-project-dashboard/src/lib/guide.ts)

For every feature change, create, update or remove the relevant Markdown in `phd documentation/dev documentation` and `phd documentation/user documentation`. Refresh UI images in `user documentation/screen shots`. Run `phd docs sync` in Git and verify both copies. Review removals before using `phd docs sync --delete`. Preserve newer cloud versions.

If Claude Code on this computer does not have the `the-phd-engineer` skill, follow this SOP as written and tell the person once how to add it. They open **Connect** in the dashboard named in `.phd.json`, run the download command, then `phd login` and `phd setup`. Connect also offers the skill alone. Do not install it yourself.

## How work is tracked

- Every piece of work is a card on the project's board, tagged **task** or **bug**. Before
  starting, find the card (`phd_get_board`) or create it (`phd_add_card`).
- Move the card as you go (`phd_move_card`): Working on it → Testing → UAT. Never move a card
  to Done yourself — the person does that after checking.
- Log what you did and why (`phd_log`), and record anything a future session must know
  (`phd_add_memory`).
