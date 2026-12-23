# Skills: one state here and in the library

Live since 24 December 2026: commit `50f9fe5`, agent 0.3.5. For the steps a person takes, see the user page [Skills](../user%20documentation/04-skills.md).

## The parts

| Part | Code | What it does |
| --- | --- | --- |
| `phd skills sync <name>` | `the-phd-engineer/lib/skillsSync.mjs` | Finds the library version a folder comes from, then downloads, sends or stops |
| `phd_save_skill` | `the-phd-engineer/lib/skillsSave.mjs` | Local MCP tool. Claude writes a skill in `~/.claude/skills/<name>` and sends it |
| Skills a project used | `src/lib/skills/used.ts`, `src/lib/claude/transcript.ts` | Read from the uploaded session and kept in `projectFacets/<projectId>/skillsUsed` |
| The list in the prompt | `src/lib/skills/refs.ts`, `src/lib/promptTemplate.ts` | At most 8 published skills: named in the text, used in the project, fitting the stack |
| **Remove** and **Add back** | `src/components/UsedSkillsPanel.tsx`, `/api/projects/[id]/skills` | A removed name stays removed until a person puts it back |

## Rules

- A version sent by a computer or by Claude waits for the owner. Only the owner publishes, rejects or deletes.
- When both sides changed, nothing is written. The answer names the files of each side.
- A file a person put into an installed skill is theirs. It is sent only with `--add`, or when Claude wrote it in that call.
- The tool writes text only. It refuses links, hooks, `allowed-tools`, plug-in files and commands that run when a skill loads, because the text may come from a web page.
- A failure to record a used skill never fails the upload of the session.

## Real test on 24 December 2026

Run with the package that **Connect** serves, against the live library, in a separate skills folder.

| Checked | Result |
| --- | --- |
| Connect's update command on a copy of a computer with `phd` 0.3.2 | Command and skill are 0.3.5, the hooks point to the new copy |
| Connect's command on a computer without `phd` | Installs 0.3.5 and names the next step |
| Sync: only in the library, unchanged, a deleted file, a file of one's own, edited, changed on both sides, no network | As described above |
| Sync: a new skill, sent again, edited while it waits | v1, "sent already", v2 |
| `phd_save_skill` through a real `phd mcp` process | Change, repeat, add and remove work. A hook, a path out of the folder and a misspelled argument are refused |

**Not finished:** a real Claude Code session saving a skill (it connected, and the time limit ended it before it called the tool), a used skill appearing in a project's list, the live pages in a browser, and the update of an outdated skill with 3,293 files (stopped after about two minutes).

## Known faults

- After a third save the answer says "Another version waits there too" about the person's own earlier versions. Only the last one sent is remembered (`skillsSent` in `state.json`).
- When the last file of a subfolder is removed, the empty subfolder stays.
