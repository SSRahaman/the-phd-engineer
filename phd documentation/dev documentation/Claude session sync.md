# Claude Code session sync

**Check the project, the device and the transcript independently.** An installed hook is evidence of configuration. It cannot replay a session that ended before the folder was linked.

## Diagnose a gap

1. Run `phd doctor` and `phd status` from the affected Git checkout. Confirm the dashboard, project, write access, device and six hooks. Check **Devices** for a pause.
2. `lib/sessions.mjs` looks under Claude Code’s projects directory. Folder names can collide, so it checks the recorded working directory or the pull mapping. The installed CLI under `~/.claude/skills/the-phd-engineer` is the hook executable. Skills and project context sync do not supply transcripts.
3. Compare the local count and upload offsets. From the intended project, `phd sync --no-files` retries incremental transcript uploads without the separate Claude files report. Transcripts can contain private material. Avoid uploading unlinked histories or resetting a remote copy during diagnosis.
4. Check the same session, project and device in `GET /api/claude/sessions?project=<id>`. Compare counts without printing prompts, titles or transcript data. A file with only metadata can be fully uploaded with zero conversation turns.

## A session that is removed while it goes on

Removing a session deletes the dashboard’s copy. The id stays reserved for its owner’s computers. If the session goes on, the next piece is answered with 409 and `expectedOffset: 0`, and the computer sends everything again from the start.

A piece that is being stored in that very moment is thrown away and gets the same answer (`applySync`, #card1566). Until 27 Dec 2026 it brought the session back with a copy that lacked its beginning, and `phd pull` could not fetch it.

## Verification

From `the-phd-engineer` run `node --test test/hooks.test.mjs test/sync.test.mjs test/pull.test.mjs test/sync-skills.test.mjs`. For integration checks, use a temporary home, signed-in test dashboard, Git checkout and synthetic transcript. Trigger `SessionEnd` through the installed hook. Verify the turn count and device in the project session list and remove the fixture.
