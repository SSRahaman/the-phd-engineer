[Contents](README.md)  ·  [Open dashboard](https://phd-engineer-322707862847.asia-south1.run.app/projects)

# Find a conversation or continue on another Mac

A session is a Claude Code conversation. The dashboard can keep a copy of the messages so you can pick up on another connected computer.

## Find the right conversation

1. Open [Sessions](https://phd-engineer-322707862847.asia-south1.run.app/sessions) for all conversations, or **Projects → My website → Sessions** for one project.
2. Search by the session name, title, folder or device. Open a result and read the last few messages.
3. Give useful conversations a name such as `Contact button review`. Star the ones you return to often.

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
