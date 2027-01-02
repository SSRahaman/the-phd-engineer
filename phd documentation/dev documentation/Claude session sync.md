# Claude Code session sync

**Check the project, the device and the transcript independently.** An installed hook is evidence of configuration. It cannot replay a session that ended before the folder was linked.

| Part | File, in `the-phd-engineer` |
| --- | --- |
| What each hook does, and its worker | `lib/hooks.mjs` |
| Upload of a transcript, and what still waits | `lib/sessions.mjs` |
| The start without the dashboard | `lib/offlineBrief.mjs` |

## A session that ended without a connection

It is sent when the next one starts (#card1410, agent 0.3.6). Before, only `phd sync` in the same folder sent it, and Claude Code deletes its file after 30 days.

- **The note comes first.** A hook writes down that a session has something to send before its first request (`expectUpload`, `waits` in `state.json`). So nothing is lost when the worker is killed. A finished upload removes the note.
- **When:** at the next start of a session in any linked folder, in the background. The newest sessions go first, 20 at a time. `phd sync` sends them at once, from any folder, after what belongs to that folder.
- **One that does not get through** (a large one on a bad line) holds up neither the older ones nor the update of the skills. After three in a row without an answer it is the line (`LOST_AFTER`), and the rest goes with the next start.
- **Never twice.** The dashboard keeps how many bytes it has, and a hook asks nothing for a session that is complete.
- **Not for somebody else.** A session waits for the sign-in and the folder it belongs to. It stays while another person is signed in, and while its folder is not linked.
- **A computer that is marked offline** in Devices keeps its sessions until it is resumed. The first refusal ends the run (`isPaused`).

`phd status` says how many wait.

## Whose sessions a folder sends

The nearest `.phd.json` above the folder in which a session ran names its project. The hooks choose by it, and `phd sync`, `phd status` and the local tool `phd_sync_session` too (`transcriptsForRoot`, #card1610).

- **That is the folder in which Claude was started**, wherever the shell stands later (#card1797). Started in a folder that is not linked, or is linked to another dashboard, the conversation stays on this computer. Before, a hook took the folder of the shell then: a person who began in a private folder and went on in a linked one had the whole conversation in that project, with all that was said before. The rules of the linked folder still reach Claude, and what a person types there goes into its **Activity**. The person reads why the conversation is missing: one line under a question in that linked folder, once a day for each project, with the command that gives the other folder a project (`notSaved` in `lib/hooks.mjs`). When the command has run, the next question sends the whole conversation to the new project.
- **A master folder sends only its own.** Its services keep theirs, and so does an app with a project of its own. Before, these three took every session below the folder, so `phd sync` in the master folder moved the sessions of its services into the project of the master folder.
- **Nothing goes to the wrong dashboard.** A service inside that is linked to another dashboard is left alone.
- **A branch from before the link changes nothing** (#card1798). The file `.phd.json` is not there, and the one on another branch counts ([Linking a folder](Linking%20a%20folder.md#a-branch-from-before-the-link)). Before, the next message there moved the whole conversation of a service into the project of the product around it, and that of a client's folder went to the wrong dashboard.
- **Another copy of the same project counts as the project**, such as a worktree inside the folder. A folder that is gone counts for the one around it, as that worktree does after the merge.
- **A service that was renamed or moved away is not one of those** (`hadOwnProject`, #card1797). What this computer remembers says that it had a project of its own: where a session went before, the link of the folder, and what the code index of the folder around it left out. Its sessions are not sent from there, and one that was sent before goes on to its own project by its id. Before, `phd sync` took all of them for the product, also those of a client's folder that was linked to another dashboard, and so did each hook of a session that still ran. A worktree in `.claude/worktrees` of the folder itself is not looked up there: it is a copy of that folder, also when the folder is linked to another project by now.
- **`phd pull <id>` brings only a session of this folder's project** (#card1797). It names the right project and writes nothing otherwise. What is said after a pull is sent for the folder of the pull, and `applySync` moves the whole conversation to the project that a piece names.
- **A folder with an accent in its name.** The Finder of a Mac stores the é of Café as two signs, and Claude Code uses one, in the name of its own folder and in the transcript. So `phd` takes one for that folder too (`encodeCwd`), and compares two paths in one spelling. Before #card1717 `phd sync` and `phd status` found nothing there, and `phd pull` put a session where `claude --resume` does not look. What it put there is still found, but not a copy of a session that also lies where Claude Code looks. That one stays behind, and counted as diverged.
- **From a worktree only the conversation is sent**, and nothing of its files before the merge ([Documentation sync](Documentation%20sync.md#work-in-a-worktree-reaches-the-dashboard-after-the-merge)).
- **One by its id** goes to the project of the folder it ran in too, wherever somebody asks (`sessionById`, #card1797): `phd sync --session` and `phd_sync_session`. A folder that is not linked, or is linked to another dashboard, is refused, and the answer says why and what to do. Before, the tool stored the session under the project that was open just then, and the command sent it without a project. So a private conversation could reach the dashboard. A session that a hook noted goes where `phd sync` sends it, because its worktree can be gone since. One that was sent before goes on to the same project when its folder is gone, if that project is still linked on this computer: the way out for a diverged one is to delete it on its page and to send it again, and a refusal would come after the deletion.
- **All at once:** `phd sync --all`.

## A session that went on at two computers

- **Behind.** The dashboard has every line of this file and more. Nothing is missing here, so `phd` says so and marks nothing. Its end is not this computer’s to say. Before 0.3.6 closing such a window marked the session as diverged.
- **Diverged.** Each side has lines the other lacks. The upload stops and nothing changes. `phd sync --session` with its number prints both ways out (#card1575), first the one that keeps the longer copy (#card1717):
  - Keep this computer’s file: a person deletes the session on its page in the dashboard and runs the command again. `phd` cannot delete it. A computer’s sign-in and an access key may not, so that what Claude did stays on record until a person removes it.
  - Keep the dashboard’s: `phd pull` with `--force`. The local file stays beside it.
- **By hand, `phd` asks.** A hook with nothing new makes no request. `phd sync --session` asks the dashboard where its copy ends. So it notices that a person deleted the copy, and sends the file again.

## A session that starts without the dashboard

Claude begins with the copy on this computer (in a second working copy, `git worktree`, that of the repository's own folder): the open cards, those in progress first, what people wrote with the name of each, the memory and the last log entries (`offlineBrief`). Inside an app of a bench it gets that app's cards and the app's own rules, because `.phd/SOP.md` holds only what all apps share. Its first line is the age of the copy. Then it says that nothing is recorded there now, and to call `phd_briefing` once before starting, because the dashboard may only have been asleep. The person sees one line.

- **It costs no time.** The request for the brief has the same limit as before, about 3.6 seconds, and the copy is read in 5 milliseconds (measured with 3.5 MB).
- **Without a connection there are no tools of the dashboard either.** A session that begins like that has the four local ones with `phd mcp`, and none with a direct connection. That stays so when the line is back, because Claude Code asks for the list once. The copy tells Claude to have the person type `/mcp` and reconnect `phd`.
- **No copy, no words.** Without one, or after a refused sign-in, the start says nothing, as before.

## An answer that breaks off

It counts as a failed request, never as an empty answer (`lib/api.mjs`). The same holds for a refusal whose words were cut, because only the words say what comes next: from where to go on with a session, that nobody has approved a sign-in yet, that a computer is merely paused. By itself `phd` repeats only what is safe to repeat: reads, and what the dashboard compares with what it has (`repeat`). When the answer to a tool call is lost, `lib/mcp.mjs` tells Claude which of the three it is:

| The call | What Claude reads |
| --- | --- |
| Adds something | The dashboard may have carried this out. Send the same call again within 10 minutes: it counts once |
| Moves or edits | First read the card. Send it again only if the change is not there |
| Never left the computer | Nothing was changed |

A refusal that does not name the call (it was too large for the dashboard) reaches Claude under the id of the call. Without the id Claude would wait for ever.

`phd setup` connects Claude to the dashboard directly, without this proxy. There the same rule comes from the dashboard's own instructions and from `SKILL.md`.

## What the log gets from a prompt

The prompt hook sends what the person asked (`question` in `lib/hooks.mjs`, and `askedIn` in `lib/asked.mjs`). An entry holds its first 2,000 characters.

- **A notice of Claude Code** (`<task-notification>`) is not logged and names no session. Claude still gets its digest.
- **Pasted text** goes without the two lines around it, `<pasted_content id="…">` and its end. They are removed only when both are there with the same id.
- **A question with a long paste** gives the words that the person wrote first, then the paste. Before 0.3.9 a long error in front of a question filled the entry, and the question was not in it.
- **The whole prompt of a project** counts as the request in it, together with the words written around it. If nothing stands under **2. Request**, the entry says so.
- **`/name words`** is logged as it was typed. It starts a skill or a command of the project, and the words behind the name are the request. Before 0.3.9 none of them was in the log. Claude Code does not call the hook for its own commands, such as `/compact` and `/model` (tried with 2.1.357).
- **A paste behind `/name`** has no lines around it, and none has them with `claude -p`. The entry keeps the first 2,000 characters there, so words below a long paste are cut off.
- **What the log cannot have.** Without these lines nobody can tell where a whole prompt ends, so words below it are not in the entry. And a request that somebody writes into another part of the whole prompt, and not under **2. Request**, is not found.

The dashboard has the same rule in `src/lib/asked.ts`: for an older `phd`, and for the title of a conversation. `test/asked.test.ts` runs both on the same prompts, so change both. Everything that writes a whole prompt takes its part 2 from `requestPart` there: otherwise its request is not found. A line of five underscores in a request gets a sixth one, so that the next border is always its end.

**What an older `phd` cannot give.** It sends the first 8,000 characters without the two lines. Words below a long paste or below a whole prompt are lost, and so is a request that begins later than that.

## What a stored conversation shows

The raw transcript is stored whole. `parseChunk` in `src/lib/claude/transcript.ts` makes the readable turns out of it: what the person said and what Claude answered. A person says things in more ways than in a plain message (#card1800). The forms are those of Claude Code 2.1.357:

| What the person did | How Claude Code writes it | What the conversation shows |
| --- | --- | --- |
| Sent a message while Claude worked | An `attachment` of the type `queued_command` with `origin.kind` = `human` | The message, at the place where Claude got it |
| Answered questions of Claude | `questions` and `answers` in `toolUseResult`, beside a `tool_result` | Each question, then `→` and the answer, and a note if there is one |
| Refused a step and said why | A `tool_result` with "… the user said:" and the words | The words |
| Started a skill: `/till the harbour` | `<command-name>` and `<command-args>` | `/till the harbour` |
| Ran a command: `! ls` | `<bash-input>`, and the output in a line of its own | `! ls`, without the output |

- **Left out:** the report of a helper (`origin.kind` = `peer`), the end of a background task, reminders, the output of tools, and the summary that Claude Code writes itself when a conversation gets too long (`isCompactSummary`). When a person stops Claude, its line `[Request interrupted by user]` stays: it says why an answer ends there.
- **Pasted text** is shown without the two lines around it.
- **The title** is the name of the conversation in Claude Code (`custom-title`, from `/rename` and `--name`), else the title that Claude made (`ai-title`), else the first message that says what the conversation is about (#card2197). `titleRank` on the row says which, so a later piece with only Claude’s title does not take the place of the name (`titled` in `sync.ts`). The name that a person gives in the dashboard is a mark and goes before all three. As a first message, `/compact`, `! ls`, a skill without words behind it, a reply and a whole prompt without a request name none.
- **A conversation is read once, when it arrives.** What arrived before the release of 28 December 2026 lacks such messages in the readable view, and still shows the lines around a paste and the summaries of Claude Code. Nothing is lost: the raw copy is whole, and `phd pull` brings it back.

## The conversations of one computer: `phd sessions`

Since agent 0.3.10 (#card2193 to #card2195). The list comes from the disk and needs neither a sign-in nor a connection.

| Part | File |
| --- | --- |
| The list: name, folder, size, age, open now | `lib/localSessions.mjs` |
| Names and stars, and their way to the dashboard and back | `lib/marks.mjs`, stored in `~/.config/phd/sessions.json` |
| The command | `lib/commands/sessions.mjs` |

- **`~/.claude/sessions` is not the list.** Claude Code keeps one file there for each window that is open now. `phd` reads only `<number>.json`, to say **open now**. The `.key` files beside them are secrets and are never opened. The conversations are in `~/.claude/projects`.
- **Only the two ends of a file are read**, 256 KB each. Claude Code writes the name again and again, so the last one is near the end. Ten conversations of up to 394 MB take 20 ms.
- **The form of these files is internal to Claude Code** and can change. What is not understood is left out, and nothing is ever written into them. A name reaches Claude Code through `claude --resume ID --name NAME`.
- **Why opened in its own folder:** `claude --resume ID` finds a conversation from any folder, but then works in that one. From there on the conversation belongs to that folder's project (#card1797). `--here` does it on purpose.
- **Why names are not in `state.json`:** that file is a cache and may be deleted. Without a sign-in nothing else has the names.
- **Which name counts:** each side keeps when it changed. The name and the star are compared one by one with what both sides last agreed on (`seen`). When both changed, the later one counts. A `/rename` in Claude Code after that counts as newer.
- **Another sign-in of Claude Code** changes nothing in this list, because the files belong to the computer.
- **From another computer** a conversation goes only into a folder that is linked to its project. `phd` never makes that folder.

## Diagnose a gap

1. Run `phd doctor` and `phd status` from the affected Git checkout. Confirm the dashboard, project, write access, device and seven hooks. `phd status` also says whether sessions still wait to be sent. Check **Devices** for a pause.
2. `lib/sessions.mjs` looks under Claude Code’s projects directory. Folder names can collide, so it checks the recorded working directory or the pull mapping. The installed CLI under `~/.claude/skills/the-phd-engineer` is the hook executable. Skills and project context sync do not supply transcripts.
3. Compare the local count and upload offsets. From the intended project, `phd sync --no-files` retries incremental transcript uploads without the separate Claude files report. Transcripts can contain private material. Avoid uploading unlinked histories or resetting a remote copy during diagnosis.
4. Check the same session, project and device in `GET /api/claude/sessions?project=<id>`. Compare counts without printing prompts, titles or transcript data. A file with only metadata can be fully uploaded with zero conversation turns.

## A session that is removed while it goes on

Removing a session deletes the dashboard’s copy. The id stays reserved for its owner’s computers. If the session goes on, the next piece is answered with 409 and `expectedOffset: 0`, and the computer sends everything again from the start.

A piece that is being stored in that very moment is thrown away and gets the same answer (`applySync`, #card1566). Until 27 Dec 2026 it brought the session back with a copy that lacked its beginning, and `phd pull` could not fetch it.

## Verification

From `the-phd-engineer` run `node --test test/hooks.test.mjs test/bad-line.test.mjs test/sync.test.mjs test/pull.test.mjs test/localSessions.test.mjs test/sync-skills.test.mjs`. For integration checks, use a temporary home, signed-in test dashboard, Git checkout and synthetic transcript. Trigger `SessionEnd` through the installed hook. Verify the turn count and device in the project session list and remove the fixture.
