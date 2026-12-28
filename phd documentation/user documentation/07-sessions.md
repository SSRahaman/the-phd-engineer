[Contents](README.md)  ·  [Open dashboard](https://phd-engineer-322707862847.asia-south1.run.app/projects)

# Find a conversation or continue on another Mac

A session is a Claude Code conversation. The dashboard can keep a copy of the messages so you can pick up on another connected computer.

## Find the right conversation

1. Open [Sessions](https://phd-engineer-322707862847.asia-south1.run.app/sessions). It is in the menu on the left. On a phone, the three lines at the top open the menu.
2. Type a word into **Search sessions**. The search looks at the name, the first question, the folder and the computer.
3. Choose the conversation.

![The Sessions page, with the search box above the list of conversations](screen%20shots/sessions-find.webp)

**You should see** what you wrote and what Claude answered. What you wrote while Claude was still working stands there too, and so do your answers to its questions. A conversation from 28 December 2026 or earlier can lack them. In a long conversation, **Go to the latest turn** takes you to its end. For the conversations of one project only, open **Projects → My website → Sessions**.

**Not in Projects** beside a conversation means that its folder has no project, or that the project was deleted. You can read the conversation as before.

## Give a conversation a name

1. Open the conversation and choose the three dots at the top.
2. Choose **Rename**. Type a name such as `Contact button review`, then choose **Save**.

![An open conversation, with Rename in the menu behind the three dots](screen%20shots/session-rename.webp)

**You should see** the new name here, in the list and on **Home**. The star at the top marks a conversation that you return to often.

## If a conversation is missing

1. On the Mac where you used Claude Code, open Terminal in the **project folder**. To get there, type `cd` and a space, drag the folder from Finder into Terminal and press **Return**.
2. Run `phd status`. Check the project beside **this folder**. The line **sessions** says how many conversations are on this machine, and how many of them are **fully uploaded**.
3. If the second number is lower, run `phd sync --no-files`. This sends the project’s saved conversations, including any file contents in the messages. It skips the separate report about memory files and skills.
4. Open **Projects → your project → Sessions** and look for your Mac.

**A folder with several services.** Each service keeps its own conversations. Run these commands in the folder of the service. To send those of every linked folder on this Mac at once, run `phd sync --all`.

**It says 0 on this machine.** Check where you started Claude Code. A conversation belongs to the folder in which you typed `claude`. When that folder has no project, the conversation stays on this Mac, and Claude Code [says so](#if-claude-code-says-that-a-conversation-is-not-saved). Conversations from Codex or the Claude website do not appear here. The `~/.claude/skills` folder holds instructions and tools. Claude Code stores conversation files in `~/.claude/projects`.

**A conversation has 0 turns.** Claude can save a session record without any messages.

**It is still missing.** Run `phd doctor`. It checks the sign-in and the connection to Claude Code, and names the command that repairs each problem. Then open [Devices](https://phd-engineer-322707862847.asia-south1.run.app/devices). If your Mac is marked offline, choose **Resume device**.

**To check the next automatic upload**, start a **new Claude Code session** in the linked folder. Ask a short question and wait for the reply. Then load **Sessions** again.

## If Claude Code says that a conversation is not saved

You started Claude Code in a folder that has no project, and Claude works in the folder of a project now. The conversation stays on this Mac. Claude Code says so under your question, once a day.

![A line below a question in Claude Code says that this conversation is not saved, because Claude was started in the folder My product, which has no project](screen%20shots/session-not-saved.webp)

Do you want to keep the conversations of that folder in the dashboard? Then give it a project.

1. Open Terminal in the folder that the line names. To get there, type `cd` and a space, drag the folder from Finder into Terminal and press **Return**.
2. Type the command that the line names and press **Return**. It is `phd link --all` for a folder with several services in it, and `phd link` for any other.
3. Read what Terminal shows, and answer it. After `phd link --all`, type `y` and press **Return**. [Several services in one folder](13-several-services.md) explains the list.
4. Go back to Claude Code and ask your next question.

**You should see** the whole conversation in [Sessions](https://phd-engineer-322707862847.asia-south1.run.app/sessions), in the project of that folder.

**Is the folder private?** Then do nothing. Its conversations stay on this Mac. What you ask while Claude works in the folder of a project stands under **Activity** of that project, as before.

## If you worked without a connection

A conversation that ended while the dashboard could not be reached is sent later by itself.

1. Go online and start Claude Code in any linked folder. The waiting conversations are sent in the background, the newest first.
2. To send them at once, run `phd sync` in a linked folder.
3. To check, run `phd status`. While something waits, it says **1 session is not sent yet**. When the line is gone, everything has arrived.

Do this within 30 days. After that, Claude Code deletes its own conversation files.

## Before leaving the first Mac

1. Wait for Claude to finish. Save the files you edited.
2. Open Terminal in the project folder and run `phd status`. Check the project beside **this folder**.
3. Run `phd sync`. A yellow line names a memory file that was too long to send whole, or says how many files were left out. That is about the notes of Claude, and not about your conversation.

![Terminal after phd status, which names the project, and phd sync, which sends one conversation](screen%20shots/phd-sync.webp)

**You should see** how many conversations were checked. Open [Sessions](https://phd-engineer-322707862847.asia-south1.run.app/sessions) and check that your conversation ends with the latest message.

This sends only the conversation. Bring the project files to the second Mac separately, for example with Git, and check there that you have the right files and branch.

## On the second Mac

[Connect the second Mac](05-connect-mac.md) first. If its copy of the project is not linked yet, run `phd link` in that folder and choose the **same existing project**.

1. On the second Mac, open Terminal in the folder of the project. To get there, type `cd` and a space, drag the folder from Finder into Terminal and press **Return**.
2. Run `phd pull`.
3. Find the line that starts with `claude --resume`. Copy the **complete line**, paste it into the same window and press **Return**.
4. Check that the last message is where you left off. Ask Claude to summarize the next step before making changes.

![Terminal after phd pull, with the line to copy that starts with claude --resume](screen%20shots/phd-pull.webp)

**You should see** Claude Code open with the earlier conversation.

**To continue another conversation**, run `phd pull --list` to see them. Then type `phd pull`, add a space, paste the session ID from the list and press **Return**. Do this in the folder of the project that the conversation belongs to. In another folder, `phd` names the right project and changes nothing.

**If the Mac has newer messages**, run `phd sync` there first. Avoid editing the same conversation on two Macs at once. If the sessions list is empty, check the sign-in, device and folder before creating a second project.

Removing a synced conversation from the dashboard does not erase the original on your Mac. Check both locations if you are cleaning up sensitive information.

---

[← Previous](06-work-with-claude.md)  ·  [Contents](README.md)  ·  [Next · Keep decisions, instructions and plans together →](08-knowledge.md)
