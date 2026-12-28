# Skills: one state here and in the library

Live since 24 December 2026: commit `50f9fe5`, agent 0.3.5. For the steps a person takes, see the user page [Skills](../user%20documentation/04-skills.md).

## The parts

| Part | Code | What it does |
| --- | --- | --- |
| `phd skills sync <name>` | `the-phd-engineer/lib/skillsSync.mjs` | Finds the library version a folder comes from, then downloads, sends or stops |
| `phd_save_skill` | `the-phd-engineer/lib/skillsSave.mjs` | Local MCP tool. Claude writes a skill in `~/.claude/skills/<name>` and sends it |
| The note of a folder | `the-phd-engineer/lib/skillsNote.mjs` | What a folder was sent as, what that version brought in and left out, and which files an answer named |
| Skills a project used | `src/lib/skills/used.ts`, `src/lib/claude/transcript.ts` | Read from the uploaded session and kept in `projectFacets/<projectId>/skillsUsed`. A conversation without a project keeps its names (`skillsWaiting`) and brings them along when its folder is linked (#card1655) |
| The list in the prompt | `src/lib/skills/refs.ts`, `src/lib/promptTemplate.ts` | At most 8 published skills: named in the text, used in the project, fitting the stack |
| **Remove** and **Add back** | `src/components/UsedSkillsPanel.tsx`, `/api/projects/[id]/skills` | A removed name stays removed until a person puts it back |

## Rules

- A version sent by a computer or by Claude waits for the owner. Only the owner publishes, rejects or deletes.
- When both sides changed, nothing is written. The answer names the files of each side.
- **One rule for both directions.** While a version sent from this computer waits for the owner, what it brought in stays in and what it left out stays out: in the next version and on this disk. The rule ends when the owner turns that version down or publishes a newer one. See `stillWaiting`, `standing` and `nextVersion` in `skillsSync.mjs`. An update asks the library what became of that version, and only when a file is missing for that reason (`removalNow` in `skillsLibrary.mjs`).
- **What this folder says itself goes first.** A file that is here as published again takes the waiting change back. The next version is sent without that change and names it. When nothing is left to send, the answer names the version that still waits: the owner may publish it, or press **Reject**.
- **A file the skill does not have is the person's own**, whoever sends. It stays here and is named. This holds while the first version waits, and for a file at the place of one that a small install left in the cloud. It goes with `--add`, or when Claude wrote it. One at such a place would replace the skill's own file: the question and the stop say that before the yes.
- **A folder that was never sent** goes whole when a person runs `phd skills sync <name>`: that is how a skill gets into the library. One whose first version the owner turned down was sent. `phd_save_skill` sends such a folder only when every other file is one it wrote or the library knows. If not, it writes its files, sends nothing and names the others.
- **A file that looks like a key or password never goes under the name of the folder** (#card1580). The names are those of `isNeverRead` in `lib/codemap/engine/secrets.mjs`, the list of files the code map never opens. The first `phd skills sync <name>` stops, names them and waits for `--add` (`agreed` in `skillsSync.mjs`). `phd skills push` does the same for one that is new or changed (`againstPublished`). A wrong guess costs one more run. The upload in the browser does not ask: there the owner sees the flag **secret** when a file's text looks like a key.
- **A yes covers what was shown.** The question in the terminal, `--add` after an answer that named files, and the command an answer advises send the files that were named. A file that came later is named first.
- A library file that is missing here does not leave the skill without a word. `phd skills sync` puts it back and says so. `phd_save_skill` stops and names it. A file that a waiting version leaves out is not missing.
- **Names that differ only in capital letters are one file**, on every computer (`skillPathKey`). An update renames such a file, and never removes one and adds the other (`namesPlan` in `skillsLibrary.mjs`). One call with text that has such a pair, or one path twice, is refused with the path (`putText` in `src/lib/skills/ingest.ts`): the owner would have reviewed a version without one of the two texts.
- **A call that takes a file out can be sent again** (#card1797). The file is gone by then. That is an error only when the newest version is not what the call makes. Otherwise the answer is “unchanged”, as for any call that is sent twice.
- `phd skills push <folder>` sends the folder as it is. A published file that is not in it leaves the skill, and the answer names it. Large files that a small install left in the cloud stay in the skill. If `.phd-skill.json` is gone, phd cannot tell, so the push stops and asks for `--keep` or `--delete`.
- **Sent is what the dashboard confirms.** The answer to the last step must hold the digest of the new version.
- **Each answer says what happened and what to do next.** A refusal carries its way on (`way` in `Refused` and `PushRefused`). `phd_save_skill` also names what it brought to this computer before it stopped.
- A waiting version that was sent from somewhere else is named. One sent from here is named only when nothing is sent and it is not what this folder holds. `state.json` keeps, for each folder, the last version, the ones before it (`earlier`), the files it changed or added (`brought`), the library files it leaves out (`dropped`), the files Claude wrote that were not sent yet (`written`), the person's files that the last answer named (`named`) and a version that was on its way and that nobody confirmed (`tried`). Losing the note costs a question, never a file.
- A version is noted before it is sent. When the answer gets lost and the library lists that version, it counts as sent from here.
- **Nothing behind a link is read**, by a sync, a save, a push or an update. A link in the place of a file of the skill, or of the version that waits, stops the command: it is not a deleted file.
- A subfolder whose last file is removed goes too.
- The tool writes text only. It refuses links, hooks, `allowed-tools`, plug-in files and commands that run when a skill loads, because the text may come from a web page.
- A failure to record a used skill never fails the upload of the session.
- **A skill counts as used when it was loaded** (#card1564). A call that is answered with an error, such as “Unknown skill”, does not count. A session is sent in pieces, so the error can come with a later piece than the call. Then the name does count: to wait for each answer would need a memory of open calls, and such a name does no harm. It is in no library, so no prompt names it, the panel says so, and a person can remove it.
- **The Prompt tab says why a skill of the list is not in the prompt** (`leftOut` in `refs.ts`): the library has no published skill with this name, or the prompt has its 8 already. The panel works this out from the text as it would be copied now. The route answers the same for the list alone, before the text names any.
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

## Mended with agent 0.3.6

| Fault | Cause | Test (`test/skills-save.test.mjs`) |
| --- | --- | --- |
| A third save named the person's own earlier version as "another version" | Only the last version sent from a folder was remembered | "saved three times in a row" |
| The empty subfolder stayed after its last file was removed | Nothing looked at the folder | "the last file of a subfolder is removed" |
| A file the person had deleted came back, or left the skill, when the folder also held an edit and a file of their own | That answer of the sync was not looked at for missing files | "deleted by the person beside an edit and a file of their own" |
| It also came back together with a newer version of the library | The same | "a file the person deleted does not come back with the library's newer version" |
| A removal that waited for the owner was undone by the next save when the folder held a file of the person's own | The whole folder was compared with what was sent | "a removal that waits for the owner stays one beside a file of the person's own" |
| `phd skills push --check` listed `.phd-skill.json` as left out | It is phd's own note about the folder | `test/skills-push.test.mjs` |
| In the first run after a publication, `phd skills sync <name> --add` sent nothing and `--delete` stopped | The run was spent on moving the marker | `test/skills-sync.test.mjs` |
| Claude's second save before a publication left out the first save's new file | A file that waits was taken for the person's own | `test/skills-save.test.mjs`, `test/skills-sync.test.mjs` |

A second reading found more (#card1559, #card1560, #card1561). Most test names carry the number of their card.

| Fault | Cause | Test |
| --- | --- | --- |
| A small install sent the person's file in place of a large one that is in the cloud | Other bytes at a library path counted as an edit | "a small install: a file of the person's", "the library adds a large file" in `skills-sync` |
| Private files went to the library with Claude's save: while the first version waited, and from a folder that was never sent | With nothing published, the whole folder was sent | "the first version still waits", "a folder of the person's own that was never sent" in `skills-save` |
| `--add`, the question and the advised command sent files that nobody had named | A yes was a switch, not a list | "--add covers", "a yes to the question" in `skills-sync`; "not signed in" in `skills-save` |
| phd's own half-written file of a killed save was sent, and stayed on the disk | It looked like any other file | "half-written file" in both |
| A file renamed in capital letters disappeared from the Mac, and then from the skill | An update read it as one file dropped and one added | "capital letters" in `skills-library`, `skills-sync`, `skills-save` |
| "Keep yours" from a small install took every large file out of the skill | A push sent only what lies in the folder | "the folder of a small install", "the install note is gone" in `skills-push` |
| A plain sync undid a removal that waits, and an update put the file back | Only one direction knew of the waiting version | "a removal that waits" in `skills-sync` and `skills-save`, "leaves out" in `skills-library` |
| After the owner went back to an older version, the withdrawn text was sent again | The folder was taken for that older version | "the owner went back" in `skills-sync` |
| A file written by hand during a download was replaced | The place was looked at only before the download | "written by hand while its download runs" in `skills-fetch` |
| An empty answer to the last step was called "Sent" | Nobody looked at the answer | "sent is what the dashboard confirms" in `skills-push`, `skills-sync` and `skills-save` |
| A version whose answer was lost was called somebody else's by the next save or sync (#card1437) | It was noted only after the answer | "whose answer was lost" in `skills-save`, "the answer got lost" in `skills-sync` |
| "Send it again" for a deleted skill failed for 30 days | The dashboard keeps the name of a deleted skill | "deleted in the library" in `skills-sync` |
| An answer left out what had happened: a refused save that had updated the folder, an update that used up `--add`, what the checks found | Each answer was written for its own case | "a refused save says" in `skills-save`; "a run that brought", "used it up", "will point out" in `skills-sync` |
| A stop named no next step, and a run with `--force` that met a link advised `--force` | Only the reason was written down | "folders phd must not touch", "in the way of an update" in `skills-sync`; "symbolic links" in `skills-library` |

A second person then read that work and found these (27 December 2026).

| Fault | Cause | Test |
| --- | --- | --- |
| An update read the files behind a link in the folder | The names on the disk were listed with a call that follows links | "behind a link" in `skills-library` |
| An edit that went back to an earlier text of one's own was "sent already", and the owner published the other text | An older version that still waits counted as the same thing | "goes back to an earlier text" in `skills-sync` |
| The first upload of a folder sent `id_rsa` and `credentials.json` under "6 files" (#card1580) | The folder goes whole when a person names the skill | "looks like a key" in `skills-sync` and `skills-push` |
| After the owner turned a removal down, `phd skills update` said "up to date" and status "not decided yet", for ever | Only the note was asked, and it does not learn what the owner decided | "until the owner has decided" in `skills-library` |
| A change was taken back here, the answer was "the same here and in the library", and the owner's click brought it back | Nothing named the version that went on waiting | "is named, and so is that version" in `skills-sync`, "written back to what is published" in `skills-save` |
| An update put the published text in the place of a missing file whose change waits, and the next version undid that change | The update knew only what the waiting version leaves out | "is missing here when somebody else's version comes", "theirs does not take its place" in `skills-sync` |
| "Keep yours" from a small install was followed by the same conflict and the same advice | The sync compared that version with the files on the disk alone | "the folder of a small install" in `skills-push`, "put back by hand to an older version" in `skills-sync` |
| "This folder was never sent" after the owner turned the first version down, and the advised command stopped | Only a version that waits counted as sent | "the first version was turned down" in `skills-save` |
| Signed out, Claude's second answer named a command that stopped, or that undid what the first call removed | The command was made for the files of one call | "two saves without a connection" in `skills-save` |
| The question before `--add` did not say that a yes replaces a large file of the skill. Claude's answer said the skill has no such file | One wording for two cases | "a small install" in `skills-sync` and `skills-save` |
| "In place of the skill's own file, which was in the cloud" on a full install, and a changed file counted as "added" | The same words for every file that is not an edit of this folder | "carries the change along" in `skills-save` |
| An update put a deleted file back without naming it, and `--delete` took a file out of the skill when a link lay in its place | The files that come back were counted, not named. Only the published files were looked for behind a link | "puts a deleted file back names it", "only the waiting version has" in `skills-sync` |
| `phd skills update NAME --force` did not bring back a file whose removal waits | The rule that keeps such a file away did not know `--force` | "until the owner has decided" in `skills-library` |
| "Put back, missing here" of a file that stayed in the cloud, and a check that named an update and a removal the real run did not do | A missing file had become a large one, and nobody asked the update what it wrote | "has become a large one" in `skills-sync` |
| On Linux a file renamed by hand from `guide.md` to `Guide.md` got a second one beside it, and every later sync stopped | The update looked for a file only under the name it had written | "changed by hand" in `skills-library` |
| On Linux `phd skills update NAME --force` removed and renamed files, and then stopped at a link | Before it moves anything, an update looks at every target. It looked under the new name only | "stops even --force" in `skills-library` |
| On a small install `--add` was answered with "the same here and in the library" and the advice to use `--add` | A file that had become a large one counted as something to bring, and nothing came | "a small install and --add" in `skills-sync` |
| With the new agent, `phd skills update` put back a file whose removal agent 0.3.5 had sent | The older note does not say what a version leaves out | "a removal that agent 0.3.5 sent" in `skills-sync` |

**How it was checked:** 1,900 random walks of 14 steps each, with a person, Claude, a colleague and an owner who publishes, turns down and goes back. Full and small installs, files renamed in capital letters, on a disk that ignores capital letters and on one that knows them. In some of them the dashboard's answer got lost now and then. After each step: nothing the person wrote is lost, nothing private is sent, no file leaves or comes back unnamed, and a check names what the run then does. The walks are not in the repository.

Linux knows capital letters in names, and a Mac does not. To run the tests on a Mac as on Linux, make a disk image:

```sh
hdiutil create -size 400m -fs "Case-sensitive APFS" -volname case /tmp/case.dmg
mkdir -p /tmp/case && hdiutil attach -nobrowse -mountpoint /tmp/case /tmp/case.dmg
cd the-phd-engineer && TMPDIR=/tmp/case/ node --test test/skills-*.test.mjs
hdiutil detach /tmp/case
```
