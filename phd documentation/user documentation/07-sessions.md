[Contents](README.md)  ·  [Open dashboard](https://phd-engineer-322707862847.asia-south1.run.app/projects)

# Find a conversation or continue on another Mac

A session is a Claude Code conversation. The dashboard can keep a copy of the messages so you can pick up on another connected computer.

## Find the right conversation

1. Open [Sessions](https://phd-engineer-322707862847.asia-south1.run.app/sessions) for all conversations, or **Projects → My website → Sessions** for one project.
2. Search by the session name, title, folder or device. Open a result and read the last few messages.
3. Give useful conversations a name such as `Contact button review`. Star the ones you return to often.

## If a conversation is missing

1. On the Mac where you used Claude Code, open Terminal in the **project folder**. Run `phd status` and check the project name and the number of sessions. Run `phd doctor` to check sign-in and the connection to Claude Code.
2. If there are **0 sessions on this machine**, check where you started Claude Code. Conversations from Codex or the Claude website do not appear here. The `~/.claude/skills` folder holds instructions and tools. Claude Code stores conversation files in `~/.claude/projects`.
3. If the first count is higher than **fully uploaded**, you may have a conversation from before you connected the folder. Run `phd sync --no-files` in the linked project. This sends the project’s saved conversations, including any file contents in the messages. It skips the separate report about memory files and skills.
4. Run `phd status` again. Open **Projects → your project → Sessions** and look for your Mac. A complete upload with **0 turns** can mean Claude saved a session record without any messages.
5. To check the next automatic upload, start a **new Claude Code session** in the linked folder. Ask a short question and wait for the reply. Refresh **Sessions**. If it is still missing, check **Devices** and resume your Mac if you previously marked it offline.

## If you worked without a connection

A conversation that ended while the dashboard could not be reached is sent later by itself.

1. Go online and start Claude Code in any linked folder. The waiting conversations are sent in the background, the newest first.
2. To send them at once, run `phd sync` in a linked folder.
3. To check, run `phd status`. While something waits, it says **1 session is not sent yet**. When the line is gone, everything has arrived.

Do this within 30 days. After that, Claude Code deletes its own conversation files.

## Before leaving the first Mac

1. Wait for Claude to finish responding and save the files you edited.
2. In the linked folder, run the two commands below. Make sure you recognize the project shown by the first one.

```sh
phd status
phd sync
```

3. In **Sessions**, check that the latest message appears.
4. Transfer the actual project files separately, for example through your normal Git workflow. Check the second computer has the right files and branch. Pulling a conversation only brings the conversation.

## On the second Mac

1. [Connect the second Mac](05-connect-mac.md). In Terminal, go to its copy of the project. If it is not yet linked, run `phd link` and choose the **same existing project**.
2. Use `phd status` to check the link and `phd pull --list` to see available conversations.
3. Run `phd pull` for the most recent one. For a different session, type `phd pull`, add a space and paste the session ID from the list.
4. Terminal prints a line beginning with `claude --resume`. Copy the **complete line** into the same Terminal window and press **Return**.
5. Check that the last message is where you left off. Ask Claude to summarize the next step before making changes.

**If the Mac has newer messages**, run `phd sync` there first. Avoid editing the same conversation on two Macs at once. If the sessions list is empty, check the sign-in, device and folder before creating a second project.

Removing a synced conversation from the dashboard does not erase the original on your Mac. Check both locations if you are cleaning up sensitive information.

---

[← Previous](06-work-with-claude.md)  ·  [Contents](README.md)  ·  [Next · Keep decisions, instructions and plans together →](08-knowledge.md)
