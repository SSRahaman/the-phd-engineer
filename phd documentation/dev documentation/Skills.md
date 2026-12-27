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
- A file a person put into an installed skill is theirs. It is sent only with `--add`, or when Claude wrote it in that call. Said once is enough: while that version waits for the owner, the next one keeps the file (`stillWaiting` in `skillsSync.mjs`, from `phd` 0.3.6).
- The tool writes text only. It refuses links, hooks, `allowed-tools`, plug-in files and commands that run when a skill loads, because the text may come from a web page.
- A failure to record a used skill never fails the upload of the session.
- **A skill counts as used when it was loaded** (#card1564). A call that is answered with an error, such as “Unknown skill”, does not count. A session is sent in pieces, so the error can come with a later piece than the call. Then the name does count: to wait for each answer would need a memory of open calls, and such a name does no harm. It is in no library, so no prompt names it, the panel says so, and a person can remove it.
- **The Prompt tab says why a skill of the list is not in the prompt** (`leftOut` in `refs.ts`): the library has no published skill with this name, the prompt has its 8 already, or it is the working method, which every prompt asks for in its first part. The panel works this out from the text as it would be copied now. The route answers the same for the list alone, before the text names any.
- **A check of a file takes time with the length of the file, and not with its square** (`content.ts`, `read.ts`). One line of 40 KB of letters took 2.6 seconds, one of 2 MB would have taken two hours, and the server answers nobody meanwhile. A line of 2 MB now takes about 10 milliseconds. `test/longText.test.ts` holds this in processor time, for every other text the dashboard reads as well: pages, notes, prompts, folders. A new pattern over such a text gets a line there.
- The file pattern of a search (`glob`) knows `*`, `**` and `?`. It is no regular expression: five stars could stop the server.

## Real test on 24 December 2026

Run with the package that **Connect** serves, against the live library, in a separate skills folder.

| Checked | Result |
| --- | --- |
| Connect's update command on a copy of a computer with `phd` 0.3.2 | Command and skill are 0.3.5, the hooks point to the new copy |
| Connect's command on a computer without `phd` | Installs 0.3.5 and names the next step |
| Sync: only in the library, unchanged, a deleted file, a file of one's own, edited, changed on both sides, no network | As described above |
| Sync: a new skill, sent again, edited while it waits | v1, "sent already", v2 |
| `phd_save_skill` through a real `phd mcp` process | Change, repeat, add and remove work. A hook, a path out of the folder and a misspelled argument are refused |

**Finished on 27 December 2026:**

| Checked | Result |
| --- | --- |
| A real Claude Code session, told in plain words to add a file to a skill | It called `phd_save_skill`. The file was written and a new version waits on the Skills page. 14 seconds |
| A skill used in a session | It appears in the project's list at the second it was loaded |
| Two computers and an owner who publishes, on a local production server | New skill, change on the other computer, a conflict that stops, a version turned down: as described above |
| An outdated skill with 3,293 files | First install 10.8 s, update of three changed files 0.5 s |

The run with two computers found a fault: in the first run after a publication, `phd skills sync <name> --add` sent nothing and `--delete` stopped. It is fixed in `phd` 0.3.6.
